// 2.2.8 items 2 + 4: Explore post pages (search?type=posts and
// search/location-posts) page by a "before" cursor, so posts added while
// someone scrolls neither repeat nor push others off, and a page the server
// filters down to nothing still carries the cursor on. Throw-away database
// on the local MongoDB (skipped when none is running; dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const socketPath = require.resolve(path.join(__dirname, "../websocket/socket"));
require.cache[socketPath] = {
  id: socketPath, filename: socketPath, loaded: true,
  exports: { getIo: () => ({ to: () => ({ emit: () => {} }) }) },
};

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_explore228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("explore post paging", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const User = require("../model/UserRegistrationModels/userModel");
    const Post = require("../model/SocialMediaModels/postModel");
    const { search, locationPosts } = require("../controller/SocialMediaControllers/searchController");
    const id = () => new mongoose.Types.ObjectId();
    const me = id();
    const author = id();
    const gone = id(); // deactivated account
    await User.collection.insertMany([
      { _id: me, fullName: "Me", accountType: "user" },
      { _id: author, fullName: "Author", accountType: "user" },
      { _id: gone, fullName: "Gone", accountType: "user", accountStatus: "deactivated" },
    ]);
    const base = Date.now() - 3600 * 1000;
    const media = [{ url: "https://x/y.jpg", type: "image" }];
    const rows = [];
    // 20 photo posts, every 4th at the same second as the one before (ties)
    for (let i = 0; i < 20; i++) {
      const at = new Date(base - Math.floor(i / 2) * 60000);
      rows.push({ _id: id(), user: author, caption: `p${i}`, media, createdAt: at, visibility: "public", postLocation: { city: "Pune", name: "Pune" } });
    }
    // 6 text posts and 6 posts of a deactivated account in between
    for (let i = 0; i < 6; i++) {
      rows.push({ _id: id(), user: author, caption: `text${i}`, media: [], createdAt: new Date(base - 120000 - i * 1000), visibility: "public" });
      rows.push({ _id: id(), user: gone, caption: `gone${i}`, media, createdAt: new Date(base - 300000 - i * 1000), visibility: "public", postLocation: { city: "Pune", name: "Pune" } });
    }
    // not public: never in Explore
    rows.push({ _id: id(), user: author, caption: "friends", media, createdAt: new Date(base), visibility: "followers" });
    await Post.collection.insertMany(rows);
    const photoIds = rows.filter((r) => r.caption.startsWith("p")).map((r) => String(r._id));

    const as = { _id: me, id: String(me), role: "user" };
    const page = async (before) => {
      const r = await call(search, {
        user: as,
        query: { type: "posts", q: "", limit: "5", media: "1", ...(before ? { before } : {}) },
      });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      return r.body;
    };

    const seen = [];
    let b = await page();
    seen.push(...b.posts.map((p) => String(p._id)));
    // someone posts while I scroll: the next pages must not repeat or skip
    await Post.collection.insertMany([
      { _id: id(), user: author, caption: "new1", media, createdAt: new Date(), visibility: "public" },
      { _id: id(), user: author, caption: "new2", media, createdAt: new Date(), visibility: "public" },
    ]);
    let guard = 0;
    while (b.hasMore && guard++ < 20) {
      assert.ok(b.nextCursor, "a page with more after it has a cursor");
      b = await page(b.nextCursor);
      seen.push(...b.posts.map((p) => String(p._id)));
    }
    assert.equal(new Set(seen).size, seen.length, "no post twice");
    assert.deepEqual([...seen].sort(), [...photoIds].sort(), "every photo post, nothing else");
    assert.equal(b.nextCursor, null);

    // old app: page numbers still work
    const old = await call(search, { user: as, query: { type: "posts", q: "", page: "2", limit: "5" } });
    assert.equal(old.code, 200);
    assert.ok(Array.isArray(old.body.posts));

    // place posts: a page the server empties (deactivated account) still
    // hands on a cursor, so the app can keep going
    const placeSeen = [];
    let pb = { hasMore: true, nextCursor: null };
    let emptyPagesWithMore = 0;
    guard = 0;
    while (pb.hasMore && guard++ < 30) {
      const r = await call(locationPosts, {
        user: as,
        query: { city: "Pune", limit: "3", ...(pb.nextCursor ? { before: pb.nextCursor } : {}) },
      });
      assert.equal(r.code, 200);
      pb = r.body;
      if (!pb.posts.length && pb.hasMore) emptyPagesWithMore++;
      placeSeen.push(...pb.posts.map((p) => String(p._id)));
    }
    assert.ok(emptyPagesWithMore >= 1, "test covers an emptied page");
    assert.equal(new Set(placeSeen).size, placeSeen.length);
    assert.deepEqual([...placeSeen].sort(), [...photoIds].sort());
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
