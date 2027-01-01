// 2.2.7 API check: search types and Sangh follow input checks (no database).
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeType, SEARCH_TYPES, escapeRegex } = require("../utils/searchQuery");

test("Explore Tirth chip maps to the tirths search type", () => {
  assert.ok(SEARCH_TYPES.includes("tirths"));
  assert.equal(normalizeType("tirth"), "tirths");
  assert.equal(normalizeType("tirths"), "tirths");
  assert.equal(normalizeType("people"), "users");
});

test("special characters typed in search are literal, not regex", () => {
  for (const raw of ["(", "[", "c++", "*", "a|b", "\\"]) {
    const rx = new RegExp(escapeRegex(raw), "i"); // must not throw
    assert.ok(rx.test(`x${raw}y`));
  }
});

test("Sangh follow handlers reject a bad id before touching the database", async () => {
  const { followSangh, unfollowSangh, getFollowingSanghs } = require("../controller/SanghControllers/sanghFollowController");
  const call = (fn, params) =>
    new Promise((resolve) => {
      const res = { status(c) { this.c = c; return this; }, json(b) { resolve({ c: this.c, b }); } };
      fn({ params, user: { _id: "6b25469c77e0d350ca31e69b" } }, res, (e) => resolve({ err: e }));
    });
  assert.equal((await call(followSangh, { sanghId: "bad" })).c, 400);
  assert.equal((await call(unfollowSangh, { sanghId: "bad" })).c, 400);
  assert.equal((await call(getFollowingSanghs, { userId: "x" })).c, 400);
});
