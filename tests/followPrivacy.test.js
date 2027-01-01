// 2.2.8: POST /api/friendship/follow takes the status from the account's
// privacy, not from the request body (no database: the models are stubbed).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

// recordSignal writes to the database: replace it before the controller loads
const interestPath = require.resolve(path.join(__dirname, "../utils/interest"));
require.cache[interestPath] = {
  id: interestPath,
  filename: interestPath,
  loaded: true,
  exports: { recordSignal: () => {}, WEIGHTS: { follow: 1, unfollow: -1 } },
};

const Friendship = require("../model/SocialMediaModels/friendshipModel");
const User = require("../model/UserRegistrationModels/userModel");
// 2.2.8 item 16: followUser also writes the follow notification
const Notification = require("../model/SocialMediaModels/notificationModel");
Notification.deleteMany = async () => ({ deletedCount: 0 });
Notification.create = async (doc) => ({ ...doc, toObject: () => doc });
const { followUser } = require("../controller/SocialMediaControllers/friendshipController");

const ME = "64b000000000000000000001";
const PUB = "64b000000000000000000002";
const PRIV = "64b000000000000000000003";
const GONE = "64b000000000000000000004";

const people = { [PUB]: { privacy: "public" }, [PRIV]: { privacy: "private" } };
let rows;
let created;

Friendship.findOne = async (q) =>
  rows.find((r) => r.follower === String(q.follower) && r.following === String(q.following)) || null;
Friendship.create = async (doc) => {
  const row = { ...doc, follower: String(doc.follower), following: String(doc.following) };
  rows.push(row);
  created.push(row);
  return row;
};
User.findById = (id) => ({
  select: () => ({ lean: async () => people[String(id)] || null }),
});
User.findByIdAndUpdate = async () => null;

const call = (body) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b }); return this; },
    };
    followUser({ body }, res, reject);
  });

test.beforeEach(() => {
  rows = [];
  created = [];
});

test("public account: following, even if the app asked for something else", async () => {
  const r = await call({ followerId: ME, followingId: PUB, followStatus: "pending" });
  assert.equal(r.code, 201);
  assert.equal(created[0].followStatus, "following");
});

test("private account: always a request, even if the app sent 'following' or nothing", async () => {
  const a = await call({ followerId: ME, followingId: PRIV, followStatus: "following" });
  assert.equal(a.code, 201);
  assert.equal(a.body.friendship.followStatus, "pending");
  rows = [];
  const b = await call({ followerId: ME, followingId: PRIV });
  assert.equal(b.body.friendship.followStatus, "pending");
});

test("second follow: 400 with the existing row, nothing new created", async () => {
  await call({ followerId: ME, followingId: PRIV });
  const again = await call({ followerId: ME, followingId: PRIV });
  assert.equal(again.code, 400);
  assert.equal(again.body.friendship.followStatus, "pending");
  assert.equal(created.length, 1);
});

test("unknown account and following yourself are refused", async () => {
  assert.equal((await call({ followerId: ME, followingId: GONE })).code, 404);
  assert.equal((await call({ followerId: ME, followingId: ME })).code, 400);
  assert.equal(created.length, 0);
});
