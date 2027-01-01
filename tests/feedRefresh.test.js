// 1 Jan 2027: a refresh of Home or Minis brings the newest posts the user
// hasn't seen first, then the ones seen longest ago, and a post uploaded a
// moment ago is there even while the cached catalog is still fresh.
// Throw-away database on the local MongoDB (skipped when none is running;
// dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_feedrefresh_test_${process.pid}`;

test("home and minis refresh: newest unseen first, new uploads at once", async (t) => {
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
    const ContentView = require("../model/SocialMediaModels/ContentView");
    const { recommend } = require("../services/recommendation");
    const { invalidateCatalog } = require("../services/recommendation/catalog");
    const id = () => new mongoose.Types.ObjectId();

    const me = id();
    const authors = [id(), id(), id(), id()];
    await User.collection.insertMany([
      { _id: me, fullName: "Me", accountType: "user" },
      ...authors.map((a, i) => ({ _id: a, fullName: `A${i}`, accountType: "user" })),
    ]);
    const HOUR = 3600 * 1000;
    const now = Date.now();
    const photo = [{ url: "https://x/y.jpg", type: "image" }];
    const video = [{ url: "https://x/y.mp4", type: "video" }];
    const rows = [];
    // 8 photo posts and 8 videos, one hour apart (index 0 = newest)
    for (let i = 0; i < 8; i++) {
      rows.push({ _id: id(), user: authors[i % 4], caption: `p${i}`, media: photo, createdAt: new Date(now - (i + 1) * HOUR), visibility: "public" });
      rows.push({ _id: id(), user: authors[(i + 2) % 4], caption: `v${i}`, media: video, createdAt: new Date(now - (i + 1) * HOUR - HOUR / 2), visibility: "public" });
    }
    await Post.collection.insertMany(rows);
    const photos = rows.filter((r) => r.media === photo).map((r) => String(r._id));
    const videos = rows.filter((r) => r.media === video).map((r) => String(r._id));

    // Seen: photos 0 and 1 (photo 1 seen longer ago), videos 0 and 1 in Minis
    await ContentView.collection.insertMany([
      { user: me, post: rows[0]._id, surface: "home", lastSeenAt: new Date(now - 10 * 60000), watchSec: 2 },
      { user: me, post: rows[2]._id, surface: "home", lastSeenAt: new Date(now - 50 * 60000), watchSec: 2 },
      { user: me, post: rows[1]._id, surface: "minis", lastSeenAt: new Date(now - 20 * 60000), watchSec: 9 },
      { user: me, post: rows[3]._id, surface: "minis", lastSeenAt: new Date(now - 40 * 60000), watchSec: 9 },
    ]);
    invalidateCatalog();

    const ids = (r) => r.posts.map((p) => String(p._id));

    // Home (photos and videos): the 12 unseen newest first, then the seen ones,
    // seen longest ago first: photo 1, video 1, video 0, photo 0
    const unseenHome = rows
      .filter((r, i) => i > 3)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => String(r._id));
    const home = await recommend({ userId: String(me), surface: "home", limit: 16, random: () => 0.5 });
    assert.deepEqual(ids(home), [...unseenHome, photos[1], videos[1], videos[0], photos[0]]);

    // Minis: the same rule for videos
    const minis = await recommend({ userId: String(me), surface: "minis", limit: 8, random: () => 0.5 });
    assert.deepEqual(ids(minis), [...videos.slice(2), videos[1], videos[0]]);

    // Upload a photo and a Mini now: the catalog above is only seconds old (not
    // rebuilt), but both come first on the next refresh.
    const newPhoto = id();
    const newVideo = id();
    await Post.collection.insertMany([
      { _id: newPhoto, user: authors[1], caption: "new p", media: photo, createdAt: new Date(), visibility: "public" },
      { _id: newVideo, user: authors[2], caption: "new v", media: video, createdAt: new Date(), visibility: "public" },
    ]);
    const home2 = await recommend({ userId: String(me), surface: "home", limit: 3, random: () => 0.5 });
    assert.deepEqual(ids(home2), [String(newPhoto), String(newVideo), unseenHome[0]]);
    const minis2 = await recommend({ userId: String(me), surface: "minis", limit: 3, random: () => 0.5 });
    assert.equal(ids(minis2)[0], String(newVideo));

    // A private post uploaded now stays out (same rule as the catalog)
    const priv = id();
    await Post.collection.insertOne({ _id: priv, user: authors[3], caption: "private", media: photo, createdAt: new Date(), visibility: "private" });
    const home3 = await recommend({ userId: String(me), surface: "home", limit: 20, random: () => 0.5 });
    assert.ok(!ids(home3).includes(String(priv)));
    // and no post comes twice
    assert.equal(new Set(ids(home3)).size, ids(home3).length);

    // What the app already has this session is not sent again
    const home4 = await recommend({ userId: String(me), surface: "home", limit: 3, excludeIds: [String(newPhoto), String(newVideo), unseenHome[0]], random: () => 0.5 });
    assert.deepEqual(ids(home4), unseenHome.slice(1, 4));
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
