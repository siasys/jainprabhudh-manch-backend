// Deleting a Tirth (item 4): everything linked to that Tirth goes, nothing
// of another Tirth is touched, the account stays (only its role for the
// deleted Tirth goes), Donation records stay, announcements of a Tirth that
// is gone are not shown, and a delete that fails half way keeps the Tirth
// and can simply be tried again. Real handlers, throw-away local database
// (skipped when no MongoDB is running); the database is dropped at the end.
const test = require("node:test");
const assert = require("node:assert/strict");

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_tirthdel_test_${process.pid}`;

// the controller loads the S3 client: dummy values, nothing is sent
for (const k of ["AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_BUCKET_NAME"]) {
  process.env[k] = process.env[k] || "test";
}

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res)).catch(reject);
  });

test("delete a Tirth: only its data goes, the account and donations stay, retry is safe", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const { ObjectId } = mongoose.Types;
    const cleanup = require("../services/tirthCleanup");
    const Tirth = require("../model/TirthModels/tirthModel");
    const User = require("../model/UserRegistrationModels/userModel");
    const Post = require("../model/SocialMediaModels/postModel");
    const Notification = require("../model/SocialMediaModels/notificationModel");
    const Report = require("../model/SocialMediaModels/Report");
    const Donation = require("../model/Donation/donation");
    const c = require("../controller/TirthControllers/tirthController");
    const ann = require("../controller/TirthControllers/tirthAnnouncementController");

    const A = new ObjectId(); // deleted
    const B = new ObjectId(); // another Tirth: must stay as it is
    const ownerId = new ObjectId();
    const staffId = new ObjectId();
    await Tirth.collection.insertMany([
      { _id: A, name: "A", status: "active", submittedBy: ownerId, photos: [] },
      { _id: B, name: "B", status: "active", submittedBy: ownerId, photos: [] },
    ]);

    // a row in every linked collection, for both Tirths
    const linked = cleanup.linkedCollections();
    // fields with a unique index get a value of their own
    const uniq = (Model) => {
      const out = {};
      Model.schema.eachPath((p, type) => {
        if (type.options?.unique && p !== "tirthId") out[p] = `u${new ObjectId()}`;
      });
      Model.schema.indexes().forEach(([fields, opts]) => {
        if (opts?.unique) Object.keys(fields).forEach((p) => {
          if (p !== "tirthId") out[p] = `u${new ObjectId()}`;
        });
      });
      return out;
    };
    for (const [, Model] of linked) {
      await Model.collection.insertMany([
        { tirthId: A, note: "a", date: new Date(Date.now() + 864e5), ...uniq(Model) },
        { tirthId: B, note: "b", ...uniq(Model) },
      ]);
    }
    // posts of the Tirth on the main feed, with a report and notifications
    const postA = new ObjectId();
    const postB = new ObjectId();
    await Post.collection.insertMany([
      { _id: postA, tirthId: A, user: ownerId, media: [] },
      { _id: postB, tirthId: B, user: ownerId, media: [] },
    ]);
    await Report.collection.insertMany([{ postId: postA }, { postId: postB }]);
    await Notification.collection.insertMany([
      { tirthId: A, message: "a" },
      { postId: postA, message: "a post" },
      { tirthId: B, message: "b" },
    ]);
    await Donation.collection.insertOne({ tirthId: A, tirthName: "A", amount: 101 });
    await User.collection.insertMany([
      {
        _id: ownerId,
        firstName: "Owner",
        accountType: "tirth",
        posts: [postA, postB],
        postCount: 2,
        tirthRoles: [{ tirthId: A, role: "manager" }, { tirthId: B, role: "manager" }],
      },
      { _id: staffId, firstName: "Staff", tirthRoles: [{ tirthId: A, role: "staff" }] },
    ]);
    const ownerBefore = await User.findById(ownerId).lean();

    // announcements of a Tirth that is gone are not shown (feed and page)
    const Ann = require("../model/TirthModels/tirthAnnouncementModel");
    const orphan = new ObjectId();
    await Ann.collection.insertOne({
      tirthId: orphan, title: "old", message: "m", status: "active",
      expiresAt: new Date(Date.now() + 864e5), createdAt: new Date(),
    });
    const feedIds = async () =>
      (await call(ann.getAnnouncementFeed, { query: { limit: 20 } })).body.data.announcements.map(
        (a) => String(a.tirthId),
      );
    assert.ok(!(await feedIds()).includes(String(orphan)));

    // someone who does not manage it cannot delete it
    const stranger = { _id: new ObjectId() };
    const no = await call(c.deleteTirth, { params: { tirthId: String(A) }, user: stranger });
    assert.equal(no.code, 403);
    assert.ok(await Tirth.exists({ _id: A }));

    // 1. a failure half way: the Tirth stays, the answer says so
    const Rooms = linked.find(([l]) => l === "rooms")[1];
    const realDeleteMany = Rooms.deleteMany;
    Rooms.deleteMany = async () => {
      throw new Error("network");
    };
    const failed = await call(c.deleteTirth, { params: { tirthId: String(A) }, user: { _id: ownerId } });
    Rooms.deleteMany = realDeleteMany;
    assert.equal(failed.code, 500);
    assert.match(failed.body.message, /could not be deleted completely/);
    assert.ok(await Tirth.exists({ _id: A }), "Tirth kept after a failure");
    assert.equal((await User.findById(staffId).lean()).tirthRoles.length, 1, "roles kept");

    // 2. tried again: done
    const ok = await call(c.deleteTirth, { params: { tirthId: String(A) }, user: { _id: ownerId } });
    assert.equal(ok.code, 200);
    assert.equal(await Tirth.exists({ _id: A }), null);
    for (const [label, Model] of linked) {
      assert.equal(await Model.countDocuments({ tirthId: A }), 0, `${label} of A removed`);
      assert.equal(await Model.countDocuments({ tirthId: B }), 1, `${label} of B kept`);
    }
    assert.equal(await Post.countDocuments({ _id: postA }), 0);
    assert.equal(await Post.countDocuments({ _id: postB }), 1);
    assert.equal(await Report.countDocuments({ postId: postA }), 0);
    assert.equal(await Report.countDocuments({ postId: postB }), 1);
    assert.equal(await Notification.countDocuments({ $or: [{ tirthId: A }, { postId: postA }] }), 0);
    assert.equal(await Notification.countDocuments({ tirthId: B }), 1);
    // donations stay (payments)
    assert.equal(await Donation.countDocuments({ tirthId: A }), 1);

    // the account stays; only the deleted Tirth's role and post go
    const owner = await User.findById(ownerId).lean();
    assert.equal(owner.firstName, ownerBefore.firstName);
    assert.equal(owner.accountType, "tirth");
    assert.deepEqual(owner.tirthRoles.map((r) => String(r.tirthId)), [String(B)]);
    assert.deepEqual(owner.posts.map(String), [String(postB)]);
    assert.equal(owner.postCount, 1);
    assert.equal((await User.findById(staffId).lean()).tirthRoles.length, 0);
    // the app gets the person's roles after the delete
    assert.deepEqual(ok.body.data.tirthRoles.map((r) => r.tirthId), [String(B)]);
    assert.ok(await Tirth.exists({ _id: B }));

    // 3. a repeated tap / lost answer: no error for the owner, nothing changes
    const again = await call(c.deleteTirth, { params: { tirthId: String(A) }, user: { _id: ownerId } });
    assert.equal(again.code, 404);
    assert.equal((await User.findById(ownerId).lean()).postCount, 1);
    // a role that still points to the deleted Tirth is taken off
    await User.updateOne({ _id: staffId }, { $push: { tirthRoles: { tirthId: A, role: "staff" } } });
    const late = await call(c.deleteTirth, { params: { tirthId: String(A) }, user: { _id: staffId } });
    assert.equal(late.code, 200);
    assert.equal(late.body.data.alreadyDeleted, true);
    assert.equal((await User.findById(staffId).lean()).tirthRoles.length, 0);

    // 4. the cleanup script for Tirths deleted before this change: it finds
    // data of a Tirth that is gone or soft-deleted (inactive), not of B
    const { findDeletedTirthIds } = require("../scripts/cleanupDeletedTirths");
    const gone = new ObjectId();
    const soft = new ObjectId();
    await Tirth.collection.insertOne({ _id: soft, name: "D", status: "inactive" });
    await Post.collection.insertOne({ tirthId: gone, user: ownerId, media: [] });
    await User.updateOne({ _id: staffId }, { $push: { tirthRoles: { tirthId: soft, role: "staff" } } });
    const found = (await findDeletedTirthIds()).sort();
    assert.deepEqual(found, [String(gone), String(soft), String(orphan)].sort());
    // counting changes nothing
    const counts = await cleanup.countTirthData(gone);
    assert.equal(counts.posts, 1);
    assert.equal(await Post.countDocuments({ tirthId: gone }), 1);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
