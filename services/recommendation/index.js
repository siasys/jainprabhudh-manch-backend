// Recommendation feed for Minis and Home.
//
//   recommend({ userId, surface, limit, excludeIds }) -> { posts, hasMore }
//   recordViews(userId, views)                         -> { recorded }
//
// The ranking itself is in score.js and mix.js; the post catalog in catalog.js;
// interest learning in utils/interest.js. Old endpoints (GET /posts, GET
// /posts/videos) don't use this and stay as they were for installed app versions.

const mongoose = require("mongoose");
const Post = require("../../model/SocialMediaModels/postModel");
const User = require("../../model/UserRegistrationModels/userModel");
const UserInterest = require("../../model/SocialMediaModels/UserInterest");
const ContentView = require("../../model/SocialMediaModels/ContentView");
const Friendship = require("../../model/SocialMediaModels/friendshipModel");
const Report = require("../../model/SocialMediaModels/Report");
const Block = require("../../model/Block User/Block");
const BoostPlan = require("../../model/BoostPlan/BoostPlan");
// Registers the "HierarchicalSangh" model that populate("sanghId") needs.
require("../../model/SanghModels/hierarchicalSanghModel");
const { applySignals, WEIGHTS: SIGNAL } = require("../../utils/interest");
const { getCatalog, getDeactivatedCreators } = require("./catalog");
const { buildUserContext, scorePost } = require("./score");
const { diversify } = require("./mix");

const DAY_MS = 24 * 60 * 60 * 1000;
const MINIS_HIDE_DAYS = 30;
const MAX_EXCLUDE_IDS = 300;
const MAX_LIMIT = 30;
const BOOST_EVERY = 4;
const OWN_POST_PIN_MS = 6 * 60 * 60 * 1000;

// Same populate as the old feeds, so the app renders the new feed unchanged.
const PEOPLE_FIELDS =
  "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus";
const populatePosts = (query) =>
  query
    .populate("user", `${PEOPLE_FIELDS} accountStatus`)
    .populate("sanghId", "name sanghImage")
    .populate("collaborators.user", PEOPLE_FIELDS)
    .populate("taggedUsers", PEOPLE_FIELDS);

const validIds = (ids, max) =>
  (Array.isArray(ids) ? ids : [])
    .slice(-max)
    .map(String)
    .filter((id) => mongoose.isValidObjectId(id));

/** Active, paid boosts targeted at this user (by location), or the user's own. */
const getTargetedBoosts = async (user, userId, { videoOnly }) => {
  const now = new Date();
  const boosts = await BoostPlan.find({
    status: "active",
    paymentStatus: "verified",
    startDate: { $lte: now },
    endDate: { $gte: now },
  })
    .populate({ path: "post", select: "user media isBoosted activeBoost" })
    .lean();

  const loc = user?.location || {};
  const out = [];
  for (const b of boosts) {
    const p = b.post;
    if (!p || !p.user) continue;
    if (videoOnly && p.media?.[0]?.type !== "video") continue;
    if (p.isBoosted !== true || !p.activeBoost) continue;
    if (String(p.activeBoost) !== String(b._id)) continue;
    const t = b.targeting;
    const isSelf = String(p.user) === String(userId);
    const match =
      t?.states?.includes(loc.state) ||
      t?.districts?.includes(loc.district) ||
      t?.cities?.includes(loc.city);
    if (isSelf || match) {
      out.push({ id: String(p._id), creator: String(p.user), isSelf });
    }
  }
  return out;
};

/**
 * @param {object} args
 * @param {string} args.userId
 * @param {"minis"|"home"} args.surface
 * @param {number} [args.limit]
 * @param {string[]} [args.excludeIds] ids the app already has this session
 * @param {() => number} [args.random] for tests
 */
const recommend = async ({
  userId,
  surface = "minis",
  limit = 10,
  excludeIds = [],
  random = Math.random,
}) => {
  const isMinis = surface === "minis";
  const pageSize = Math.max(1, Math.min(Number(limit) || 10, MAX_LIMIT));
  const now = Date.now();
  const uid = String(userId);

  const [
    user,
    blockRels,
    reportDocs,
    interestDoc,
    follows,
    seenDocs,
    catalog,
    deactivated,
  ] = await Promise.all([
    User.findById(uid, { location: 1, notInterestedPosts: 1 }).lean(),
    Block.find({ $or: [{ blocker: uid }, { blocked: uid }] }).lean(),
    Report.find({ reportedBy: uid, postId: { $ne: null } })
      .select("postId")
      .lean(),
    UserInterest.findOne({ user: uid }).lean(),
    Friendship.find(
      { follower: uid, followStatus: { $nin: ["pending", "unfollow"] } },
      { following: 1 },
    ).lean(),
    ContentView.find(
      { user: uid },
      { post: 1, lastSeenAt: 1, surface: 1, watchSec: 1, completed: 1 },
    ).lean(),
    getCatalog(),
    getDeactivatedCreators(),
  ]);

  const blocked = new Set(
    blockRels.map((r) =>
      String(r.blocker) === uid ? String(r.blocked) : String(r.blocker),
    ),
  );
  const reported = new Set(reportDocs.map((r) => String(r.postId)));
  // ✅ NEW: posts the user marked "Not interested" never come back
  for (const pid of user?.notInterestedPosts || []) reported.add(String(pid));
  const excluded = new Set(validIds(excludeIds, MAX_EXCLUDE_IDS));
  const following = new Set(follows.map((f) => String(f.following)));
  const ctx = buildUserContext(interestDoc, following);

  // When each post was last seen. Minis hides a video for 30 days if it was
  // really watched: in Minis, or for 5+ s / to the end in the Home feed.
  const seenAt = new Map();
  const hideBefore = now - MINIS_HIDE_DAYS * DAY_MS;
  const hidden = new Set();
  for (const v of seenDocs) {
    const id = String(v.post);
    const at = new Date(v.lastSeenAt).getTime();
    seenAt.set(id, at);
    if (
      isMinis &&
      at >= hideBefore &&
      (v.surface === "minis" || v.completed || (v.watchSec || 0) >= 5)
    ) {
      hidden.add(id);
    }
  }

  const pool = isMinis ? catalog.videos : catalog.posts;
  const unseen = [];
  const seen = [];
  for (const post of pool) {
    if (post.boostedNow) continue;
    if (excluded.has(post.id) || reported.has(post.id)) continue;
    if (blocked.has(post.creator) || deactivated.has(post.creator)) continue;
    if (post.pollExpiresAt && post.pollExpiresAt < now) continue;
    const scored = { post, score: scorePost(post, ctx, surface, now, random) };
    if (isMinis ? hidden.has(post.id) : seenAt.has(post.id)) seen.push(scored);
    else unseen.push(scored);
  }

  // Seen posts only fill in when nothing new is left, the ones seen longest
  // ago first. 1 Jan 2027 (user): Home too (it used best score first, so every
  // refresh with nothing new showed the same posts again).
  const fallback = seen.sort(
    (a, b) => (seenAt.get(a.post.id) || 0) - (seenAt.get(b.post.id) || 0),
  );

  // Home: the user's own post from the last few hours leads the page until seen.
  const pinned = isMinis
    ? []
    : unseen
        .filter(
          (c) => c.post.creator === uid && now - c.post.createdAt < OWN_POST_PIN_MS,
        )
        .sort((a, b) => b.post.createdAt - a.post.createdAt)
        .slice(0, 2);
  const pinnedIds = new Set(pinned.map((c) => c.post.id));

  // 2.2.9 (user decision, 25 Dec): Home shows the newest new posts first.
  // Posts the user already saw come only after every new post. Minis too (1 Jan).
  const homePage = () => {
    const rest = unseen
      .filter((c) => !pinnedIds.has(c.post.id))
      .sort((a, b) => b.post.createdAt - a.post.createdAt);
    // strict newest first (the variety rules would move older posts up)
    let out = [...pinned, ...rest].slice(0, pageSize);
    if (out.length < pageSize) {
      out = out.concat(diversify(fallback, [], pageSize - out.length));
    }
    return out;
  };
  // 1 Jan 2027 (user): Minis works like Home: the newest Minis the user hasn't
  // watched come first, then the ones watched longest ago. (It used the
  // personal mix in mix.js, which could put older videos above new uploads.)
  const page = homePage();

  // Boost slots: one after every 4 posts; each boost once per session (the app
  // sends the ids it already has).
  const boosts = (await getTargetedBoosts(user, uid, { videoOnly: isMinis })).filter(
    (b) =>
      !excluded.has(b.id) &&
      !reported.has(b.id) &&
      !blocked.has(b.creator) &&
      !deactivated.has(b.creator),
  );
  const order = [];
  let sinceBoost = 0;
  let boostIdx = 0;
  for (const c of page) {
    order.push({ id: c.post.id, boost: false });
    sinceBoost++;
    if (sinceBoost === BOOST_EVERY && boostIdx < boosts.length) {
      const b = boosts[boostIdx++];
      // Home shows your own boosted post as a normal post (as the old feed did).
      order.push({ id: b.id, boost: !(b.isSelf && !isMinis) });
      sinceBoost = 0;
    }
  }

  const docs = await populatePosts(
    Post.find({ _id: { $in: order.map((o) => o.id) } }),
  ).lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const posts = [];
  for (const o of order) {
    const doc = byId.get(o.id);
    if (!doc || doc.user?.accountStatus === "deactivated") continue;
    posts.push(o.boost ? { ...doc, isBoostSlot: true } : doc);
  }

  const offered = page.length;
  const remaining = unseen.length + fallback.length - offered;
  return { posts, hasMore: offered === pageSize && remaining > 0 };
};

// ---------------------------------------------------------------------------
// Views: what the user watched or scrolled past, sent by the app in batches.
// ---------------------------------------------------------------------------

const MAX_VIEW_BATCH = 50;
const MAX_SECONDS = 3600;

const seconds = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_SECONDS) : 0;
};

/**
 * completed: watched 90%+ (or the app says it looped)
 * skipped:   swiped away in Minis within 3 s and under 25% of the video
 *            (scrolling past a video in the Home feed is not a skip)
 * half:      at least half, not completed
 * Only videos are classified; other posts just count as seen.
 */
const classifyView = ({ isVideo, surface, watchSec, durationSec, completed }) => {
  if (!isVideo) return { completed: false, skipped: false, half: false };
  const ratio = durationSec > 0 ? watchSec / durationSec : null;
  const done = Boolean(completed) || (ratio !== null && ratio >= 0.9);
  const skipped =
    surface === "minis" &&
    !done &&
    watchSec < 3 &&
    (ratio === null || ratio < 0.25);
  const half = !done && !skipped && ratio !== null && ratio >= 0.5;
  return { completed: done, skipped, half };
};

/**
 * @param {string} userId
 * @param {Array<{postId, surface, watchSec, durationSec, completed}>} rawViews
 * @param {{updatePostCounters?: boolean}} [options] the simulation turns counters off
 */
const recordViews = async (userId, rawViews, { updatePostCounters = true } = {}) => {
  if (!userId || !Array.isArray(rawViews)) return { recorded: 0 };

  // One entry per post (a batch may repeat a post: add the seconds up).
  const byPost = new Map();
  for (const v of rawViews.slice(0, MAX_VIEW_BATCH)) {
    const id = String(v?.postId || "");
    if (!mongoose.isValidObjectId(id)) continue;
    const entry = {
      surface: v.surface === "home" ? "home" : "minis",
      watchSec: seconds(v.watchSec),
      durationSec: seconds(v.durationSec),
      completed: Boolean(v.completed),
    };
    const prev = byPost.get(id);
    if (prev) {
      prev.watchSec = Math.min(MAX_SECONDS, prev.watchSec + entry.watchSec);
      prev.durationSec = entry.durationSec || prev.durationSec;
      prev.completed = prev.completed || entry.completed;
    } else {
      byPost.set(id, entry);
    }
  }
  if (!byPost.size) return { recorded: 0 };

  const posts = await Post.find(
    { _id: { $in: [...byPost.keys()] } },
    { hashtags: 1, user: 1, media: 1 },
  ).lean();

  const now = new Date();
  const viewOps = [];
  const postOps = [];
  const signals = [];
  for (const post of posts) {
    const v = byPost.get(String(post._id));
    const isVideo = post.media?.[0]?.type === "video";
    const c = classifyView({ isVideo, ...v });
    const watch = Math.round(v.watchSec);

    viewOps.push({
      updateOne: {
        filter: { user: userId, post: post._id },
        update: {
          $set: {
            surface: v.surface,
            lastSeenAt: now,
            skipped: c.skipped,
            ...(v.durationSec ? { durationSec: Math.round(v.durationSec) } : {}),
          },
          $inc: { views: 1, watchSec: watch },
          $max: { completed: c.completed },
        },
        upsert: true,
      },
    });

    if (updatePostCounters) {
      postOps.push({
        updateOne: {
          filter: { _id: post._id },
          update: {
            $inc: {
              viewCount: 1,
              completeCount: c.completed ? 1 : 0,
              skipCount: c.skipped ? 1 : 0,
              watchTime: isVideo ? watch : 0,
            },
          },
          timestamps: false,
        },
      });
    }

    const weight = c.completed
      ? SIGNAL.complete
      : c.half
        ? SIGNAL.half
        : c.skipped
          ? SIGNAL.skip
          : 0;
    if (weight) {
      signals.push({ hashtags: post.hashtags, creatorId: post.user, weight });
    }
  }

  await Promise.all([
    viewOps.length ? ContentView.bulkWrite(viewOps, { ordered: false }) : null,
    postOps.length ? Post.bulkWrite(postOps, { ordered: false }) : null,
  ]);
  if (signals.length) await applySignals(userId, signals);
  return { recorded: viewOps.length };
};

module.exports = {
  recommend,
  recordViews,
  classifyView,
  getTargetedBoosts,
};
