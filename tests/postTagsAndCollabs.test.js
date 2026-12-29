// 2.2.8 items 11 + 12: tagged people and collaborators, against a throw-away
// database on the local MongoDB (skipped when none is running; dropped at
// the end).
//  11: profile posts and collab posts carry taggedUsers and
//      collaborators.user with name, photo, account type and business name
//      (they came as bare ids on the profile).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("path");

// Modules that open network connections or need cloud keys when loaded.
const emitted = [];
const stubs = {
  [path.resolve(__dirname, "../config/redisClient.js")]: {
    get: async () => null, set: async () => {}, del: async () => {}, keys: async () => [],
  },
  [path.resolve(__dirname, "../websocket/socket.js")]: {
    getIo: () => ({ to: (room) => ({ emit: (ev, data) => emitted.push({ room, ev, data }) }) }),
  },
  [path.resolve(__dirname, "../utils/cache.js")]: {
    getOrSetCache: async (_k, fn) => fn(), invalidateCache: async () => {},
  },
  [path.resolve(__dirname, "../config/s3Config.js")]: { s3Client: {}, DeleteObjectCommand: function () {}, PutObjectCommand: function () {} },
  [path.resolve(__dirname, "../middlewares/upload.js")]: { array: () => (q, s, n) => n(), single: () => (q, s, n) => n(), fields: () => (q, s, n) => n() },
  [path.resolve(__dirname, "../config/firebaseAdmin.js")]: { sendPushToUsers: async () => {} },
};
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const NATIVE = new Set(["bcrypt", "sharp", "canvas", "fluent-ffmpeg", "@ffmpeg-installer/ffmpeg"]);
Module._load = function (request, parent, isMain) {
  if (NATIVE.has(request)) return new Proxy(function () {}, { get: () => () => ({}) });
  try {
    const file = origResolve.call(this, request, parent, isMain);
    if (stubs[file]) return stubs[file];
  } catch (_) {}
  return origLoad.apply(this, arguments);
};

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_tags228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("tags and collaborators", async (t) => {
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
    const posts = require("../controller/SocialMediaControllers/postController");

    const id = () => new mongoose.Types.ObjectId();
    const owner = id();
    const biz = id();
    const tagged = id();
    const pendingCollab = id();
    await User.collection.insertMany([
      { _id: owner, firstName: "Aarav", lastName: "Shah", fullName: "Aarav Shah", accountType: "user", privacy: "public" },
      { _id: biz, firstName: "Amit", lastName: "Shah", fullName: "Amit Shah", accountType: "business", businessName: "Shah Sweets", privacy: "public" },
      { _id: tagged, firstName: "Diya", lastName: "Jain", fullName: "Diya Jain", accountType: "user", privacy: "public", profilePicture: "https://x/p.jpg" },
      { _id: pendingCollab, firstName: "Kabir", lastName: "M", fullName: "Kabir M", accountType: "user", privacy: "public" },
    ]);
    const postId = id();
    await Post.collection.insertOne({
      _id: postId,
      user: owner,
      caption: "with friends",
      postType: "media",
      media: [{ url: "https://x/a.jpg", type: "image" }],
      taggedUsers: [tagged],
      collaborators: [
        { user: biz, status: "accepted" },
        { user: pendingCollab, status: "pending" },
      ],
      likes: [],
      comments: [],
      visibility: "public",
      createdAt: new Date(),
    });

    // --- item 11: the profile's own posts
    const prof = await call(posts.getPostsByUser, { params: { userId: String(owner) }, query: {}, user: { _id: tagged } });
    assert.equal(prof.code, 200, JSON.stringify(prof.body));
    const p = prof.body.data.posts.find((x) => String(x._id) === String(postId));
    assert.equal(p.taggedUsers[0].fullName, "Diya Jain");
    assert.equal(p.taggedUsers[0].profilePicture, "https://x/p.jpg");
    const c = p.collaborators.find((x) => x.status === "accepted");
    assert.equal(c.user.businessName, "Shah Sweets");
    assert.equal(c.user.accountType, "business");

    // the collaborator's profile (collab posts): tags have names too
    const collab = await call(posts.getCollabPostsByUser, { params: { userId: String(biz) }, user: { _id: tagged } });
    assert.equal(collab.code, 200, JSON.stringify(collab.body));
    assert.equal(collab.body.posts.length, 1);
    assert.equal(collab.body.posts[0].taggedUsers[0].fullName, "Diya Jain");
    // pending collaborator does not get it on their profile
    const pend = await call(posts.getCollabPostsByUser, { params: { userId: String(pendingCollab) }, user: { _id: tagged } });
    assert.equal(pend.body.posts.length, 0);

    // --- item 12: collaboration notifications
    const Notification = require("../model/SocialMediaModels/notificationModel");
    const Friendship = require("../model/SocialMediaModels/friendshipModel");
    const notif = require("../controller/SocialMediaControllers/notificationController");
    const { visibilityContext } = require("../utils/visibility");
    const { processDuePosts } = require("../services/Postscheduler");
    const asViewer = (fn, req) =>
      new Promise((resolve, reject) =>
        visibilityContext(req, {}, () => call(fn, req).then(resolve, reject)),
      );
    const invitesTo = (uid, pid) =>
      Notification.find({ type: "collaborator_invite", receiverId: uid, postId: pid }).lean();

    // a followers-only mini; the invited person does not follow the owner
    const miniId = id();
    await Post.collection.insertOne({
      _id: miniId,
      user: owner,
      caption: "dance",
      postType: "media",
      media: [{ url: "https://x/v.mp4", type: "video" }],
      collaborators: [],
      taggedUsers: [],
      likes: [],
      comments: [],
      visibility: "followers",
      createdAt: new Date(),
    });
    emitted.length = 0;
    const ed = await asViewer(posts.editPost, {
      params: { postId: String(miniId) },
      body: { collaborators: JSON.stringify([String(biz), String(biz)]) },
      user: { _id: owner },
    });
    assert.equal(ed.code, 200, JSON.stringify(ed.body));
    let inv = await invitesTo(biz, miniId);
    assert.equal(inv.length, 1);
    assert.equal(inv[0].message, "invited you to collaborate on a mini"); // said "post"
    assert.ok(emitted.some((e) => e.ev === "newNotification" && e.room === String(biz)));

    // removed and invited again: still one invite, still actionable once
    await asViewer(posts.editPost, { params: { postId: String(miniId) }, body: { collaborators: "[]" }, user: { _id: owner } });
    await asViewer(posts.editPost, { params: { postId: String(miniId) }, body: { collaborators: JSON.stringify([String(biz)]) }, user: { _id: owner } });
    inv = await invitesTo(biz, miniId);
    assert.equal(inv.length, 1);

    // the invited person can open the mini from the invite (it is for
    // followers only and they do not follow the owner)
    const open = await asViewer(posts.getPostById, { params: { postId: String(miniId) }, query: {}, user: { _id: biz } });
    assert.equal(open.code, 200, JSON.stringify(open.body).slice(0, 200));
    // ...but someone else who does not follow still cannot
    const other = await asViewer(posts.getPostById, { params: { postId: String(miniId) }, query: {}, user: { _id: tagged } });
    assert.notEqual(other.code, 200);

    // accept: the owner is told, with "mini", live; a second answer is refused
    emitted.length = 0;
    const acc = await asViewer(notif.respondToCollaboratorInvite, {
      body: { notificationId: String(inv[0]._id), action: "accept" },
      user: { _id: biz },
    });
    assert.equal(acc.code, 200, JSON.stringify(acc.body));
    const again = await asViewer(notif.respondToCollaboratorInvite, {
      body: { notificationId: String(inv[0]._id), action: "reject" },
      user: { _id: biz },
    });
    assert.equal(again.code, 400);
    const answers = await Notification.find({ receiverId: owner, postId: miniId }).lean();
    assert.equal(answers.length, 1);
    assert.equal(answers[0].type, "collaborator_accepted");
    assert.equal(answers[0].message, "accepted your invite to collaborate on your mini");
    assert.ok(emitted.some((e) => e.ev === "newNotification" && e.room === String(owner)));
    const after = await Post.collection.findOne({ _id: miniId });
    assert.equal(after.collaborators[0].status, "accepted");

    // a scheduled photo post: invites go out once, when it is published
    const schedId = id();
    await Post.collection.insertOne({
      _id: schedId,
      user: owner,
      caption: "later",
      postType: "media",
      media: [{ url: "https://x/b.jpg", type: "image" }],
      collaborators: [{ user: pendingCollab, status: "pending" }],
      taggedUsers: [],
      likes: [],
      comments: [],
      visibility: "public",
      status: "scheduled",
      scheduledAt: new Date(Date.now() - 1000),
      createdAt: new Date(),
    });
    await Promise.all([processDuePosts(), processDuePosts()]);
    await processDuePosts();
    const pub = await Post.collection.findOne({ _id: schedId });
    assert.equal(pub.status, "published");
    const sInv = await invitesTo(pendingCollab, schedId);
    assert.equal(sInv.length, 1);
    assert.equal(sInv[0].message, "invited you to collaborate on a post");
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
