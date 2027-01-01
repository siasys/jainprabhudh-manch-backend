// 2.2.5 name-change fix: the three name fields always agree (no database).
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  syncPersonNameFields,
  splitFullName,
  planNameRepair,
  isPersonAccount,
} = require("../utils/nameSync");

test("store app sends only fullName: first and last name follow it", () => {
  const u = { fullName: "  Diya   Renamed  ", bio: "" };
  assert.equal(syncPersonNameFields(u, { firstName: "Diya", lastName: "Shah" }), true);
  assert.deepEqual(u, { fullName: "Diya Renamed", firstName: "Diya", lastName: "Renamed", bio: "" });
});

test("three-word name keeps the rest in lastName", () => {
  assert.deepEqual(splitFullName("Rohan Kumar Kothari"), { firstName: "Rohan", lastName: "Kumar Kothari" });
  const u = { fullName: "Rohan" };
  syncPersonNameFields(u, {});
  assert.deepEqual(u, { fullName: "Rohan", firstName: "Rohan", lastName: "" });
});

test("Hindi name splits on spaces too", () => {
  const u = { fullName: "राज कुमार जैन" };
  syncPersonNameFields(u, {});
  assert.equal(u.firstName, "राज");
  assert.equal(u.lastName, "कुमार जैन");
});

test("new app sends all three: kept as sent", () => {
  const u = { fullName: "Diya Renamed", firstName: "Diya", lastName: "Renamed" };
  syncPersonNameFields(u, {});
  assert.deepEqual(u, { fullName: "Diya Renamed", firstName: "Diya", lastName: "Renamed" });
});

test("only lastName sent: fullName rebuilt with the saved first name", () => {
  const u = { lastName: "Mehta" };
  syncPersonNameFields(u, { firstName: "Kabir", lastName: "Shah" });
  assert.deepEqual(u, { lastName: "Mehta", fullName: "Kabir Mehta" });
});

test("blank name never wipes the saved name", () => {
  const u = { fullName: "   ", bio: "x" };
  assert.equal(syncPersonNameFields(u, { firstName: "Diya", lastName: "Shah" }), false);
  assert.deepEqual(u, { bio: "x" });
});

test("no name fields sent: nothing changes", () => {
  const u = { bio: "hello" };
  assert.equal(syncPersonNameFields(u, {}), false);
  assert.deepEqual(u, { bio: "hello" });
});

test("business / sadhu / tirth / sangh accounts are not person accounts", () => {
  for (const t of ["business", "sadhu", "tirth", "sangh"]) assert.equal(isPersonAccount(t), false);
  for (const t of ["user", undefined, null, ""]) assert.equal(isPersonAccount(t), true);
});

test("repair plan: renamed account gets new first/last, matching one is left alone", () => {
  assert.deepEqual(
    planNameRepair({ fullName: "Diya Renamed", firstName: "Diya", lastName: "Shah" }),
    { firstName: "Diya", lastName: "Renamed" },
  );
  assert.equal(planNameRepair({ fullName: "Rohan Kumar Kothari", firstName: "Rohan Kumar", lastName: "Kothari" }), null);
  assert.equal(planNameRepair({ fullName: "Aarav Jain", firstName: "Aarav", lastName: "Jain" }), null);
  assert.deepEqual(planNameRepair({ fullName: "", firstName: "Aarav", lastName: "Jain" }), { fullName: "Aarav Jain" });
  assert.equal(planNameRepair({ accountType: "business", fullName: "X", firstName: "Y" }), null);
  assert.equal(planNameRepair({}), null);
});
