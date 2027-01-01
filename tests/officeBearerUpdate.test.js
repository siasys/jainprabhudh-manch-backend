// 2.2.7: PUT /api/hierarchical-sangh/update/:id (office bearer "Update
// Details"). The mobile, pin code and address must be written to fields
// the office bearer schema has, or Mongoose drops them silently.
const test = require("node:test");
const assert = require("node:assert");
const Module = require("module");
const path = require("path");

let lastUpdate = null;
const fakeSangh = {
  findById: async (id) => (id === "s1" ? { _id: "s1" } : null),
  findByIdAndUpdate: (id, update, opts) => {
    lastUpdate = { id, update, opts };
    return { populate: async () => ({ _id: id }) };
  },
};

const realLoad = Module._load;
Module._load = function (req) {
  if (req.endsWith("hierarchicalSanghModel")) return fakeSangh;
  if (req.endsWith("utils/memoCache") || req.includes("hierarchicalSanghController"))
    return realLoad.apply(this, arguments);
  if (req === "express-async-handler") return (fn) => fn;
  if (req.endsWith("utils/apiResponse"))
    return {
      successResponse: (res, data, msg) => res.status(200).json({ success: true, data, msg }),
      errorResponse: (res, msg, code) => res.status(code).json({ success: false, message: msg }),
    };
  if (req === "path" || req === "fs") return realLoad.apply(this, arguments);
  if (req.endsWith("s3Utils")) return { convertS3UrlToCDN: (u) => u, extractS3KeyFromUrl: () => "" };
  return new Proxy(function () {}, { get: () => () => ({}) });
};
const ctrl = require(path.join(__dirname, "../controller/SanghControllers/hierarchicalSanghController.js"));
Module._load = realLoad;

const call = async (body, { id = "s1", files, role = "president" } = {}) => {
  lastUpdate = null;
  let status = 0, json;
  const res = { status(c) { status = c; return this; }, json(b) { json = b; return this; } };
  await ctrl.updateHierarchicalSangh(
    { params: { id }, body, files, user: { role: "user", sanghRoles: [{ sanghId: "s1", role }] } },
    res,
  );
  return { status, json };
};

test("mobile, address and pin code go to phoneNumber, address.street, address.pincode", async () => {
  const { status } = await call({
    role: "president", name: "Ramesh Jain", mobileNumber: " 9876543210 ",
    address: "12 MG Road", pinCode: "411001", description: "Seva",
  });
  assert.strictEqual(status, 200);
  const set = lastUpdate.update.$set;
  assert.strictEqual(set["officeBearers.$[elemTarget].phoneNumber"], "9876543210");
  assert.strictEqual(set["officeBearers.$[elemTarget].address.street"], "12 MG Road");
  assert.strictEqual(set["officeBearers.$[elemTarget].address.pincode"], "411001");
  assert.strictEqual(set["officeBearers.$[elemTarget].description"], "Seva");
  assert.strictEqual(set["officeBearers.$[elemTarget].name"], "Ramesh Jain");
  // old paths the schema does not have are no longer written
  assert.ok(!("officeBearers.$[elemTarget].mobileNumber" in set));
  assert.ok(!("officeBearers.$[elemTarget].pinCode" in set));
  assert.ok(!("officeBearers.$[elemTarget].address" in set));
  assert.deepStrictEqual(lastUpdate.opts.arrayFilters, [{ "elemTarget.role": "president" }]);
});

test("a new photo is saved as userImage too", async () => {
  await call({ role: "president" }, { files: { presidentPhoto: [{ location: "https://x/p.jpg" }] } });
  const set = lastUpdate.update.$set;
  assert.strictEqual(set["officeBearers.$[elemTarget].userImage"], "https://x/p.jpg");
});

test("an address object (old app) is not written over the address", async () => {
  await call({ role: "president", address: { city: "Pune" } });
  assert.ok(!Object.keys(lastUpdate.update.$set).some((k) => k.includes("address")));
});

test("errors: no role 400, no Sangh 404, other role 403", async () => {
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ role: "president" }, { id: "nope" })).status, 404);
  assert.strictEqual((await call({ role: "treasurer" })).status, 403);
});

test("the office bearer schema now has description", () => {
  const src = require("fs").readFileSync(
    path.join(__dirname, "../model/SanghModels/hierarchicalSanghModel.js"), "utf8");
  const block = src.slice(src.indexOf("const officeBearerSchema"), src.indexOf("appointmentDate", src.indexOf("const officeBearerSchema")));
  assert.match(block, /description: String/);
  assert.match(block, /phoneNumber: String/);
  assert.match(block, /pincode: String/);
});
