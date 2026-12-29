// 2.2.8 items 16 + 17, against a throw-away database on the local MongoDB
// (skipped when none is running; the database is dropped at the end).
//  17: a private account's story is only for the owner and accepted
//      followers, on every path (row, profile, highlights, view / like /
//      comment, mention + notification list). Public accounts unchanged.
//  16: one follow / request notification per follow, made by the server;
//      the app's own copy is dropped; reject removes the request; cancel
//      removes the notification; follow-requests lists pending ones.
const test = require("node:test");
const assert = require("node:assert/strict");

// The socket server pulls in the login token library, which does not load on
// every Node version: replace it with a recorder before the controllers load.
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
const DB = `jaintva_private228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("private stories and follow requests", async (t) => {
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
    const Post = require("../model/SocialMediaModels/postModel");
    const story = require("../controller/SocialMediaControllers/storyController");
    const hl = require("../controller/SocialMediaControllers/highlightController");
    const fr = require("../controller/SocialMediaControllers/friendshipController");
    const notif = require("../controller/SocialMediaControllers/notificationController");
    const { loadViewerContext, postVisibilityFilter } = require("../utils/visibility");

    const id = () => new mongoose.Types.ObjectId();
    const priv = id(); // private account
    const accepted = id(); // accepted follower of priv
    const pending = id(); // sent a request, not accepted
    const followedBack = id(); // priv follows them, they do not follow priv
    const stranger = id();
    const closeFriendNotFollower = id(); // in priv's close friends, not a follower
    const pub = id(); // public account
    await User.collection.insertMany([
      { _id: priv, fullName: "Priv", firstName: "Priv", accountType: "user", privacy: "private", closeFriends: [accepted, closeFriendNotFollower] },
      { _id: accepted, fullName: "Acc", firstName: "Acc", accountType: "user", privacy: "public" },
      { _id: pending, fullName: "Pen", firstName: "Pen", accountType: "user", privacy: "public" },
      { _id: followedBack, fullName: "Fb", firstName: "Fb", accountType: "user", privacy: "public" },
      { _id: stranger, fullName: "Str", firstName: "Str", accountType: "user", privacy: "public" },
      { _id: closeFriendNotFollower, fullName: "Cf", firstName: "Cf", accountType: "user", privacy: "public" },
      { _id: pub, fullName: "Pub", firstName: "Pub", accountType: "user", privacy: "public" },
    ]);
    await Friendship.collection.insertMany([
      { follower: accepted, following: priv, followStatus: "following" },
      { follower: pending, following: priv, followStatus: "pending" },
      { follower: priv, following: followedBack, followStatus: "following" },
      // everyone follows the public account
      ...[accepted, pending, followedBack, stranger].map((u) => ({ follower: u, following: pub, followStatus: "following" })),
    ]);
    const as = (u) => ({ _id: u, id: String(u), type: "user", role: "user" });

    // ---------- 17: a public story of a private account ----------
    const made = await call(story.createStory, {
      user: as(priv),
      body: {
        type: "text",
        text: JSON.stringify(["priv story"]),
        textStyle: JSON.stringify([{}]),
        // mentions: an accepted follower and a stranger
        mentionUsers: JSON.stringify([[String(accepted), String(stranger)]]),
        visibility: "public",
        allowedUsers: "[]",
      },
    });
    assert.equal(made.code, 201, JSON.stringify(made.body));
    const storyId = String(made.body.data._id);
    const mediaId = String(made.body.data.media[0]._id);

    const seesInRow = async (u) => {
      const r = await call(story.getAllStories, { user: as(u), query: { userId: String(u) } });
      assert.equal(r.code, 200);
      return r.body.data.some((s) => String(s.userId._id) === String(priv));
    };
    const seesOnProfile = async (u) => {
      const r = await call(story.getStoriesByUser, { user: as(u), params: { userId: String(priv) } });
      return r.code === 200 && r.body.data.length > 0;
    };
    assert.equal(await seesInRow(priv), true, "owner");
    assert.equal(await seesInRow(accepted), true, "accepted follower");
    assert.equal(await seesInRow(pending), false, "pending request");
    assert.equal(await seesInRow(followedBack), false, "followed by owner, not following back");
    assert.equal(await seesInRow(stranger), false, "stranger");
    assert.equal(await seesOnProfile(accepted), true);
    for (const u of [pending, followedBack, stranger, closeFriendNotFollower]) {
      assert.equal(await seesOnProfile(u), false, `profile hidden from ${u}`);
    }

    // mention: only the accepted follower is notified
    const mentions = await Notification.find({ type: "mention", storyId }).lean();
    assert.deepEqual(mentions.map((n) => String(n.receiverId)), [String(accepted)]);

    // direct ids: view / like / comment / lists refused for others
    const p = { storyId, mediaId };
    for (const [name, fn] of [
      ["view", story.viewStory],
      ["like", story.toggleStoryMediaLike],
      ["likes list", story.getStoryMediaLikes],
      ["comment", story.addStoryMediaComment],
      ["comments list", story.getStoryMediaComments],
    ]) {
      for (const u of [pending, stranger, followedBack]) {
        const r = await call(fn, { user: as(u), params: p, body: { mediaId, text: "x" } });
        assert.equal(r.code, 404, `${name} refused`);
      }
      const ok = await call(fn, { user: as(accepted), params: p, body: { mediaId, text: "hi" } });
      assert.notEqual(ok.code, 404, `${name} allowed for accepted follower`);
    }

    // close friends narrows, never widens
    const cf = await call(story.createStory, {
      user: as(priv),
      body: { type: "text", text: JSON.stringify(["cf only"]), visibility: "close_friends", allowedUsers: "[]" },
    });
    assert.equal(cf.code, 201);
    const rowFor = async (u) => {
      const r = await call(story.getAllStories, { user: as(u), query: { userId: String(u) } });
      const ring = r.body.data.find((s) => String(s.userId._id) === String(priv));
      return ring ? ring.media.map((m) => m.text) : [];
    };
    assert.deepEqual(await rowFor(accepted), ["priv story", "cf only"]);
    assert.deepEqual(await rowFor(closeFriendNotFollower), [], "close friend who is not a follower");

    // highlights
    const h = await call(hl.createHighlight, { user: as(priv), body: { title: "H", storyIds: [storyId] } });
    assert.equal(h.code, 201);
    const hlCount = async (u) => {
      const r = await call(hl.getUserHighlights, { user: as(u), params: { userId: String(priv) } });
      return r.body.highlights.reduce((n, x) => n + x.stories.length, 0);
    };
    assert.ok((await hlCount(accepted)) > 0);
    assert.equal(await hlCount(stranger), 0);
    assert.equal(await hlCount(pending), 0);

    // an account that turns private later: old mention notification of the
    // stranger (made while public) no longer carries the story
    await Notification.create({ senderId: priv, receiverId: stranger, type: "mention", message: "mentioned you in a story", storyId, mediaId });
    const list = await call(notif.getNotifications, { params: { userId: String(stranger) }, query: {} });
    const m = list.body.notifications.find((n) => n.type === "mention");
    assert.ok(m, "notification itself is still listed");
    assert.equal(m.storyData, undefined, "but without the story");
    const accList = await call(notif.getNotifications, { params: { userId: String(accepted) }, query: {} });
    const accM = accList.body.notifications.find((n) => n.type === "mention");
    assert.ok(accM.storyData && accM.storyData.media.length === 1, "accepted follower keeps the story");
    assert.deepEqual(Object.keys(accM.storyData).sort(), ["_id", "media"], "same shape as before");

    // public accounts work as before: everyone who follows sees it
    await call(story.createStory, {
      user: as(pub),
      body: { type: "text", text: JSON.stringify(["pub story"]), visibility: "public", allowedUsers: "[]" },
    });
    for (const u of [accepted, pending, followedBack, stranger]) {
      const r = await call(story.getAllStories, { user: as(u), query: { userId: String(u) } });
      assert.ok(r.body.data.some((s) => String(s.userId._id) === String(pub)), "public story seen");
    }

    // posts: a pending request no longer opens "followers" posts
    const pendCtx = await loadViewerContext(pending);
    assert.ok(!pendCtx.following.some((x) => String(x) === String(priv)), "pending is not following");
    assert.ok(pendCtx.following.some((x) => String(x) === String(pub)));
    const accCtx = await loadViewerContext(accepted);
    assert.ok(accCtx.following.some((x) => String(x) === String(priv)));
    await Post.collection.insertOne({ user: priv, caption: "f", visibility: "followers", media: [], createdAt: new Date() });
    const seenBy = async (ctx) => Post.collection.countDocuments({ user: priv, ...postVisibilityFilter(ctx, "user") });
    assert.equal(await seenBy(accCtx), 1);
    assert.equal(await seenBy(pendCtx), 0);

    // ---------- 16: follow requests ----------
    const requester = id();
    await User.collection.insertOne({ _id: requester, fullName: "Req", firstName: "Req", accountType: "user", privacy: "public" });
    const follow = await call(fr.followUser, { user: as(requester), body: { followerId: String(requester), followingId: String(priv) } });
    assert.equal(follow.code, 201);
    assert.equal(follow.body.friendship.followStatus, "pending");
    const reqNotifs = () => Notification.find({ senderId: requester, receiverId: priv, type: "follow" }).lean();
    let rows = await reqNotifs();
    assert.equal(rows.length, 1, "server made one request notification");
    assert.ok(
      emitted.some((e) => e.room === String(priv) && e.ev === "newNotification" && e.data.type === "follow"),
      "sent live to the owner",
    );
    assert.equal(rows[0].message, "requested to follow you!");

    // an installed app sends its own copy right after: dropped
    const dup = await call(notif.sendNotification, {
      body: { senderId: String(requester), receiverId: String(priv), type: "follow", message: "requested to follow you!" },
    });
    assert.equal(dup.code, 200);
    assert.equal(dup.body.duplicate, true);
    assert.equal((await reqNotifs()).length, 1, "still one");

    // it shows in the owner's list with status pending (Accept / Reject)
    const ownerList = await call(notif.getNotifications, { params: { userId: String(priv) }, query: {} });
    const item = ownerList.body.notifications.find((n) => n.type === "follow" && String(n.senderId._id) === String(requester));
    assert.equal(item.senderFollowStatus, "pending");

    // follow-requests lists pending, not accepted follows
    const reqs = await call(fr.getFollowRequests, { params: { userId: String(priv) } });
    const reqIds = reqs.body.requests.map((r) => String(r.follower._id)).sort();
    assert.deepEqual(reqIds, [String(pending), String(requester)].sort());

    // reject: request and its notification gone, not a follower
    const rej = await call(fr.rejectFollowRequest, { body: { followerId: String(requester), followingId: String(priv) } });
    assert.equal(rej.code, 200);
    assert.equal(await Friendship.countDocuments({ follower: requester, following: priv }), 0);
    assert.equal((await reqNotifs()).length, 0);
    const st = await call(fr.getFollowStatus, { params: { followerId: String(requester), followingId: String(priv) } });
    assert.equal(st.body.followStatus, "none", "rejected person is not a follower");

    // request again, then cancel (unfollow): notification removed
    await call(fr.followUser, { user: as(requester), body: { followerId: String(requester), followingId: String(priv) } });
    assert.equal((await reqNotifs()).length, 1);
    await call(fr.unfollowUser, { body: { followerId: String(requester), followingId: String(priv) } });
    assert.equal((await reqNotifs()).length, 0, "cancelled request leaves no notification");

    // request again, accept: stays a follower after refresh
    await call(fr.followUser, { user: as(requester), body: { followerId: String(requester), followingId: String(priv) } });
    const acc = await call(fr.acceptFollowRequest, { body: { followerId: String(requester), followingId: String(priv) } });
    assert.equal(acc.code, 200);
    const st2 = await call(fr.getFollowStatus, { params: { followerId: String(requester), followingId: String(priv) } });
    assert.equal(st2.body.followStatus, "following");
    assert.equal((await reqNotifs()).length, 1, "exactly one notification for this request");

    // public account: one "started following" notification
    const f2 = await call(fr.followUser, { user: as(requester), body: { followerId: String(requester), followingId: String(pub) } });
    assert.equal(f2.body.friendship.followStatus, "following");
    const pubN = await Notification.find({ senderId: requester, receiverId: pub, type: "follow" }).lean();
    assert.equal(pubN.length, 1);
    assert.equal(pubN[0].message, "started following you!");
  } finally {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }
});
