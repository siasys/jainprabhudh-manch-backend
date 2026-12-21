// 2.2.7: GET /hierarchical-sangh/all?slim=1&include=panches&hasPanches=1
// (Panch Chaupal). Runs the real controller with the database and the
// heavy libraries (canvas, sharp, S3) replaced by stubs.
const test = require("node:test");
const assert = require("node:assert");
const Module = require("module");
const path = require("path");

const calls = [];
const fakeSangh = {
  aggregate: async (pipeline) => {
    calls.push(pipeline);
    const match = pipeline[0].$match;
    const rows = [
      { _id: "a", name: "A", level: "city", panches: [{ name: "P1" }], officeBearers: [] },
      { _id: "b", name: "B", level: "city", panches: [], officeBearers: [] },
    ];
    return rows
      .filter((r) => !match["panches.0"] || r.panches.length > 0)
      .map((r) => {
        const out = { ...r };
        const proj = pipeline[2].$project;
        Object.keys(proj).forEach((k) => delete out[k]);
        return out;
      });
  },
  find: () => ({ lean: async () => [] }),
};

const realLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req.endsWith("hierarchicalSanghModel")) return fakeSangh;
  if (req.endsWith("utils/memoCache") || req.includes("hierarchicalSanghController"))
    return realLoad.apply(this, arguments);
  if (req === "express-async-handler") return (fn) => fn;
  if (req.endsWith("utils/apiResponse"))
    return {
      successResponse: (res, data, msg) => res.json({ success: true, data, msg }),
      errorResponse: (res, msg, code) => res.status(code).json({ success: false, message: msg }),
    };
  if (req === "path" || req === "fs") return realLoad.apply(this, arguments);
  if (req.endsWith("s3Utils")) return { convertS3UrlToCDN: (u) => u, extractS3KeyFromUrl: () => "" };
  return new Proxy(function () {}, { get: () => () => ({}) });
};
const ctrl = require(path.join(__dirname, "../controller/SanghControllers/hierarchicalSanghController.js"));
Module._load = realLoad;
const memoCache = require("../utils/memoCache");

const run = async (query) => {
  let status = 200, body;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  await ctrl.getAllSanghs({ query }, res);
  return { status, body };
};

test("slim list still drops panches by default", async () => {
  memoCache.clearPrefix("sanghs:");
  const { body } = await run({ slim: "1" });
  assert.strictEqual(body.data.length, 2);
  assert.ok(body.data.every((s) => s.panches === undefined));
  assert.ok(body.data.every((s) => s.members === undefined));
});

test("include=panches keeps only panches; hasPanches=1 keeps Sanghs with a Panch", async () => {
  memoCache.clearPrefix("sanghs:");
  const { body } = await run({ slim: "1", include: "panches", hasPanches: "1" });
  assert.strictEqual(body.data.length, 1);
  assert.strictEqual(body.data[0].name, "A");
  assert.deepStrictEqual(body.data[0].panches, [{ name: "P1" }]);
  const proj = calls[calls.length - 1][2].$project;
  assert.strictEqual(proj.panches, undefined);
  assert.strictEqual(proj.members, 0);
  assert.strictEqual(proj.receivedPayments, 0);
});

test("include cannot bring back other heavy arrays", async () => {
  memoCache.clearPrefix("sanghs:");
  await run({ slim: "1", include: "members,receivedPayments" });
  const proj = calls[calls.length - 1][2].$project;
  assert.strictEqual(proj.members, 0);
  assert.strictEqual(proj.receivedPayments, 0);
  assert.strictEqual(proj.panches, 0);
});

test("the two lists are cached separately", async () => {
  memoCache.clearPrefix("sanghs:");
  const a = await run({ slim: "1" });
  const b = await run({ slim: "1", include: "panches", hasPanches: "1" });
  assert.strictEqual(a.body.data.length, 2);
  assert.strictEqual(b.body.data.length, 1);
});

test("no Sangh with a Panch gives 404 (app shows an empty list)", async () => {
  memoCache.clearPrefix("sanghs:");
  const saved = fakeSangh.aggregate;
  fakeSangh.aggregate = async () => [];
  const { status } = await run({ slim: "1", include: "panches", hasPanches: "1" });
  fakeSangh.aggregate = saved;
  assert.strictEqual(status, 404);
});
