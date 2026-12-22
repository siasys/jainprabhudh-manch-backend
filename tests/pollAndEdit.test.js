// Poll vote change / unvote / re-vote, and owner-only post edit.
// Runs without a database: the Post model's DB calls are replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("path");

// Stub modules that would open network connections when loaded.
const stubs = {
  [path.resolve(__dirname, "../config/redisClient.js")]: {
    get: async () => null, set: async () => {}, del: async () => {}, keys: async () => [],
  },
  [path.resolve(__dirname, "../websocket/socket.js")]: { getIo: () => null },
  [path.resolve(__dirname, "../utils/cache.js")]: {
    getOrSetCache: async (_k, fn) => fn(), invalidateCache: async () => {},
  },
};
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
// Native add-ons built for Windows can't load on every machine; the code
// under test doesn't use them.
const NATIVE = new Set(["bcrypt", "sharp", "canvas", "fluent-ffmpeg", "@ffmpeg-installer/ffmpeg"]);
Module._load = function (request, parent, isMain) {
  if (NATIVE.has(request)) return new Proxy(function () {}, { get: () => () => ({}) });
  try {
    const file = origResolve.call(this, request, parent, isMain);
    if (stubs[file]) return stubs[file];
  } catch (_) {}
  return origLoad.apply(this, arguments);
};

const mongoose = require("mongoose");
const Post = require("../model/SocialMediaModels/postModel");
const Notification = require("../model/SocialMediaModels/notificationModel");
const Hashtag = require("../model/SocialMediaModels/Hashtag");
const { voteOnPoll, editPost } = require("../controller/SocialMediaControllers/postController");

const id = () => new mongoose.Types.ObjectId();
const resMock = () => {
  const r = { code: 200, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  return r;
};

// in-memory "database"
let saved = null;
let notifs = [];
Post.updateOne = async (_q, upd) => { saved = upd.$set; return { acknowledged: true }; };
Notification.create = async (n) => { notifs.push(n); return n; };
Hashtag.findOneAndUpdate = async () => ({});

function pollDoc({ multi = false, type } = {}) {
  return new Post({
    user: id(), postType: "poll", type, pollQuestion: "Q?",
    pollOptions: ["A", "B", "C"], allowMultiple: multi,
    pollVotes: { 0: [], 1: [], 2: [] }, votedUsers: [],
  });
}
function serve(doc) {
  Post.findById = () => {
    const q = Promise.resolve(doc);
    q.populate = () => q;
    q.lean = () => q;
    return q;
  };
}
async function vote(doc, userId, optionIndex) {
  serve(doc);
  const res = resMock();
  await voteOnPoll({ params: { postId: doc._id.toString() }, body: { optionIndex }, user: { _id: userId } }, res);
  // copy what was written back into the doc, like the DB would
  if (saved) {
    Object.entries(saved.pollVotes).forEach(([k, v]) => doc.pollVotes.set(k, v));
    doc.votedUsers = saved.votedUsers;
  }
  return res;
}

test("single choice: vote once, re-tap keeps it, change any time", async () => {
  const doc = pollDoc();
  const me = id();
  let r = await vote(doc, me, 0);
  assert.equal(r.code, 200); assert.equal(r.body.action, "voted");
  assert.deepEqual(r.body.pollVotes[0], [me.toString()]);

  r = await vote(doc, me, 2);
  assert.equal(r.body.action, "changed");
  assert.deepEqual(r.body.pollVotes[0], []);
  assert.deepEqual(r.body.pollVotes[2], [me.toString()]);
  assert.equal(r.body.totalVotes, 1);

  r = await vote(doc, me, 2);
  assert.equal(r.body.action, "unchanged");
  assert.equal(r.body.totalVotes, 1);
  assert.equal(doc.votedUsers.length, 1);

  r = await vote(doc, me, 1);
  assert.equal(r.body.action, "changed");
  assert.deepEqual(r.body.pollVotes[1], [me.toString()]);
  assert.equal(r.body.totalVotes, 1);
});

test("multi choice: add and remove options independently", async () => {
  const doc = pollDoc({ multi: true });
  const me = id();
  await vote(doc, me, 0);
  let r = await vote(doc, me, 1);
  assert.equal(r.body.totalVotes, 2);
  r = await vote(doc, me, 0);
  assert.equal(r.body.action, "unvoted");
  assert.deepEqual(r.body.pollVotes[1], [me.toString()]);
  assert.deepEqual(r.body.pollVotes[0], []);
});

test("Sangh poll: each member has their own vote", async () => {
  const doc = pollDoc({ type: "sangh" });
  doc.sanghId = id();
  const a = id(), b = id();
  await vote(doc, a, 0);
  const r = await vote(doc, b, 1);
  assert.deepEqual(r.body.pollVotes[0], [a.toString()]);
  assert.deepEqual(r.body.pollVotes[1], [b.toString()]);
  assert.equal(r.body.totalVotes, 2);
});

test("voter comes from the token, not from the body", async () => {
  const doc = pollDoc();
  const me = id(), other = id();
  serve(doc);
  const res = resMock();
  await voteOnPoll({ params: { postId: doc._id.toString() }, body: { optionIndex: 0, userId: other.toString() }, user: { _id: me } }, res);
  assert.deepEqual(res.body.pollVotes[0], [me.toString()]);
});

test("bad option index is refused", async () => {
  const r = await vote(pollDoc(), id(), 7);
  assert.equal(r.code, 400);
});

async function edit(doc, userId, body) {
  serve(doc);
  saved = null;
  const res = resMock();
  await editPost({ params: { postId: doc._id.toString() }, body, user: { _id: userId } }, res, () => {});
  return res;
}

test("only the owner can edit", async () => {
  const doc = new Post({ user: id(), caption: "hi", postType: "text" });
  const r = await edit(doc, id(), { caption: "hacked" });
  assert.equal(r.code, 403);
  assert.equal(saved, null);
});

test("owner edits caption, location, tags and collaborators", async () => {
  const owner = id(), keep = id(), drop = id(), fresh = id(), tagged = id();
  const doc = new Post({
    user: owner, caption: "old", postType: "media",
    collaborators: [
      { user: keep, status: "accepted" },
      { user: drop, status: "pending" },
    ],
  });
  notifs = [];
  const r = await edit(doc, owner, {
    caption: "New caption #Jain #जैन",
    location: JSON.stringify({ name: "Palitana", city: "Palitana", state: "Gujarat" }),
    taggedUsers: JSON.stringify([tagged.toString(), owner.toString()]),
    collaborators: JSON.stringify([keep.toString(), fresh.toString()]),
  });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(saved.caption, "New caption #Jain #जैन");
  assert.deepEqual(saved.hashtags, ["jain", "जैन"]);
  assert.equal(saved.postLocation.city, "Palitana");
  assert.deepEqual(saved.taggedUsers, [tagged.toString()]); // owner not tagged
  const byUser = Object.fromEntries(saved.collaborators.map((c) => [c.user.toString(), c.status]));
  assert.deepEqual(byUser, { [keep.toString()]: "accepted", [fresh.toString()]: "pending" });
  assert.ok(saved.editedAt instanceof Date);
  const types = notifs.map((n) => `${n.type}:${n.receiverId}`).sort();
  assert.deepEqual(types, [`collaborator_invite:${fresh}`, `tag:${tagged}`].sort());
});

test("location can be removed and too many collaborators is refused", async () => {
  const owner = id();
  const doc = new Post({ user: owner, caption: "x", postLocation: { name: "A" } });
  let r = await edit(doc, owner, { location: "" });
  assert.equal(r.code, 200);
  assert.equal(saved.postLocation.name, null);
  r = await edit(doc, owner, { collaborators: JSON.stringify([id(), id(), id(), id(), id(), id()].map(String)) });
  assert.equal(r.code, 400);
});
