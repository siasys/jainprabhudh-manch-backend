// Saving a Tirth: the server refuses missing team / nearby / address /
// location / photo, and checks only the parts that are sent on update.
// Real handlers, throw-away local database (skipped when none is running).
const test = require("node:test");
const assert = require("node:assert/strict");

// no cloud in tests: count deletes instead of sending them
process.env.AWS_REGION ||= "test";
process.env.AWS_ACCESS_KEY_ID ||= "test";
process.env.AWS_SECRET_ACCESS_KEY ||= "test";
process.env.AWS_BUCKET_NAME ||= "test";
const { s3Client } = require("../config/s3Config");
let deletedFiles = 0;
s3Client.send = async () => { deletedFiles += 1; return {}; };

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_tirthreq_test_${process.pid}`;
const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res)).catch(reject);
  });
const j = JSON.stringify;
const address = { country: "India", state: "Gujarat", district: "Bhavnagar", city: "Palitana", pincode: "364270", fullAddress: "Taleti", mapLink: "21.4, 71.7" };
const nearbyInfo = { railway: "R", railwayDist: "3", airport: "A", airportDist: "51", busStand: "B", busDist: "1" };
const team = {
  presName: "A", presPhone: "9876543210", secName: "B", secPhone: "9876543210",
  managerName: "C", managerPhone: "9876543210", bookingContact: "9876543210",
  emergencyContact: "9876543210", officeTiming: "09:00", officeEmail: "o@t.org",
};
const body = (over = {}) => ({
  basic: j({ name: "T" }), contact: j({ primary: "9876543210" }),
  address: j(address), nearbyInfo: j(nearbyInfo), team: j(team), ...over,
});
const files = { tirthPhoto: [{ location: "https://x/y.jpg", key: "y.jpg" }] };

test("server: compulsory Tirth details", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const Tirth = require("../model/TirthModels/tirthModel");
    const c = require("../controller/TirthControllers/tirthController");
    const user = { _id: new mongoose.Types.ObjectId() };
    const submit = (b, f) => call(c.submitTirthApplication, { body: b, files: f, user });

    let r = await submit(body({ nearbyInfo: j({ ...nearbyInfo, busStand: "" }) }), files);
    assert.equal(r.code, 400);
    assert.match(r.body.message, /bus station/i);
    assert.equal(deletedFiles, 1); // the photo sent with a refused form is removed
    r = await submit(body({ team: undefined }), files);
    assert.equal(r.code, 400); // a part left out altogether is refused too
    r = await submit(body(), {});
    assert.match(r.body.message, /photo/i);
    assert.equal(await Tirth.countDocuments(), 0);

    r = await submit(body(), files);
    assert.equal(r.code, 200);

    // an older Tirth with an empty team
    const old = await Tirth.create({ basic: { name: "Old" }, photos: ["https://x/a.jpg"], submittedBy: user._id });
    const update = (b, f) => call(c.updateTirthDetails, { params: { tirthId: String(old._id) }, body: b, files: f, user });
    assert.equal((await update({ acc: j({ hallCount: "2" }) })).code, 200); // other parts still save
    assert.equal((await update({ team: j({ presName: "A" }) })).code, 400);

    deletedFiles = 0;
    r = await update({ photos: j([]) });
    assert.equal(r.code, 400);
    assert.equal(deletedFiles, 0); // refused: the old photo is still in storage
    assert.equal((await Tirth.findById(old._id)).photos.length, 1);

    r = await update(body({ photos: j([]) }), files); // replaced by a new one
    assert.equal(r.code, 200);
    assert.equal((await Tirth.findById(old._id)).photos.length, 1);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
