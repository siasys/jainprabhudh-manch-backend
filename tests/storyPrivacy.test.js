// Story privacy: a story shared "Only with" chosen people is seen only by
// those people and the owner, on every path that shows a story.
// Runs the real handlers against a throw-away database on the local MongoDB
// (skipped when none is running); the database is dropped at the end.
const test = require("node:test");
const assert = require("node:assert/strict");

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_storyprivacy_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("server: an 'only' story reaches only the chosen people and the owner", async (t) => {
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
    const ctrl = require("../controller/SocialMediaControllers/storyController");
    const hl = require("../controller/SocialMediaControllers/highlightController");

    const id = () => new mongoose.Types.ObjectId();
    const owner = id(); // shares the story
    const chosen = id(); // picked in "Only share with", also mentioned
    const mentionedOnly = id(); // follower, mentioned but NOT picked
    const follower = id(); // plain follower, not picked
    await User.collection.insertMany(
      [owner, chosen, mentionedOnly, follower].map((_id, i) => ({
        _id, fullName: `P${i}`, firstName: `P${i}`, accountType: "user",
      })),
    );
    // everybody follows the owner, and the owner follows everybody back
    const rows = [];
    for (const u of [chosen, mentionedOnly, follower]) {
      rows.push({ follower: u, following: owner, followStatus: "following" });
      rows.push({ follower: owner, following: u, followStatus: "following" });
    }
    await Friendship.collection.insertMany(rows);

    const as = (u) => ({ _id: u, id: String(u), type: "user", role: "user" });

    // the app's exact form fields (StoryUploadScreen)
    const made = await call(ctrl.createStory, {
      user: as(owner),
      body: {
        type: "text",
        text: JSON.stringify(["only for chosen"]),
        textStyle: JSON.stringify([{}]),
        mentionUsers: JSON.stringify([[String(chosen), String(mentionedOnly)]]),
        caption: "",
        visibility: "only",
        allowedUsers: JSON.stringify([String(chosen)]),
      },
    });
    assert.equal(made.code, 201, JSON.stringify(made.body));
    const story = made.body.data;
    const item = story.media[0];
    assert.equal(item.visibility, "only", "visibility saved");
    assert.deepEqual(item.allowedUsers.map(String), [String(chosen)], "allowedUsers saved");
    const storyId = String(story._id);
    const mediaId = String(item._id);

    // what the app's privacy guard reads, after JSON like on the phone:
    // the create answer echoes the audience on the new item ...
    const wire = JSON.parse(JSON.stringify(made.body));
    assert.equal(wire.data.media[wire.data.media.length - 1].visibility, "only");
    // ... and every item in the story row carries `visibility`, also old
    // items saved before the field existed (schema default "public")
    await mongoose.connection.db.collection("stories").insertOne({
      userId: chosen, isSanghStory: false, createdAt: new Date(),
      media: [{ _id: id(), url: "", type: "text", text: "old item", createdAt: new Date(), views: [], likes: [], comments: [], mentionUsers: [] }],
    });
    const rowWire = JSON.parse(JSON.stringify((await call(ctrl.getAllStories, { user: as(owner), query: { userId: String(owner) } })).body));
    const rowItems = rowWire.data.flatMap((s) => s.media);
    assert.ok(rowItems.length >= 2);
    assert.ok(rowItems.every((m) => Object.prototype.hasOwnProperty.call(m, "visibility")), "guard sees the field");

    const seesInRow = async (u) => {
      const r = await call(ctrl.getAllStories, { user: as(u), query: { userId: String(u) } });
      assert.equal(r.code, 200);
      return r.body.data.some((s) => String(s.userId._id) === String(owner));
    };
    const seesOnProfile = async (u) => {
      const r = await call(ctrl.getStoriesByUser, { user: as(u), params: { userId: String(owner) } });
      return r.code === 200 && r.body.data.length > 0;
    };

    // story row (Home) + profile ring / viewer (GET /stories/:userId)
    assert.equal(await seesInRow(owner), true, "owner sees own story");
    assert.equal(await seesInRow(chosen), true, "chosen person sees it");
    assert.equal(await seesInRow(mentionedOnly), false, "mentioned-but-not-chosen does not");
    assert.equal(await seesInRow(follower), false, "plain follower does not");
    assert.equal(await seesOnProfile(chosen), true);
    assert.equal(await seesOnProfile(mentionedOnly), false);
    assert.equal(await seesOnProfile(follower), false);

    // notifications: only the chosen person gets the mention
    const mentions = await Notification.find({ type: "mention", storyId }).lean();
    assert.deepEqual(mentions.map((n) => String(n.receiverId)), [String(chosen)]);

    // highlights on the owner's profile
    const h = await call(hl.createHighlight, {
      user: as(owner), body: { title: "H", storyIds: [storyId] },
    });
    assert.equal(h.code, 201, JSON.stringify(h.body));
    const hlFor = async (u) => {
      const r = await call(hl.getUserHighlights, { user: as(u), params: { userId: String(owner) } });
      return r.body.highlights.reduce((n, x) => n + x.stories.length, 0);
    };
    assert.equal(await hlFor(owner), 1);
    assert.equal(await hlFor(chosen), 1);
    assert.equal(await hlFor(follower), 0, "highlight hidden from a follower");

    // direct story calls with the ids (view, like, comment, lists)
    const p = { storyId, mediaId };
    const blocked = async (fn, u, extra = {}) => {
      const r = await call(fn, { user: as(u), params: p, body: { mediaId, text: "hi" }, ...extra });
      return r.code === 404;
    };
    for (const [name, fn] of [
      ["view", ctrl.viewStory],
      ["like", ctrl.toggleStoryMediaLike],
      ["likes list", ctrl.getStoryMediaLikes],
      ["comment", ctrl.addStoryMediaComment],
      ["comments list", ctrl.getStoryMediaComments],
    ]) {
      assert.equal(await blocked(fn, follower), true, `${name}: follower is refused`);
      assert.equal(await blocked(fn, chosen), false, `${name}: chosen person allowed`);
    }
    const after = await mongoose.connection.db.collection("stories").findOne({ _id: new mongoose.Types.ObjectId(storyId) });
    const m = after.media[0];
    assert.deepEqual(m.views.map((v) => String(v.userId)), [String(chosen)], "only the chosen person's view counted");
    assert.ok(m.comments.every((c) => String(c.userId) === String(chosen)), "no comment from a follower");

    // a public item added later is seen by every follower, the private one
    // in the same ring stays hidden (no change for public stories)
    const pub = await call(ctrl.createStory, {
      user: as(owner),
      body: { type: "text", text: JSON.stringify(["public one"]), visibility: "public", allowedUsers: "[]" },
    });
    assert.equal(pub.code, 201);
    const r = await call(ctrl.getAllStories, { user: as(follower), query: { userId: String(follower) } });
    const ring = r.body.data.find((s) => String(s.userId._id) === String(owner));
    assert.deepEqual(ring.media.map((x) => x.text), ["public one"]);
    const r2 = await call(ctrl.getAllStories, { user: as(chosen), query: { userId: String(chosen) } });
    const ring2 = r2.body.data.find((s) => String(s.userId._id) === String(owner));
    assert.deepEqual(ring2.media.map((x) => x.text), ["only for chosen", "public one"]);
  } finally {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }
});
