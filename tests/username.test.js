const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeUsername,
  validateUsername,
  baseFromName,
  baseForUser,
  generateUniqueUsername,
  planUsernames,
} = require("../utils/username");

test("normalizeUsername trims, lower-cases, drops @", () => {
  assert.equal(normalizeUsername("  @RajJain "), "rajjain");
  assert.equal(normalizeUsername(null), "");
});

test("validateUsername accepts good names", () => {
  for (const n of ["raj", "rajjain", "raj-jain", "raj2", "a1-b2-c3", "x".repeat(30)]) {
    assert.equal(validateUsername(n).valid, true, n);
  }
  assert.equal(validateUsername("RajJain").username, "rajjain");
});

test("validateUsername: spaces become _ (fix round)", () => {
  assert.equal(validateUsername("raj jain").valid, true);
  assert.equal(validateUsername("Raj Jain").username, "raj_jain");
  assert.equal(validateUsername("raj_jain").valid, true);
});

test("validateUsername rejects bad names with a reason", () => {
  const bad = ["", "ab", "x".repeat(31), "1raj", "-raj", "raj--jain", "raj-", "raj_", "raj__jain", "raj.jain", "admin", "Jaintva", "support"];
  for (const n of bad) {
    const r = validateUsername(n);
    assert.equal(r.valid, false, n);
    assert.ok(r.reason && r.reason.length > 0, n);
  }
});

test("baseFromName makes lower-case letters/digits starting with a letter", () => {
  assert.equal(baseFromName("Raj Jain"), "raj_jain");
  assert.equal(baseFromName("Raj", "Jain"), "raj_jain");
  assert.equal(baseFromName("José Shah"), "jose_shah");
  assert.equal(baseFromName("123 Raj"), "raj");
  assert.equal(baseFromName("राज जैन"), "user");
  assert.equal(baseFromName(""), "user");
  assert.equal(baseFromName("Al"), "aljain");
  assert.ok(baseFromName("a".repeat(80)).length <= 24);
  assert.match(baseFromName("Raj Jain (Shah)"), /^[a-z][a-z0-9_]+$/);
});

test("baseForUser prefers business / sadhu / tirth names for those accounts", () => {
  assert.equal(baseForUser({ accountType: "business", businessName: "Jain Sweets", firstName: "Raj" }), "jain_sweets");
  assert.equal(baseForUser({ accountType: "user", firstName: "Raj", lastName: "Jain", fullName: "Raj Jain" }), "raj_jain");
  assert.equal(baseForUser({ fullName: "Amit Jain (Shah)" }), "amit_jain_shah");
});

test("generateUniqueUsername gives rajjain, rajjain2, rajjain3 ...", async () => {
  const used = new Set();
  const exists = (n) => used.has(n);
  for (const expected of ["rajjain", "rajjain2", "rajjain3"]) {
    const n = await generateUniqueUsername("rajjain", exists);
    assert.equal(n, expected);
    used.add(n);
  }
});

test("generateUniqueUsername skips reserved and stays within 30 chars", async () => {
  const n = await generateUniqueUsername("admin", () => false);
  assert.equal(n, "admin2");
  const long = "a".repeat(30);
  const used = new Set([long]);
  const n2 = await generateUniqueUsername(long, (x) => used.has(x));
  assert.equal(n2.length, 30);
  assert.equal(n2, "a".repeat(29) + "2");
});

test("generateUniqueUsername falls back to random numbers when crowded", async () => {
  const n = await generateUniqueUsername("raj", (x) => /^raj\d{0,2}$/.test(x), {
    maxSequential: 5,
    random: () => 0.5,
  });
  assert.match(n, /^raj\d{3,}$/);
});

test("planUsernames (backfill) handles duplicates and existing names", () => {
  const users = [
    { _id: 1, firstName: "Raj", lastName: "Jain" },
    { _id: 2, firstName: "Raj", lastName: "Jain" },
    { _id: 3, fullName: "Raj Jain" },
    { _id: 4, firstName: "राज" },
    { _id: 5, firstName: "राज" },
    { _id: 6, accountType: "business", businessName: "Admin" },
  ];
  const plan = planUsernames(users, ["raj_jain", "RAJ_JAIN2"]);
  assert.deepEqual(
    plan.map((p) => p.username),
    ["raj_jain3", "raj_jain4", "raj_jain5", "user", "user2", "admin2"],
  );
  const names = plan.map((p) => p.username);
  assert.equal(new Set(names).size, names.length);
  names.forEach((n) => assert.equal(validateUsername(n).valid, true, n));
});
