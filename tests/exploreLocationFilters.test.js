// 31 Dec: Explore place filters. GET /api/search?type=users|jobs|tirths&city=
// keeps only rows at that place (Jobs, Sadhu, Tirth, Business filters under a
// picked location) and echoes `city`, so the app knows the filter ran.
// Throw-away database on the local MongoDB (skipped when none is running;
// dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const socketPath = require.resolve(path.join(__dirname, "../websocket/socket"));
require.cache[socketPath] = {
  id: socketPath, filename: socketPath, loaded: true,
  exports: { getIo: () => ({ to: () => ({ emit: () => {} }) }) },
};

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_explorecity_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("explore place filters", async (t) => {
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
    const Rojgar = require("../model/Rojgar Modal/RojgarModel");
    const Tirth = require("../model/TirthModels/tirthModel");
    const { search } = require("../controller/SocialMediaControllers/searchController");
    const id = () => new mongoose.Types.ObjectId();
    const me = id();
    const at = (city, district = "") => ({ city, district, state: "Maharashtra" });
    const u = {
      sadhuPune: id(), sadhuDistrict: id(), sadhuMumbai: id(),
      bizPune: id(), bizMumbai: id(), tirthPune: id(), personPune: id(),
    };
    await User.collection.insertMany([
      { _id: me, fullName: "Me", accountType: "user" },
      { _id: u.sadhuPune, fullName: "S1", sadhuName: "Muni Pune", accountType: "sadhu", location: at("Pune") },
      { _id: u.sadhuDistrict, fullName: "S2", accountType: "sadhu", location: at("Hadapsar", "pune") },
      { _id: u.sadhuMumbai, fullName: "S3", accountType: "sadhu", location: at("Mumbai") },
      { _id: u.bizPune, fullName: "B1", businessName: "Pune Sweets", accountType: "business", location: at("PUNE") },
      { _id: u.bizMumbai, fullName: "B2", businessName: "Mumbai Sweets", accountType: "business", location: at("Mumbai") },
      { _id: u.tirthPune, fullName: "T1", tirthName: "Tirth acc", accountType: "tirth", location: at("Pune") },
      { _id: u.personPune, fullName: "P1", accountType: "user", location: at("Pune") },
    ]);
    const owner = me;
    await Rojgar.collection.insertMany([
      { _id: id(), user: owner, jobName: "Cashier", location: "Pune, Maharashtra", createdAt: new Date() },
      { _id: id(), user: owner, jobName: "Driver", location: "pune", createdAt: new Date() },
      { _id: id(), user: owner, jobName: "Clerk", location: "Punekar Nagar, Nashik", createdAt: new Date() },
      { _id: id(), user: owner, jobName: "Teacher", location: "Mumbai", createdAt: new Date() },
    ]);
    await Tirth.collection.insertMany([
      { _id: id(), basic: { name: "Pune Derasar" }, address: { city: "Pune", district: "Pune" }, status: "active" },
      { _id: id(), basic: { name: "Village Derasar" }, address: { city: "Velhe", district: "Pune" }, status: "active" },
      { _id: id(), basic: { name: "Closed" }, address: { city: "Pune" }, status: "inactive" },
      { _id: id(), basic: { name: "Mumbai Derasar" }, address: { city: "Mumbai" }, status: "active" },
    ]);

    const as = { _id: me, id: String(me), role: "user" };
    const run = async (query) => {
      const r = await call(search, { user: as, query: { q: "", limit: "30", ...query } });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      return r.body;
    };
    const ids = (list) => list.map((x) => String(x._id)).sort();

    // Sadhu at Pune: city or district Pune, no other city, no other type
    let b = await run({ type: "users", accountType: "sadhu", city: "pune" });
    assert.equal(b.city, "pune");
    assert.deepEqual(ids(b.users), [String(u.sadhuPune), String(u.sadhuDistrict)].sort());

    // Business at Pune (case-insensitive)
    b = await run({ type: "users", accountType: "business", city: "Pune" });
    assert.deepEqual(ids(b.users), [String(u.bizPune)]);

    // Tirth accounts at Pune
    b = await run({ type: "users", accountType: "tirth", city: "Pune" });
    assert.deepEqual(ids(b.users), [String(u.tirthPune)]);

    // Jobs: whole word in the free-text place ("Punekar" is not Pune)
    b = await run({ type: "jobs", city: "Pune" });
    assert.equal(b.city, "Pune");
    assert.deepEqual(b.jobs.map((j) => j.jobName).sort(), ["Cashier", "Driver"]);

    // Jobs: the search word still applies on top of the place
    b = await run({ type: "jobs", city: "Pune", q: "cash" });
    assert.deepEqual(b.jobs.map((j) => j.jobName), ["Cashier"]);

    // Stored Tirths: city or district, never inactive ones
    b = await run({ type: "tirths", city: "Pune" });
    assert.deepEqual(b.tirths.map((x) => x.name).sort(), ["Pune Derasar", "Village Derasar"]);

    // A place with a regex character is matched literally (no crash)
    b = await run({ type: "jobs", city: "Pune (East)" });
    assert.deepEqual(b.jobs, []);

    // Without city nothing changes: all sadhus, and no `city` in the answer
    b = await run({ type: "users", accountType: "sadhu" });
    assert.equal(b.city, undefined);
    assert.equal(b.users.length, 3);
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
