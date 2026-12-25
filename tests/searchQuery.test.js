const test = require("node:test");
const assert = require("node:assert/strict");
const {
  escapeRegex,
  buildContainsRegex,
  buildExactRegex,
  parsePaging,
  normalizeType,
  matchRank,
  sortByRank,
  pageResult,
} = require("../utils/searchQuery");

test("escapeRegex makes special characters literal", () => {
  const raw = "a.b*c+(d)[e]{f}?^$|\\/-";
  const rx = new RegExp(escapeRegex(raw));
  assert.ok(rx.test(`xx${raw}yy`));
  assert.ok(!new RegExp(escapeRegex("a.b")).test("axb"));
});

test("contains regex covers starts with, contains, ends with, any case", () => {
  const rx = buildContainsRegex("raj");
  for (const s of ["Raj Jain", "Suraj", "Dhiraj", "RAJESH", "maharaja"]) assert.ok(rx.test(s), s);
  assert.ok(!rx.test("Rohan"));
  assert.equal(buildContainsRegex("   "), null);
  assert.equal(buildContainsRegex(undefined), null);
});

test("evil input does not break or widen the regex", () => {
  const rx = buildContainsRegex(".*");
  assert.ok(!rx.test("anything"));
  assert.ok(rx.test("a.*b"));
  assert.doesNotThrow(() => buildContainsRegex("(((("));
});

test("exact regex matches whole value only", () => {
  const rx = buildExactRegex("Pune");
  assert.ok(rx.test("pune"));
  assert.ok(!rx.test("Pune City"));
});

test("parsePaging defaults and bounds", () => {
  assert.deepEqual(parsePaging({}), { page: 1, limit: 15, skip: 0 });
  assert.deepEqual(parsePaging({ page: "3", limit: "10" }), { page: 3, limit: 10, skip: 20 });
  assert.equal(parsePaging({ limit: "500" }).limit, 30);
  assert.equal(parsePaging({ limit: "-4", page: "0" }).limit, 15);
  assert.equal(parsePaging({ page: "abc" }).page, 1);
});

test("normalizeType", () => {
  assert.equal(normalizeType("sanghs"), "sangh");
  assert.equal(normalizeType("USERS"), "users");
  assert.equal(normalizeType("bogus"), "all");
  assert.equal(normalizeType(undefined), "all");
});

test("ranking puts starts-with first, then word start, then contains", () => {
  assert.equal(matchRank("Raj Jain", "raj"), 0);
  assert.equal(matchRank("Amit Rajput", "raj"), 1);
  assert.equal(matchRank("Suraj", "raj"), 2);
  assert.equal(matchRank("Rohan", "raj"), 3);
  const rows = [{ n: "Suraj" }, { n: "Amit Rajput" }, { n: "Raj" }, { n: "Dhiraj" }];
  assert.deepEqual(sortByRank(rows, (r) => [r.n], "raj").map((r) => r.n), ["Raj", "Amit Rajput", "Suraj", "Dhiraj"]);
});

test("pageResult uses the extra row for hasMore", () => {
  assert.deepEqual(pageResult([1, 2, 3], 2), { items: [1, 2], hasMore: true });
  assert.deepEqual(pageResult([1, 2], 2), { items: [1, 2], hasMore: false });
});
