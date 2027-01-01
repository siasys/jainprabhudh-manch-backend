// 2.2.7 build 80: own-account checks (utils/ownership.js), no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isSelf, requireSelf, requireSelfAmong, meId } = require("../utils/ownership");

const ME = "64b000000000000000000001";
const OTHER = "64b000000000000000000002";
const MY_SANGH = "64b0000000000000000000aa";
const PANCH = "64b0000000000000000000bb";

const fakeRes = () => {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const run = (mw, req) => {
  const res = fakeRes();
  let nextCalled = false;
  mw(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
};
const userReq = (extra = {}) => ({ user: { _id: ME, sanghRoles: [{ sanghId: MY_SANGH }], panchRoles: [{ panchId: PANCH }] }, ...extra });

test("own user id passes, someone else's id is refused with 403", () => {
  const mw = requireSelf((req) => req.params.userId, "messages");
  assert.equal(run(mw, userReq({ params: { userId: ME } })).nextCalled, true);
  const other = run(mw, userReq({ params: { userId: OTHER } }));
  assert.equal(other.nextCalled, false);
  assert.equal(other.res.code, 403);
});

test("a Sangh or Panch the user holds a role in counts as their own", () => {
  assert.equal(isSelf(userReq(), MY_SANGH), true);
  assert.equal(isSelf(userReq(), PANCH), true);
  // Sangh token (no req.user sanghRoles): the token's sanghId counts
  assert.equal(isSelf({ jwtPayload: { originalUserId: ME, sanghId: MY_SANGH } }, MY_SANGH), true);
  assert.equal(isSelf(userReq(), OTHER), false);
});

test("not signed in is 401, a malformed id is 400 (never a 500)", () => {
  const mw = requireSelf((req) => req.params.userId);
  assert.equal(run(mw, { params: { userId: ME } }).res.code, 401);
  assert.equal(run(mw, userReq({ params: { userId: "not-an-id" } })).res.code, 400);
});

test("missing id is refused, not treated as 'mine'", () => {
  const mw = requireSelf((req) => req.body.userId);
  const r = run(mw, userReq({ body: {} }));
  assert.equal(r.nextCalled, false);
  assert.equal(r.res.code, 403);
});

test("a chat query must include the caller as sender or receiver", () => {
  const mw = requireSelfAmong((req) => [req.query.sender, req.query.receiver]);
  assert.equal(run(mw, userReq({ query: { sender: OTHER, receiver: ME } })).nextCalled, true);
  assert.equal(run(mw, userReq({ query: { sender: OTHER, receiver: "64b000000000000000000003" } })).res.code, 403);
  assert.equal(run(mw, userReq({ query: {} })).res.code, 403);
});

test("meId is the person, never the Sangh", () => {
  assert.equal(meId(userReq()), ME);
  assert.equal(meId({ jwtPayload: { originalUserId: ME, sanghId: MY_SANGH } }), ME);
});
