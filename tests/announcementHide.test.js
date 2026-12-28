// Announcements: "Hide" takes a notice off the home feed and the Tirth page but
// keeps it in Manage so it can be shown again. Also: which admin list a report
// from a personal account lands in. Real handlers, throw-away local database
// (skipped when no MongoDB is running); the database is dropped at the end.
const test = require("node:test");
const assert = require("node:assert/strict");

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_annhide_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res)).catch(reject);
  });
const dataOf = (r) => r.body.data || r.body.message || r.body;

test("hide, show again, delete; and account reports", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const Ann = require("../model/TirthModels/tirthAnnouncementModel");
    const c = require("../controller/TirthControllers/tirthAnnouncementController");
    const tirthId = new mongoose.Types.ObjectId();
    // the feed and the Tirth page now show only announcements whose Tirth
    // still exists (item 4), so the fixture has its Tirth
    await require("../model/TirthModels/tirthModel").collection.insertOne({
      _id: tirthId,
      status: "active",
    });
    const manager = { _id: new mongoose.Types.ObjectId(), role: "user", tirthRoles: [{ tirthId }] };
    const visitor = { _id: new mongoose.Types.ObjectId(), role: "user", tirthRoles: [] };
    const a = await Ann.create({
      tirthId, title: "T", message: "M", expiresAt: new Date(Date.now() + 864e5),
    });
    const params = { announcementId: String(a._id) };
    const feed = async () => dataOf(await call(c.getAnnouncementFeed, { query: {} })).announcements.length;
    const page = async () =>
      dataOf(await call(c.getTirthAnnouncements, { params: { tirthId: String(tirthId) } })).announcements.length;
    const manage = async () =>
      dataOf(await call(c.getManageAnnouncements, { params: { tirthId: String(tirthId) }, query: { filter: "live" } })).announcements;

    assert.equal(await feed(), 1);
    const no = await call(c.updateAnnouncement, { params, user: visitor, body: { isHidden: true } });
    assert.equal(no.code, 403);
    assert.equal(await feed(), 1);

    const hid = await call(c.updateAnnouncement, { params, user: manager, body: { isHidden: true } });
    assert.equal(dataOf(hid).announcement.isHidden, true);
    assert.equal(await feed(), 0);
    assert.equal(await page(), 0);
    assert.equal((await manage())[0].isHidden, true);

    // a normal edit does not bring it back by itself
    await call(c.updateAnnouncement, { params, user: manager, body: { title: "T2" } });
    assert.equal(await feed(), 0);
    await call(c.updateAnnouncement, { params, user: manager, body: { isHidden: false } });
    assert.equal(await feed(), 1);

    assert.equal((await call(c.deleteAnnouncement, { params, user: visitor })).code, 403);
    assert.equal((await call(c.deleteAnnouncement, { params, user: manager })).code, 200);
    assert.equal(await feed(), 0);
    assert.equal((await manage()).length, 0);

    // the exact body the app sends for "Something about this account"
    const Report = require("../model/SocialMediaModels/Report");
    const rc = require("../controller/SocialMediaControllers/reportController");
    const target = new mongoose.Types.ObjectId();
    const r = await call(rc.createReport, {
      user: visitor,
      body: { postId: null, reportedUser: String(target), reportType: "Something about this account", reason: "x" },
    });
    assert.equal(r.code, 201);
    assert.equal(await Report.countDocuments({ reportType: "Something about this account", reportedUser: target }), 1);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
