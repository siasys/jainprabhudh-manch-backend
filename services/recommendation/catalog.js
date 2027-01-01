// In-memory catalog of every post, in a light form, for the recommendation feed.
//
// There are only a few thousand posts (about 30 new a day), so ranking the whole
// catalog in memory is cheap and avoids heavy per-request queries. The catalog is
// rebuilt at most once a minute; while a rebuild runs, requests use the previous
// copy. Full posts (with populated users) are only loaded for the 10 chosen ones.

const Post = require("../../model/SocialMediaModels/postModel");
const User = require("../../model/UserRegistrationModels/userModel");
const { topicsForTags, usefulTags } = require("./topics");

const CATALOG_TTL_MS = 60 * 1000;
const DEACTIVATED_TTL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const POLL_DAYS = { "1day": 1, "1week": 7, "1month": 30 };

const catalogState = { data: null, at: 0, loading: null };
const deactivatedState = { data: new Set(), at: 0, loading: null };

// Percentile (0..1) of each value within the list; ties share the average rank.
const percentiles = (values) => {
  const n = values.length;
  if (n <= 1) return values.map(() => 0.5);
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && order[j + 1][0] === order[i][0]) j++;
    const pct = (i + j) / 2 / (n - 1);
    for (let k = i; k <= j; k++) out[order[k][1]] = pct;
    i = j + 1;
  }
  return out;
};

// Quality 0..1 within a group (videos, or everything else):
// - engagement percentile (likes, comments, shares, video watch time), and
// - once a post has views, the smoothed per-view rate
//   (completions + 2·likes + 3·comments + 4·shares + 1) / (views + 10),
// blended by how many views the post has, minus a penalty for being skipped.
const computeQuality = (list) => {
  const engagement = list.map(
    (p) =>
      Math.log1p(2 * p.likes + 3 * p.comments + 4 * p.shares) +
      (p.isVideo ? 0.5 * Math.log1p(p.watchTime / 60) : 0),
  );
  const rate = list.map(
    (p) =>
      (p.completes + 2 * p.likes + 3 * p.comments + 4 * p.shares + 1) /
      (p.views + 10),
  );
  const engagementPct = percentiles(engagement);
  const ratePct = percentiles(rate);
  list.forEach((p, i) => {
    const viewWeight = p.views / (p.views + 30);
    let quality = viewWeight * ratePct[i] + (1 - viewWeight) * engagementPct[i];
    const skipRate = p.skips / (p.views + 5);
    quality *= 1 - 0.5 * skipRate;
    p.quality = quality;
  });
};

// Which posts go into the pool (also used for the new-posts top-up below).
const POOL_MATCH = {
  status: { $ne: "scheduled" },
  isHidden: { $ne: true },
  // ✅ NEW: only public posts go into the shared recommendation pool
  visibility: { $in: [null, "public"] },
};

// Light fields of a post for the ranking.
const PROJECT = {
  user: 1,
  hashtags: 1,
  createdAt: 1,
  postType: 1,
  pollDuration: 1,
  isBoosted: 1,
  activeBoost: 1,
  mediaType: { $arrayElemAt: ["$media.type", 0] },
  likes: { $size: { $ifNull: ["$likes", []] } },
  comments: { $size: { $ifNull: ["$comments", []] } },
  shareCount: 1,
  viewCount: 1,
  completeCount: 1,
  skipCount: 1,
  watchTime: 1,
};

const buildCatalog = async () => {
  const rows = await Post.aggregate([
    { $match: POOL_MATCH },
    { $project: PROJECT },
  ]);

  const posts = [];
  for (const r of rows) {
    const p = toLight(r);
    if (p) posts.push(p);
  }

  const videos = posts.filter((p) => p.isVideo);
  computeQuality(videos);
  computeQuality(posts.filter((p) => !p.isVideo));

  return {
    builtAt: Date.now(),
    posts,
    videos,
    byId: new Map(posts.map((p) => [p.id, p])),
  };
};

// One aggregate row -> the light post the ranking uses (null = leave it out).
const toLight = (r) => {
  if (!r.user || !r.createdAt) return null;
  const tags = usefulTags(r.hashtags || []);
  const topics = topicsForTags(tags);
  const createdAt = new Date(r.createdAt).getTime();
  const pollDays = r.postType === "poll" ? POLL_DAYS[r.pollDuration] : null;
  return {
    id: String(r._id),
    creator: String(r.user),
    tags,
    topics,
    primaryTopic: topics[0] || null,
    isVideo: r.mediaType === "video",
    createdAt,
    pollExpiresAt: pollDays ? createdAt + pollDays * DAY_MS : null,
    likes: r.likes || 0,
    comments: r.comments || 0,
    shares: r.shareCount || 0,
    views: r.viewCount || 0,
    completes: r.completeCount || 0,
    skips: r.skipCount || 0,
    watchTime: Math.max(0, r.watchTime || 0),
    // Same rule as the old feeds: an actively boosted post is shown only in its
    // boost slot, not in the normal list.
    boostedNow: !(
      r.isBoosted === undefined ||
      (r.isBoosted === false && r.activeBoost === undefined)
    ),
    quality: 0,
  };
};

// Serve the cached copy; rebuild in the background when it is older than the TTL.
const cached = async (state, ttl, build) => {
  const fresh = state.data && Date.now() - state.at < ttl;
  if (fresh) return state.data;
  if (!state.loading) {
    state.loading = build()
      .then((data) => {
        state.data = data;
        state.at = Date.now();
        return data;
      })
      .finally(() => {
        state.loading = null;
      });
  }
  // A stale copy is fine for a minute; only the very first request waits.
  return state.data && state.at ? state.data : state.loading;
};

// 1 Jan 2027: the cached copy can be a minute old (or older after a quiet
// spell, because it is only rebuilt when a request comes). Posts uploaded since
// it was built are added on every request with a small indexed query, so a
// refresh always has the newest posts and Minis.
const NEW_POSTS_OVERLAP_MS = 2 * 60 * 1000;
const withNewPosts = async (catalog) => {
  if (!catalog?.builtAt) return catalog;
  let rows;
  try {
    rows = await Post.aggregate([
      {
        $match: {
          ...POOL_MATCH,
          createdAt: { $gt: new Date(catalog.builtAt - NEW_POSTS_OVERLAP_MS) },
        },
      },
      { $project: PROJECT },
    ]);
  } catch (err) {
    console.error("recommendation: new posts top-up failed:", err.message);
    return catalog;
  }
  const extra = rows.map(toLight).filter((p) => p && !catalog.byId.has(p.id));
  if (!extra.length) return catalog;
  const posts = [...catalog.posts, ...extra];
  const byId = new Map(catalog.byId);
  for (const p of extra) byId.set(p.id, p);
  return {
    ...catalog,
    posts,
    videos: [...catalog.videos, ...extra.filter((p) => p.isVideo)],
    byId,
  };
};

const getCatalog = async () =>
  withNewPosts(await cached(catalogState, CATALOG_TTL_MS, buildCatalog));

const getDeactivatedCreators = () =>
  cached(deactivatedState, DEACTIVATED_TTL_MS, async () => {
    const users = await User.find(
      { accountStatus: "deactivated" },
      { _id: 1 },
    ).lean();
    return new Set(users.map((u) => String(u._id)));
  });

/** Force the next request to rebuild (used by scripts and tests). */
const invalidateCatalog = () => {
  catalogState.at = 0;
  deactivatedState.at = 0;
};

module.exports = {
  getCatalog,
  getDeactivatedCreators,
  invalidateCatalog,
  buildCatalog,
};
