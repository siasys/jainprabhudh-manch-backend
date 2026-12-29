// 2.2.8 item 18: a reply / comment on a story shows that story in the chat
// (preview kept on the message) and says whether the reader can still open
// it: deleted, expired (over 24 h) and no-longer-allowed stories are shown as
// such, and their picture is not handed out any more. Throw-away database on
// the local MongoDB (skipped when none is running; dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const stub = (rel, exports) => {
  const p = require.resolve(path.join(__dirname, rel));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub("../websocket/socket", {
  getIo: () => ({ to: () => ({ emit: () => {} }) }),
  getUserStatus: () => null,
  markEmitted: () => {},
});
stub("../config/firebaseAdmin", { sendPushToUsers: async () => {} });
stub("../config/s3Config", { s3Client: {}, DeleteObjectCommand: function () {} });
stub("../utils/cache", { getOrSetCache: (k, fn) => fn(), invalidateCache: async () => {} });

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_storyreply228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("story reply in chat", async (t) => {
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
    const Story = require("../model/SocialMediaModels/storyModel");
    const Friendship = require("../model/SocialMediaModels/friendshipModel");
    const msg = require("../controller/SocialMediaControllers/messageController");
    const id = () => new mongoose.Types.ObjectId();
    const owner = id(); // private account
    const fan = id(); // accepted follower
    const stranger = id();
    await User.collection.insertMany([
      { _id: owner, fullName: "Owner", accountType: "user", privacy: "private" },
      { _id: fan, fullName: "Fan", accountType: "user" },
      { _id: stranger, fullName: "Stranger", accountType: "user" },
    ]);
    const follow = await Friendship.collection.insertOne({ follower: fan, following: owner, followStatus: "following" });
    const img = id();
    const txt = id();
    const old = id();
    const story = await Story.collection.insertOne({
      userId: owner,
      isSanghStory: false,
      createdAt: new Date(),
      media: [
        { _id: img, type: "image", url: "https://cdn/x.jpg", small: "https://cdn/x_s.jpg", visibility: "public", createdAt: new Date() },
        { _id: txt, type: "text", url: "", text: "Jai Jinendra", textStyle: { gradientColors: ["#B71C1C", "#FF8A2B"] }, visibility: "public", createdAt: new Date() },
        { _id: old, type: "image", url: "https://cdn/old.jpg", visibility: "public", createdAt: new Date(Date.now() - 25 * 3600 * 1000) },
      ],
    });
    const storyId = String(story.insertedId);
    const send = (from, to, extra) =>
      call(msg.createMessage, {
        body: { sender: String(from), receiver: String(to), message: '↩️ Replied to your story: "nice"', ...extra },
        user: { _id: from, type: "user" },
      });
    const read = async (me, other) => {
      const r = await call(msg.getMessages, {
        params: {},
        query: { sender: String(me), receiver: String(other) },
        user: { _id: me },
      });
      const rows = (r.body && (r.body.data || r.body.messages)) || [];
      return Array.isArray(rows) ? rows : rows.messages || [];
    };

    // a reply keeps which story item it was, with a preview
    const a = await send(fan, owner, { storyId, storyMediaId: String(img), storyCommentText: "nice", storyReplyKind: "reply" });
    assert.ok(a.code < 300, JSON.stringify(a.body));
    const b = await send(fan, owner, { storyId, storyMediaId: String(txt), storyCommentText: "wow", storyReplyKind: "comment" });
    assert.ok(b.code < 300);
    let rows = await read(owner, fan);
    const onImg = rows.find((m) => m.storyReply && String(m.storyReply.media) === String(img));
    assert.ok(onImg, "image story reply has its card");
    assert.equal(onImg.storyReply.thumbnail, "https://cdn/x_s.jpg");
    assert.equal(onImg.storyReply.kind, "reply");
    assert.equal(onImg.storyReply.text, "nice");
    assert.equal(onImg.storyReply.available, true);
    assert.equal(String(onImg.storyReply.owner), String(owner));
    assert.equal(onImg.messageType, "story");
    const onTxt = rows.find((m) => m.storyReply && String(m.storyReply.media) === String(txt));
    assert.equal(onTxt.storyReply.mediaType, "text");
    assert.equal(onTxt.storyReply.textPreview, "Jai Jinendra");
    assert.equal(onTxt.storyReply.background, "#B71C1C");
    assert.equal(onTxt.storyReply.kind, "comment");

    // an old app (no item id) still gets the card, found by its picture
    const c = await send(fan, owner, { storyId, storyThumbnail: "https://cdn/x.jpg", storyCommentText: "old app" });
    assert.ok(c.code < 300);
    rows = await read(owner, fan);
    assert.equal(String(rows.find((m) => m.storyReply && m.storyReply.text === "old app").storyReply.media), String(img));

    // someone who may not see the story gets no card (a plain message)
    await send(stranger, owner, { storyId, storyMediaId: String(img), storyCommentText: "x" });
    const strangerRows = await read(owner, stranger);
    assert.ok(strangerRows.length > 0);
    assert.equal(strangerRows[0].storyReply, undefined);

    // expired item: card stays, marked expired
    await send(fan, owner, { storyId, storyMediaId: String(old), storyCommentText: "late" });
    // (sent while it was already old: it is still the owner's to see, so it
    // is kept; it reads as expired)
    rows = await read(fan, owner);
    const late = rows.find((m) => m.storyReply && m.storyReply.text === "late");
    assert.equal(late.storyReply.available, false);
    assert.equal(late.storyReply.reason, "expired");

    // the follower is removed: the card can no longer be opened by them,
    // and its picture is not sent any more
    await Friendship.collection.deleteOne({ _id: follow.insertedId });
    rows = await read(fan, owner);
    const hidden = rows.find((m) => m.storyReply && m.storyReply.text === "nice");
    assert.equal(hidden.storyReply.available, false);
    assert.equal(hidden.storyReply.reason, "hidden");
    assert.equal(hidden.storyReply.thumbnail, null);
    // the owner still sees it
    rows = await read(owner, fan);
    assert.equal(rows.find((m) => m.storyReply && m.storyReply.text === "nice").storyReply.available, true);

    // deleted item
    await Story.collection.updateOne({ _id: story.insertedId, "media._id": img }, { $set: { "media.$.isDeleted": true } });
    rows = await read(owner, fan);
    const gone = rows.find((m) => m.storyReply && m.storyReply.text === "nice");
    assert.equal(gone.storyReply.available, false);
    assert.equal(gone.storyReply.reason, "deleted");
    assert.equal(gone.storyReply.thumbnail, null);
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
