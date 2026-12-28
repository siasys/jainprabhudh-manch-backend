// 2.2.8 item 15: "Add to your story" for people mentioned in a story,
// against a throw-away database on the local MongoDB (skipped when none is
// running; the database is dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const emitted = [];
const socketPath = require.resolve(path.join(__dirname, "../websocket/socket"));
require.cache[socketPath] = {
  id: socketPath,
  filename: socketPath,
  loaded: true,
  exports: {
    getIo: () => ({ to: (room) => ({ emit: (ev, data) => emitted.push({ room, ev, data }) }) }),
  },
};

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_reshare228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("story reshare", async (t) => {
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
    const Friendship = require("../model/SocialMediaModels/friendshipModel");
    const Notification = require("../model/SocialMediaModels/notificationModel");
    const Story = require("../model/SocialMediaModels/storyModel");
    const Block = require("../model/Block User/Block");
    const story = require("../controller/SocialMediaControllers/storyController");

    const id = () => new mongoose.Types.ObjectId();
    const owner = id(); // public account
    const priv = id(); // private account
    const mentioned = id();
    const notMentioned = id();
    const fanOfMentioned = id(); // follows mentioned only
    const fanOfBoth = id(); // follows mentioned and priv
    const blocker = id();
    await User.collection.insertMany([
      { _id: owner, fullName: "Owner", username: "owner", accountType: "user", privacy: "public" },
      { _id: priv, fullName: "Priv", username: "priv", accountType: "user", privacy: "private" },
      { _id: mentioned, fullName: "Men", username: "men", accountType: "user", privacy: "public" },
      { _id: notMentioned, fullName: "Not", accountType: "user", privacy: "public" },
      { _id: fanOfMentioned, fullName: "Fan", accountType: "user", privacy: "public" },
      { _id: fanOfBoth, fullName: "Both", accountType: "user", privacy: "public" },
      { _id: blocker, fullName: "Blk", accountType: "user", privacy: "public" },
    ]);
    await Friendship.collection.insertMany([
      { follower: mentioned, following: priv, followStatus: "following" },
      { follower: fanOfMentioned, following: mentioned, followStatus: "following" },
      { follower: fanOfBoth, following: mentioned, followStatus: "following" },
      { follower: fanOfBoth, following: priv, followStatus: "following" },
    ]);
    await Block.collection.insertOne({ blocker, blocked: owner }); // blocker blocked the owner
    const as = (u) => ({ _id: u, id: String(u), type: "user", role: "user" });
    const mk = async (u, mentions, extra = {}) => {
      const r = await call(story.createStory, {
        user: as(u),
        body: {
          type: "text",
          text: JSON.stringify(["hello"]),
          textStyle: JSON.stringify([{}]),
          mentionUsers: JSON.stringify([mentions.map(String)]),
          visibility: "public",
          allowedUsers: "[]",
          ...extra,
        },
      });
      assert.equal(r.code, 201, JSON.stringify(r.body));
      const s = r.body.data;
      return { storyId: String(s._id), mediaId: String(s.media[s.media.length - 1]._id) };
    };
    const reshare = (u, p, body = {}) =>
      call(story.reshareStoryItem, { user: as(u), params: p, body });

    // public owner mentions `mentioned`
    const a = await mk(owner, [mentioned]);
    emitted.length = 0;
    const r1 = await reshare(mentioned, a);
    assert.equal(r1.code, 201, JSON.stringify(r1.body));
    assert.equal(r1.body.data.audienceLimited, false);
    // one notification to the owner, live too
    let notes = await Notification.find({ type: "story_reshare", receiverId: owner }).lean();
    assert.equal(notes.length, 1);
    assert.ok(emitted.some((e) => e.ev === "newNotification" && e.room === String(owner)));
    // twice: no second copy, no second notice
    const r2 = await reshare(mentioned, a);
    assert.equal(r2.code, 200);
    assert.equal(r2.body.already, true);
    notes = await Notification.find({ type: "story_reshare", receiverId: owner }).lean();
    assert.equal(notes.length, 1);

    // the reshare is on mentioned's story with "Reshared from @owner"
    const mine = await call(story.getStoriesByUser, { user: as(fanOfMentioned), params: { userId: String(mentioned) } });
    assert.equal(mine.code, 200);
    const items = mine.body.data.flatMap((s) => s.media);
    const re = items.find((m) => m.resharedFrom);
    assert.equal(re.resharedFrom.user.username, "owner");
    assert.equal(re.text, "hello");
    assert.deepEqual(re.mentionUsers, []);

    // refused: not mentioned, own story, blocked, expired, deleted
    assert.equal((await reshare(notMentioned, a)).code, 403);
    assert.equal((await reshare(owner, a)).code, 400);
    const b = await mk(owner, [blocker]);
    assert.equal((await reshare(blocker, b)).code, 404);
    const c = await mk(owner, [mentioned]);
    await Story.updateOne({ _id: c.storyId, "media._id": c.mediaId }, { $set: { "media.$.createdAt": new Date(Date.now() - 25 * 3600 * 1000) } });
    assert.equal((await reshare(mentioned, c)).code, 410);
    const d = await mk(owner, [mentioned]);
    await Story.updateOne({ _id: d.storyId, "media._id": d.mediaId }, { $set: { "media.$.isDeleted": true } });
    assert.equal((await reshare(mentioned, d)).code, 404);

    // private account's story: the reshare only reaches people who may see
    // the original (accepted followers of priv), and the app is told
    const e = await mk(priv, [mentioned]);
    const r3 = await reshare(mentioned, e);
    assert.equal(r3.code, 201, JSON.stringify(r3.body));
    assert.equal(r3.body.data.audienceLimited, true);
    const seen = async (viewer) => {
      const r = await call(story.getStoriesByUser, { user: as(viewer), params: { userId: String(mentioned) } });
      const all = (r.body.data || []).flatMap((s) => s.media);
      return all.some((m) => m.resharedFrom && String(m.resharedFrom.user._id || m.resharedFrom.user) === String(priv));
    };
    assert.equal(await seen(fanOfBoth), true, "follows both");
    assert.equal(await seen(fanOfMentioned), false, "does not follow the private owner");
    assert.equal(await seen(priv), true, "the original owner");
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
