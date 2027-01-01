// 31 Dec 2026.
// - Chat list: GET /messages/conversation/:userId also sends previewKind
//   (post / mini / story_reply / story_comment / photo) and storyText, so
//   the app names what was sent instead of "[Attachment]". Old fields stay.
// - Presence: "online" only while connected and not in the background;
//   lastSeen comes from the saved time when this server has none, and is
//   saved on every status change (never emptied).
// The database part runs against a throw-away database on the local MongoDB
// (skipped when none is running; the database is dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const { previewKindOf } = require("../utils/chatPreview");
const { presenceOf, savedLastSeenFor } = require("../utils/presence");

test("previewKindOf", () => {
  assert.equal(previewKindOf({ post: "p", attachments: [{ type: "video" }] }), "mini");
  assert.equal(previewKindOf({ post: "p", attachments: [{ type: "image" }] }), "post");
  assert.equal(previewKindOf({ post: "p", attachments: [{ type: "poll" }] }), "post");
  assert.equal(previewKindOf({ post: "p" }), "post");
  assert.equal(previewKindOf({ storyReply: { story: "s", kind: "reply" } }), "story_reply");
  assert.equal(previewKindOf({ storyReply: { story: "s", kind: "comment" } }), "story_comment");
  assert.equal(previewKindOf({ message: "Image", attachments: [{ type: "image" }] }), "photo");
  assert.equal(previewKindOf({ message: "hello", attachments: [] }), null);
  assert.equal(previewKindOf(null), null);
});

test("presenceOf", () => {
  const t1 = new Date("2026-12-31T08:00:00Z");
  const t0 = new Date("2026-12-30T08:00:00Z");
  // connected and active
  assert.deepEqual(presenceOf({ connected: true, memory: { status: "online", lastSeen: null } }), { status: "online", lastSeen: null });
  // connected but the app is in the background: offline with the leave time (was "online")
  assert.deepEqual(presenceOf({ connected: true, memory: { status: "offline", lastSeen: t1 } }), { status: "offline", lastSeen: t1 });
  // gone, server saw it
  assert.deepEqual(presenceOf({ connected: false, memory: { status: "offline", lastSeen: t1 }, savedLastSeen: t0 }), { status: "offline", lastSeen: t1 });
  // server restarted: saved time
  assert.deepEqual(presenceOf({ connected: false, memory: undefined, savedLastSeen: t0 }), { status: "offline", lastSeen: t0 });
  assert.deepEqual(presenceOf({ connected: false, memory: { status: "online", lastSeen: null }, savedLastSeen: t0 }), { status: "offline", lastSeen: t0 });
  // never known: null (the app shows no line)
  assert.deepEqual(presenceOf({ connected: false }), { status: "offline", lastSeen: null });
  // connected, nothing in memory yet: online
  assert.equal(presenceOf({ connected: true }).status, "online");
});

test("savedLastSeenFor never empties the saved time", () => {
  const now = new Date("2026-12-31T09:00:00Z");
  const left = new Date("2026-12-31T08:59:00Z");
  assert.equal(savedLastSeenFor({ status: "offline", lastSeen: left }, now), left);
  assert.equal(savedLastSeenFor({ status: "online", lastSeen: null }, now), now);
});

// --- database part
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
const DB = `jaintva_chatlist_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("recent chats list names shared posts, Minis, story replies and photos", async (t) => {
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
    const { Message } = require("../model/SocialMediaModels/messageModel");
    const msg = require("../controller/SocialMediaControllers/messageController");
    const id = () => new mongoose.Types.ObjectId();
    const me = id();
    const people = [id(), id(), id(), id(), id(), id()];
    await User.collection.insertMany([
      { _id: me, fullName: "Me", accountType: "user" },
      ...people.map((p, i) => ({ _id: p, fullName: `P${i}`, accountType: "user" })),
    ]);
    const mini = id();
    const photoPost = id();
    await Post.collection.insertMany([
      { _id: mini, user: people[0], postType: "media", media: [{ type: "video", url: "https://cdn.test/v.mp4" }] },
      { _id: photoPost, user: people[1], postType: "media", media: [{ type: "image", url: "https://cdn.test/i.jpg" }] },
    ]);

    // shared Mini and shared post, through the real share endpoint
    for (const [to, post] of [[people[0], mini], [people[1], photoPost]]) {
      const r = await call(msg.sharePost, {
        body: { sender: String(me), receiver: String(to), postId: String(post) },
        user: { _id: me },
      });
      assert.equal(r.code, 201, JSON.stringify(r.body));
    }
    const base = Date.now();
    await new Message({ sender: people[2], receiver: me, message: "↩️ Replied to your story: \"nice\"", messageType: "story", storyReply: { story: id(), media: id(), owner: me, kind: "reply", text: "nice" }, createdAt: new Date(base + 1000) }).save();
    await new Message({ sender: people[3], receiver: me, message: "💬 Commented on your story: \"wow\"", messageType: "story", storyReply: { story: id(), media: id(), owner: me, kind: "comment", text: "wow" }, createdAt: new Date(base + 2000) }).save();
    await new Message({ sender: people[4], receiver: me, message: "Image", attachments: [{ type: "image", url: "https://cdn.test/c.jpg" }], createdAt: new Date(base + 3000) }).save();
    await new Message({ sender: people[5], receiver: me, message: "Kem cho", createdAt: new Date(base + 4000) }).save();

    const r = await call(msg.getConversation, { params: { userId: String(me) } });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const rows = r.body.data;
    const by = (p) => rows.find((x) => String(x.sender._id) === String(p) || String(x.receiver._id) === String(p));
    assert.equal(by(people[0]).previewKind, "mini");
    assert.equal(by(people[1]).previewKind, "post");
    assert.equal(by(people[2]).previewKind, "story_reply");
    assert.equal(by(people[2]).storyText, "nice");
    assert.equal(by(people[3]).previewKind, "story_comment");
    assert.equal(by(people[3]).storyText, "wow");
    assert.equal(by(people[4]).previewKind, "photo");
    assert.equal(by(people[5]).previewKind, null);
    assert.equal(by(people[5]).storyText, undefined);
    // old fields unchanged (older apps): text decrypted, counts, users
    assert.equal(by(people[5]).message, "Kem cho");
    assert.equal(by(people[4]).message, "Image");
    assert.equal(by(people[0]).message, "");
    assert.equal(by(people[5]).unreadCount, 1);
    assert.equal(by(people[0]).unreadCount, 0); // my own share
    for (const row of rows) {
      for (const k of ["_id", "sender", "receiver", "message", "createdAt", "unreadCount"]) assert.ok(k in row, k);
    }
  } finally {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }
});
