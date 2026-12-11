/**
 * Simulation check of the recommendation feed (services/recommendation).
 * LOCAL DATABASE ONLY: it refuses anything else, --allow-remote included.
 *
 * Fake users scroll Minis and Home, watch, like and skip, and the script checks:
 *   1. a brand-new user's first page is varied (many topics + untagged posts from
 *      different creators) and not simply newest-first,
 *   2. a user who watches and likes one topic gets more of it on later pages,
 *   3. a user who likes one creator sees that creator on most pages (max 2 a page),
 *   4. no post repeats within a session, and watched Minis stay hidden afterwards,
 *   5. every page keeps the variety rules (max 2 per creator, no back-to-back),
 *   6. a fresh upload gets the trial spot for about half of new users,
 *   7. a boosted post shows up as every 5th item,
 *   8. speed (p50/p95 per page).
 * Everything it creates (fake users' interests and views, one test post, one test
 * boost) is deleted at the end. Post view counters are not touched.
 *
 *   node scripts/sim-recommendations.js
 */
const mongoose = require("mongoose");
const { checkDb } = require("./lib/dbGuard");

const { url, isLocal } = checkDb({ argv: [] });
if (!isLocal) {
  console.error("The simulation writes test data, so it only runs on a local database.");
  process.exit(1);
}

const Post = require("../model/SocialMediaModels/postModel");
const UserInterest = require("../model/SocialMediaModels/UserInterest");
const ContentView = require("../model/SocialMediaModels/ContentView");
const BoostPlan = require("../model/BoostPlan/BoostPlan");
const { recommend, recordViews } = require("../services/recommendation");
const { getCatalog, invalidateCatalog } = require("../services/recommendation/catalog");
const { applySignals, WEIGHTS } = require("../utils/interest");

const newId = () => new mongoose.Types.ObjectId().toString();
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const pct = (n) => `${Math.round(n * 100)}%`;
const timings = [];
const testUsers = [];

const page = async (userId, surface, excludeIds) => {
  const t = Date.now();
  const { posts, hasMore } = await recommend({ userId, surface, limit: 10, excludeIds });
  timings.push(Date.now() - t);
  return { posts, hasMore };
};

// Variety rules on one page (boost slots don't count).
const varietyProblems = (posts) => {
  const normal = posts.filter((p) => !p.isBoostSlot);
  const perCreator = new Map();
  let backToBack = 0;
  normal.forEach((p, i) => {
    const c = String(p.user?._id || p.user);
    perCreator.set(c, (perCreator.get(c) || 0) + 1);
    if (i > 0 && String(normal[i - 1].user?._id || normal[i - 1].user) === c) backToBack++;
  });
  const overTwo = [...perCreator.values()].filter((n) => n > 2).length;
  return { overTwo, backToBack };
};

/**
 * One user scrolls `pages` pages of a surface. `react(post, light)` says what they
 * do: "love" (watch to the end + like), "watch", or "skip".
 */
const scroll = async ({ userId, surface, pages, react, catalog }) => {
  const exclude = [];
  const perPage = [];
  for (let i = 0; i < pages; i++) {
    const { posts } = await page(userId, surface, exclude);
    const views = [];
    const likes = [];
    for (const p of posts) {
      const id = String(p._id);
      exclude.push(id);
      const light = catalog.byId.get(id);
      const action = light ? react(p, light) : "skip";
      const duration = 30;
      views.push({
        postId: id,
        surface,
        durationSec: duration,
        watchSec: action === "skip" ? 1 : action === "watch" ? 16 : duration,
        completed: action === "love",
      });
      if (action === "love") {
        likes.push({ hashtags: p.hashtags, creatorId: p.user?._id, weight: WEIGHTS.like });
      }
    }
    await recordViews(userId, views, { updatePostCounters: false });
    if (likes.length) await applySignals(userId, likes);
    perPage.push(posts);
  }
  return { perPage, seenIds: exclude };
};

const main = async () => {
  await mongoose.connect(url);
  invalidateCatalog();
  const catalog = await getCatalog();
  const now = Date.now();
  let tempPost = null;
  let tempBoost = null;

  try {
    // ---- 1. New user: first page is varied, not newest-first -------------------
    {
      const topicsSeen = [];
      const untaggedCreatorsOk = [];
      let newestFirst = 0;
      const N = 20;
      for (let i = 0; i < N; i++) {
        const uid = newId();
        testUsers.push(uid);
        const { posts } = await page(uid, "minis", []);
        const lights = posts.map((p) => catalog.byId.get(String(p._id))).filter(Boolean);
        const topics = new Set(lights.map((l) => l.primaryTopic).filter(Boolean));
        const untagged = lights.filter((l) => !l.primaryTopic);
        topicsSeen.push(topics.size);
        untaggedCreatorsOk.push(
          untagged.length >= 2 && new Set(untagged.map((l) => l.creator)).size === untagged.length,
        );
        const times = lights.map((l) => l.createdAt);
        if (times.every((t, k) => k === 0 || times[k - 1] >= t)) newestFirst++;
      }
      const avgTopics = topicsSeen.reduce((a, b) => a + b, 0) / N;
      check(
        "new user: first Minis page covers many topics",
        Math.min(...topicsSeen) >= 5 && avgTopics >= 6,
        `avg ${avgTopics.toFixed(1)} topics, min ${Math.min(...topicsSeen)}`,
      );
      check(
        "new user: untagged picks come from different creators",
        untaggedCreatorsOk.filter(Boolean).length >= N * 0.9,
        `${untaggedCreatorsOk.filter(Boolean).length}/${N} pages`,
      );
      check("new user: pages are not newest-first", newestFirst === 0, `${newestFirst}/${N} newest-first`);
    }

    // ---- 2. Topic lover: watches + likes "dharma", skips the rest ---------------
    let lover;
    {
      const uid = newId();
      testUsers.push(uid);
      const TOPIC = "dharma";
      const share = (posts) => {
        const l = posts.map((p) => catalog.byId.get(String(p._id))).filter(Boolean);
        return l.filter((x) => x.topics.includes(TOPIC)).length / Math.max(1, l.length);
      };
      lover = await scroll({
        userId: uid,
        surface: "minis",
        pages: 8,
        catalog,
        react: (p, l) => (l.topics.includes(TOPIC) ? "love" : "skip"),
      });
      const shares = lover.perPage.map(share);
      const start = shares[0];
      const late = (shares[5] + shares[6] + shares[7]) / 3;
      const base =
        catalog.videos.filter((v) => v.topics.includes(TOPIC)).length / catalog.videos.length;
      console.log(`      ${TOPIC} share per page: ${shares.map(pct).join(" ")} (catalog ${pct(base)})`);
      check(`topic lover: "${TOPIC}" share rises to over 50%`, late > 0.5 && late > start, `page 1 ${pct(start)} -> pages 6-8 ${pct(late)}`);
      const doc = await UserInterest.findOne({ user: uid }).lean();
      const top = (doc?.topics || [])[0];
      check(`topic lover: top learned topic is "${TOPIC}"`, top?.name === TOPIC, top ? `${top.name}:${top.score}` : "none");
      check(
        "topic lover: all scores stay within 0..50",
        [...(doc.hashtags || []), ...(doc.topics || []), ...(doc.creators || [])].every((s) => s.score >= 0 && s.score <= 50),
      );

      // ---- 4. No repeats in a session; watched Minis stay hidden afterwards ----
      const all = lover.seenIds;
      check("no post repeats within a session (8 pages)", new Set(all).size === all.length, `${all.length} posts`);
      const next = await scroll({ userId: uid, surface: "minis", pages: 3, catalog, react: () => "watch" });
      const watched = new Set(all);
      const back = next.seenIds.filter((id) => watched.has(id)).length;
      check("watched Minis don't come back in the next session", back === 0, `${back} came back`);
    }

    // ---- 3. Creator fan: loves one creator's videos ------------------------------
    {
      const uid = newId();
      testUsers.push(uid);
      const counts = new Map();
      for (const v of catalog.videos) counts.set(v.creator, (counts.get(v.creator) || 0) + 1);
      const [creator] = [...counts.entries()].sort((a, b) => b[1] - a[1])[1];
      const fan = await scroll({
        userId: uid,
        surface: "minis",
        pages: 8,
        catalog,
        react: (p, l) => (l.creator === creator ? "love" : "skip"),
      });
      const perPage = fan.perPage.map(
        (posts) => posts.filter((p) => String(p.user?._id || p.user) === creator).length,
      );
      const late = (perPage[5] + perPage[6] + perPage[7]) / 3;
      console.log(`      creator posts per page: ${perPage.join(" ")} (max 2 a page)`);
      check("creator fan: the creator shows on later pages", late >= 1.5, `pages 6-8 avg ${late.toFixed(1)}`);
    }

    // ---- 5. Variety rules on every page so far + a Home user ------------------
    {
      const uid = newId();
      testUsers.push(uid);
      const home = await scroll({ userId: uid, surface: "home", pages: 6, catalog, react: () => "watch" });
      const ids = home.seenIds;
      check("Home: no post repeats within a session (6 pages)", new Set(ids).size === ids.length, `${ids.length} posts`);
      const pages = [...lover.perPage, ...home.perPage];
      let overTwo = 0;
      let backToBack = 0;
      for (const posts of pages) {
        const v = varietyProblems(posts);
        overTwo += v.overTwo;
        backToBack += v.backToBack;
      }
      check("variety: never more than 2 posts per creator on a page", overTwo === 0, `${overTwo} violations`);
      check("variety: same creator back-to-back is rare", backToBack <= 1, `${backToBack} cases in ${pages.length} pages`);
      const kinds = new Set(home.perPage.flat().map((p) => p.media?.[0]?.type || p.postType || "text"));
      check("Home mixes post types", kinds.size >= 2, [...kinds].join(", "));
    }

    // ---- 6. Trial spot for a fresh upload ----------------------------------------
    {
      const creator = newId();
      const inserted = await Post.collection.insertOne({
        user: new mongoose.Types.ObjectId(creator),
        caption: "recommendation simulation test post",
        media: [{ type: "video", url: "https://example.invalid/sim.mp4" }],
        hashtags: [],
        likes: [],
        comments: [],
        status: "published",
        createdAt: new Date(now - 60 * 60 * 1000),
        updatedAt: new Date(now - 60 * 60 * 1000),
      });
      tempPost = String(inserted.insertedId);
      invalidateCatalog();
      await getCatalog();
      // One trial spot per page is shared by all fresh uploads in the user's half,
      // so look at each user's first 5 pages.
      const fresh = catalog.videos.filter((v) => now - v.createdAt < 24 * 60 * 60 * 1000).length;
      const N = 40;
      let shown = 0;
      for (let i = 0; i < N; i++) {
        const uid = newId();
        testUsers.push(uid);
        const exclude = [];
        for (let k = 0; k < 5; k++) {
          const { posts } = await page(uid, "minis", exclude);
          exclude.push(...posts.map((p) => String(p._id)));
        }
        if (exclude.includes(tempPost)) shown++;
      }
      check(
        "trial spot: a fresh upload reaches about half of new users",
        shown >= N * 0.3 && shown <= N * 0.7,
        `${shown}/${N} within 5 pages; ${fresh} other fresh videos competing`,
      );
    }

    // ---- 7. Boost slot ------------------------------------------------------------
    {
      const owner = newId();
      testUsers.push(owner);
      const boostId = new mongoose.Types.ObjectId();
      const boosted = await Post.collection.insertOne({
        user: new mongoose.Types.ObjectId(owner),
        caption: "recommendation simulation boosted post",
        media: [{ type: "video", url: "https://example.invalid/boost.mp4" }],
        hashtags: [],
        likes: [],
        comments: [],
        status: "published",
        isBoosted: true,
        activeBoost: boostId,
        createdAt: new Date(now - 3 * 24 * 60 * 60 * 1000),
      });
      tempBoost = { post: boosted.insertedId, plan: boostId };
      await BoostPlan.collection.insertOne({
        _id: boostId,
        post: boosted.insertedId,
        status: "active",
        paymentStatus: "verified",
        startDate: new Date(now - 24 * 60 * 60 * 1000),
        endDate: new Date(now + 24 * 60 * 60 * 1000),
        targeting: { states: [], districts: [], cities: [] },
      });
      invalidateCatalog();
      await getCatalog();
      // The owner always sees their own boost (self-targeting), like the old feed.
      const { posts } = await page(owner, "minis", []);
      const at = posts.findIndex((p) => String(p._id) === String(boosted.insertedId));
      check("boost: the boosted video is the 5th item, marked as a boost slot", at === 4 && posts[at].isBoostSlot === true, `position ${at + 1}`);
      const second = await page(owner, "minis", posts.map((p) => String(p._id)));
      check(
        "boost: not repeated once the app has it",
        !second.posts.some((p) => String(p._id) === String(boosted.insertedId)),
      );
      const otherUser = newId();
      testUsers.push(otherUser);
      const other = await page(otherUser, "minis", []);
      check(
        "boost: not shown to users outside its targeting",
        !other.posts.some((p) => String(p._id) === String(boosted.insertedId)),
      );
    }

    // ---- 8. Speed -----------------------------------------------------------------
    {
      const sorted = [...timings].sort((a, b) => a - b);
      const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
      check("speed: p95 page time under 300 ms", q(0.95) < 300, `p50 ${q(0.5)} ms, p95 ${q(0.95)} ms, ${sorted.length} pages`);
    }
  } finally {
    // ---- Clean up everything the simulation created ------------------------------
    const users = testUsers.map((id) => new mongoose.Types.ObjectId(id));
    const v = await ContentView.deleteMany({ user: { $in: users } });
    const i = await UserInterest.deleteMany({ user: { $in: users } });
    const postIds = [tempPost && new mongoose.Types.ObjectId(tempPost), tempBoost?.post].filter(Boolean);
    const p = postIds.length ? await Post.collection.deleteMany({ _id: { $in: postIds } }) : { deletedCount: 0 };
    const b = tempBoost ? await BoostPlan.collection.deleteOne({ _id: tempBoost.plan }) : { deletedCount: 0 };
    console.log(
      `Cleaned up: ${v.deletedCount} views, ${i.deletedCount} interest docs, ${p.deletedCount} test posts, ${b.deletedCount} test boost.`,
    );
    await mongoose.disconnect();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
};

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
