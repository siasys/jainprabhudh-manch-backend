// Story row: one ring per person (next build after 2.2.7 build 79).
// Part 1 needs no database. Part 2 runs the real story handlers against a
// throw-away database on the local MongoDB (skipped when none is running);
// the database is dropped at the end.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mergeStoriesByOwner, storyGroupKey } = require("../utils/storyGroups");

const H = 60 * 60 * 1000;
const at = (hoursAgo) => new Date(Date.now() - hoursAgo * H);

// ── Part 1: merge rules (no database) ─────────────────────────────────────
test("two records of one person become one entry, items oldest -> newest", () => {
  const user = { _id: "u1", fullName: "A" };
  const older = { _id: "s1", userId: user, createdAt: at(30), media: [{ _id: "m1", createdAt: at(10) }] };
  const newer = { _id: "s2", userId: user, createdAt: at(5), media: [{ _id: "m3", createdAt: at(1) }, { _id: "m2", createdAt: at(4) }] };
  const other = { _id: "s9", userId: { _id: "u2" }, createdAt: at(2), media: [{ _id: "x1", createdAt: at(2) }] };
  const out = mergeStoriesByOwner([newer, other, older]);
  assert.equal(out.length, 2);
  const a = out.find((s) => s.userId._id === "u1");
  assert.equal(a._id, "s2", "the newest record is the base");
  assert.deepEqual(a.media.map((m) => m._id), ["m1", "m2", "m3"]);
  assert.deepEqual(a.media.map((m) => m._storyId), ["s1", "s2", "s2"]);
  assert.deepEqual(a.storyIds.sort(), ["s1", "s2"]);
});

test("a Sangh story stays its own entry; muted flag survives the merge", () => {
  const u = { _id: "u1" };
  const out = mergeStoriesByOwner([
    { _id: "p1", userId: u, createdAt: at(3), media: [{ _id: "a", createdAt: at(3) }], isMuted: true },
    { _id: "g1", userId: u, isSanghStory: true, sanghId: { _id: "sg" }, createdAt: at(2), media: [{ _id: "b", createdAt: at(2) }], isMuted: true },
    { _id: "p2", userId: u, createdAt: at(1), media: [{ _id: "c", createdAt: at(1) }], isMuted: true },
  ]);
  assert.equal(out.length, 2);
  assert.equal(storyGroupKey(out[0]), "u1|user");
  assert.equal(out[0].media.length, 2);
  assert.equal(out[0].isMuted, true);
  assert.equal(storyGroupKey(out[1]), "u1|sangh|sg");
});

test("records with no media are dropped; running the merge twice changes nothing", () => {
  const u = { _id: "u1" };
  const once = mergeStoriesByOwner([
    { _id: "e", userId: u, createdAt: at(1), media: [] },
    { _id: "s", userId: u, createdAt: at(2), media: [{ _id: "m", createdAt: at(2) }] },
  ]);
  assert.equal(once.length, 1);
  assert.deepEqual(mergeStoriesByOwner(once), once);
});

// ── Part 2: real handlers on a throw-away database ───────────────────────
const MONGO = process.env.STORY_ROW_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_storyrow_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("server: new story joins the newest open record, feed sends one entry per person, delete finds the right record", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const Story = require("../model/SocialMediaModels/storyModel");
    const User = require("../model/UserRegistrationModels/userModel");
    const ctrl = require("../controller/SocialMediaControllers/storyController");

    const owner = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: owner, fullName: "Row Tester", firstName: "Row", accountType: "user" });
    const me = { _id: owner, id: String(owner), type: "user" };

    // Record 1: made 30 h ago, one item 20 h ago (still live).
    // Record 2: made 10 h ago, in a highlight, one item 10 h ago.
    // Record 3: made 2 h ago (open), one item 2 h ago.
    await Story.collection.insertMany([
      { _id: new mongoose.Types.ObjectId(), userId: owner, isSanghStory: false, createdAt: at(30), updatedAt: at(20),
        media: [{ _id: new mongoose.Types.ObjectId(), url: "", type: "text", text: "r1", createdAt: at(20), views: [], likes: [], comments: [], mentionUsers: [] }] },
      { _id: new mongoose.Types.ObjectId(), userId: owner, isSanghStory: false, isHighlighted: true, createdAt: at(10), updatedAt: at(10),
        media: [{ _id: new mongoose.Types.ObjectId(), url: "", type: "text", text: "r2", createdAt: at(10), views: [], likes: [], comments: [], mentionUsers: [] }] },
      { _id: new mongoose.Types.ObjectId(), userId: owner, isSanghStory: false, createdAt: at(2), updatedAt: at(2),
        media: [{ _id: new mongoose.Types.ObjectId(), url: "", type: "text", text: "r3", createdAt: at(2), views: [], likes: [], comments: [], mentionUsers: [] }] },
    ]);
    const r3 = await Story.findOne({ "media.text": "r3" });

    // createStory: text story goes into record 3 (newest open), not a new one
    const made = await call(ctrl.createStory, { user: me, body: { text: JSON.stringify(["new one"]) } });
    assert.equal(made.code, 201, JSON.stringify(made.body));
    assert.equal(String(made.body.data._id), String(r3._id));
    assert.equal(await Story.countDocuments({ userId: owner }), 3, "no new record");

    // feed: one entry for this person with all 4 live items, oldest first
    const feed = await call(ctrl.getAllStories, { user: me, query: { userId: String(owner) } });
    assert.equal(feed.code, 200);
    const mine = feed.body.data.filter((s) => String(s.userId._id) === String(owner));
    assert.equal(mine.length, 1, "one ring per person");
    assert.deepEqual(mine[0].media.map((m) => m.text), ["r1", "r2", "r3", "new one"]);
    assert.equal(String(mine[0]._id), String(r3._id));
    assert.equal(mine[0].storyIds.length, 3);
    const r1Item = mine[0].media[0];
    assert.notEqual(String(r1Item._storyId), String(mine[0]._id));

    // delete: an older app sends the entry id (record 3) for an item of
    // record 1; the server finds record 1 and removes only that item
    const del = await call(ctrl.deleteStoryMedia, {
      user: { _id: owner, role: "user" },
      params: { storyId: String(mine[0]._id), mediaId: String(r1Item._id) },
    });
    assert.equal(del.code, 200, JSON.stringify(del.body));
    assert.equal(del.body.storyDeleted, true, "record 1 had one item, so it is removed");
    assert.equal(await Story.countDocuments({ _id: r1Item._storyId }), 0);
    assert.equal((await Story.findById(r3._id)).media.length, 2, "record 3 untouched");

    // another person's item can't be deleted through the fallback
    const stranger = new mongoose.Types.ObjectId();
    const r2 = await Story.findOne({ "media.text": "r2" });
    const no = await call(ctrl.deleteStoryMedia, {
      user: { _id: stranger, role: "user" },
      params: { storyId: String(r3._id), mediaId: String(r2.media[0]._id) },
    });
    assert.equal(no.code, 403);
  } finally {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }
});
