// 25 Dec 2026: Employment call refunds by request (no wallet) — real MongoDB (throwaway,
// in memory), Razorpay replaced by a stand-in (no network, no keys). Run with Node 22:
//   node --test tests/consultantRefunds.test.js
// Flow: call fails -> user asks -> admin accepts / rejects -> refund to the original payment mode.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = require(path.join(__dirname, "..", "localdev", "node_modules", "mongodb-memory-server")));
} catch {
  MongoMemoryServer = null;
}

// Notifications: record instead of saving (no push / Firebase in tests)
const sent = [];
const notifPath = require.resolve("../model/SocialMediaModels/notificationModel");
require.cache[notifPath] = {
  id: notifPath,
  filename: notifPath,
  loaded: true,
  exports: { create: async (d) => sent.push(d) },
};

process.env.RAZORPAY_KEY_ID = "rzp_test_dummy";
process.env.RAZORPAY_KEY_SECRET = "dummy";
process.env.CONSULTANT_REFUND_REQUESTS = "true";
process.env.CONSULTANT_REFUND_WAIT_HOURS = "0"; // most tests ask at once; the 24 h rule has its own test

const mongoose = require("mongoose");
const { ConsultantPayment, Consultant, ConsultantSession } = require("../model/Rojgar Modal/ConsultantModel");
const { ConsultantRefundRequest } = require("../model/Rojgar Modal/ConsultantRefundModel");
const payments = require("../utils/consultantPayments");
const refunds = require("../utils/consultantRefunds");

// Razorpay stand-in
const rp = { refunds: [], refundFails: 0, amountRefunded: {}, states: {} };
payments.razorpay.refund = async (paymentId, amount) => {
  if (rp.refundFails > 0) {
    rp.refundFails--;
    throw new Error("Gateway down");
  }
  const refund = { id: `rfnd_${rp.refunds.length + 1}`, status: "pending", amount };
  rp.refunds.push({ paymentId, amount });
  rp.amountRefunded[paymentId] = (rp.amountRefunded[paymentId] || 0) + amount;
  rp.states[refund.id] = refund;
  return refund;
};
payments.razorpay.fetchPayment = async (paymentId) => ({
  id: paymentId,
  amount_refunded: rp.amountRefunded[paymentId] || 0,
});
payments.razorpay.paymentRefunds = async () => ({ items: [{ id: "rfnd_old", status: "pending" }] });
payments.razorpay.fetchRefund = async (refundId) => rp.states[refundId] || { id: refundId, status: "pending" };

const id = () => new mongoose.Types.ObjectId();
let server;
let consultant;
const consultantUser = id();

const makePayment = (over = {}) =>
  ConsultantPayment.create({
    user: id(),
    consultant: consultant._id,
    consultantUser,
    kind: "call",
    minutes: 10,
    price: 100,
    platformFee: 25,
    amount: 100,
    consultantShare: 75,
    orderId: `order_${id()}`,
    paymentId: `pay_${id()}`,
    method: "upi",
    status: "used",
    refundByRequest: true,
    ...over,
  });
// a call that never connected, already marked (as after a decline)
const failedCall = async (over = {}) => {
  const p = await makePayment(over);
  await payments.markNotConnected(p._id, "Consultant declined");
  return ConsultantPayment.findById(p._id).lean();
};
const connectedCall = async (over = {}, usedSeconds = 120) => {
  const p = await makePayment({ startedAt: new Date(Date.now() - 3600000), ...over });
  const se = await ConsultantSession.create({
    consultant: consultant._id,
    consultantUser,
    user: p.user,
    minutes: 10,
    usedSeconds,
    payment: p._id,
  });
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { session: se._id } });
  return ConsultantPayment.findById(p._id).lean();
};
const ask = (p, reason = "consultant_cancelled", details = "Consultant declined my call.") =>
  refunds.createRequest({ user: p.user, paymentDocId: p._id, reason, details });
const admin = { _id: id(), name: "Test admin" };
const withEnv = async (key, value, fn) => {
  const old = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = String(value);
  try {
    return await fn();
  } finally {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  }
};

const skip = !MongoMemoryServer && "mongodb-memory-server not installed in localdev";

test.before(async () => {
  if (skip) return;
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all([ConsultantRefundRequest.init(), ConsultantPayment.init()]);
  consultant = await Consultant.create({
    user: consultantUser,
    name: "Riya Consultant",
    role: "Career coach",
    experience: 5,
    packagePrices: [{ packageId: "focus", price: 100 }],
  });
});
test.after(async () => {
  if (skip) return;
  await mongoose.disconnect();
  await server.stop();
});

test("failed call: marked once (even 5 times at once), user told once, no money moves, consultant not paid", { skip }, async () => {
  const p = await makePayment();
  const before = rp.refunds.length;
  const n = sent.length;
  await Promise.all([1, 2, 3, 4, 5].map(() => payments.returnPayment(p._id, "Consultant declined")));
  const after = await ConsultantPayment.findById(p._id).lean();
  assert.equal(after.status, "not_connected"); // never "used" = never counted as consultant earning
  assert.ok(after.failedAt);
  assert.equal(rp.refunds.length, before); // nothing is refunded until the admin accepts
  const told = sent.slice(n).filter((m) => /did not happen\. You can ask for a refund of ₹100/.test(m.message));
  assert.equal(told.length, 1);
  assert.match(told[0].message, /same UPI \/ card/);
});

test("connected call is never marked as failed", { skip }, async () => {
  const p = await makePayment({ startedAt: new Date() });
  assert.equal(await payments.returnPayment(p._id), null);
  assert.equal((await ConsultantPayment.findById(p._id).lean()).status, "used");
});

test("old app, or feature switched off: direct automatic refund as before", { skip }, async () => {
  const n = rp.refunds.length;
  const old = await makePayment({ refundByRequest: false });
  assert.equal((await payments.returnPayment(old._id, "Call cancelled")).status, "refunded");
  await withEnv("CONSULTANT_REFUND_REQUESTS", undefined, async () => {
    const neu = await makePayment();
    assert.equal((await payments.returnPayment(neu._id, "Call cancelled")).status, "refunded");
  });
  assert.equal(rp.refunds.length, n + 2);
  assert.equal(rp.refunds.at(-1).amount, 10000);
});

test("rollback: switched off, waiting failed calls are auto refunded; ones with a request are left to the admin", { skip }, async () => {
  const u = id();
  const lone = await failedCall({ user: u });
  const asked = await failedCall({ user: u });
  await ask(asked);
  await withEnv("CONSULTANT_REFUND_REQUESTS", undefined, () => payments.sweepStalePayments({ user: u }));
  assert.equal((await ConsultantPayment.findById(lone._id).lean()).status, "refunded");
  assert.equal((await ConsultantPayment.findById(asked._id).lean()).status, "not_connected");
  assert.equal((await ConsultantRefundRequest.findOne({ payment: asked._id }).lean()).status, "pending");
});

test("asking: reason and details checked, own payment only, one request per payment (5 taps = 1)", { skip }, async () => {
  const p = await failedCall();
  await assert.rejects(ask(p, "bad_reason"), { status: 400 });
  await assert.rejects(ask(p, "other", "short"), { status: 400 });
  await assert.rejects(refunds.createRequest({ user: id(), paymentDocId: p._id, reason: "other", details: "Not my payment at all." }), { status: 404 });
  const tries = await Promise.allSettled([1, 2, 3, 4, 5].map(() => ask(p)));
  assert.equal(tries.filter((t) => t.status === "fulfilled").length, 1);
  assert.ok(tries.filter((t) => t.status === "rejected").every((t) => t.reason.status === 409));
  const r = await ConsultantRefundRequest.findOne({ payment: p._id }).lean();
  assert.equal(r.kind, "refund");
  assert.equal(r.amount, 10000);
  assert.equal(r.method, "upi");
  assert.equal(r.status, "pending");
});

test("24 hour rule and 30 day limit for a failed call", { skip }, async () => {
  await withEnv("CONSULTANT_REFUND_WAIT_HOURS", 24, async () => {
    const p = await failedCall();
    await assert.rejects(ask(p), (e) => e.status === 409 && /24 hours after the call, from /.test(e.message));
    const list = await refunds.refundablePayments(p.user);
    assert.equal(list.length, 1); // shown (locked) so the user knows when it opens
    assert.ok(+refunds.refundFrom(list[0].failedAt) > Date.now() + 23 * 3600000);
    await ConsultantPayment.updateOne({ _id: p._id }, { $set: { failedAt: new Date(Date.now() - 25 * 3600000) } });
    assert.equal((await ask(p)).status, "pending");
    const old = await failedCall();
    await ConsultantPayment.updateOne({ _id: old._id }, { $set: { failedAt: new Date(Date.now() - 31 * 86400000) } });
    await assert.rejects(ask(old), (e) => e.status === 409 && /within 30 days/.test(e.message));
    assert.equal((await refunds.refundablePayments(old.user)).length, 0);
  });
});

test("admin accepts a failed call: full Razorpay refund once (2 admins at once), user told", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  const n = rp.refunds.length;
  const m = sent.length;
  const tries = await Promise.allSettled([1, 2].map(() => refunds.approveRequest({ requestId: r._id, admin })));
  assert.equal(tries.filter((t) => t.status === "fulfilled").length, 1);
  assert.equal(rp.refunds.length, n + 1);
  assert.deepEqual(rp.refunds.at(-1), { paymentId: p.paymentId, amount: 10000 });
  const saved = await ConsultantRefundRequest.findById(r._id).lean();
  assert.equal(saved.status, "refunded");
  assert.equal(saved.gatewayStatus, "pending");
  assert.ok(saved.razorpayRefundId);
  assert.equal((await ConsultantPayment.findById(p._id).lean()).status, "refunded");
  const told = sent.slice(m).filter((x) => String(x.receiverId) === String(p.user));
  assert.equal(told.length, 1);
  assert.match(told[0].message, /accepted\. It is being sent to your UPI/);
});

test("admin rejects: reason needed, nothing sent, user sees the reason, cannot ask again", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  const n = rp.refunds.length;
  await assert.rejects(refunds.rejectRequest({ requestId: r._id, admin, note: "no" }), { status: 400 });
  const out = await refunds.rejectRequest({ requestId: r._id, admin, note: "The consultant joined on time" });
  assert.equal(out.status, "rejected");
  assert.equal(rp.refunds.length, n);
  assert.equal((await ConsultantPayment.findById(p._id).lean()).status, "not_connected");
  assert.match(sent.at(-1).message, /not accepted: The consultant joined on time/);
  await assert.rejects(ask(p), { status: 409 });
  await assert.rejects(refunds.approveRequest({ requestId: r._id, admin }), { status: 409 });
});

test("Razorpay fails: refund_failed, admin tries again, refund sent once", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  rp.refundFails = 1;
  const first = await refunds.approveRequest({ requestId: r._id, admin });
  assert.equal(first.status, "refund_failed");
  assert.match(first.refundError, /Gateway down/);
  const n = rp.refunds.length;
  const again = await refunds.approveRequest({ requestId: r._id, admin });
  assert.equal(again.status, "refunded");
  assert.equal(rp.refunds.length, n + 1);
});

test("a try that reached Razorpay but looked failed: retry sends nothing more, reject is refused", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  rp.amountRefunded[p.paymentId] = 10000; // Razorpay did it, our answer was lost
  await ConsultantRefundRequest.updateOne({ _id: r._id }, { $set: { status: "refund_failed", refundError: "timed out" } });
  await assert.rejects(refunds.rejectRequest({ requestId: r._id, admin, note: "Trying to reject" }), (e) => e.status === 409 && /already refunded/.test(e.message));
  const n = rp.refunds.length;
  const out = await refunds.approveRequest({ requestId: r._id, admin });
  assert.equal(out.status, "refunded");
  assert.equal(rp.refunds.length, n);
});

test("review: only a connected call, once, within 7 days", { skip }, async () => {
  const p = await connectedCall({}, 60);
  await assert.rejects(ask(p, "consultant_cancelled"), { status: 400 }); // review reasons only
  const r = await ask(p, "call_dropped", "Call dropped after one minute.");
  assert.equal(r.kind, "review");
  await assert.rejects(ask(p, "call_dropped", "Call dropped after one minute."), { status: 409 });
  const old = await connectedCall({ startedAt: new Date(Date.now() - 8 * 86400000) });
  await assert.rejects(ask(old, "call_dropped", "Call dropped after one minute."), (e) => /within 7 days/.test(e.message));
  const notYet = await makePayment({ status: "paid" });
  await assert.rejects(ask(notYet, "call_dropped", "Call dropped after one minute."), { status: 409 });
  const list = await refunds.reviewablePayments(old.user);
  assert.equal(list.length, 0);
});

test("review accepted: part amount refunded once, consultant share cut once, both told", { skip }, async () => {
  const p = await connectedCall({}, 60);
  const r = await ask(p, "call_dropped", "Call dropped after one minute.");
  await assert.rejects(refunds.approveRequest({ requestId: r._id, admin, amount: 0 }), { status: 400 });
  await assert.rejects(refunds.approveRequest({ requestId: r._id, admin, amount: 101 }), { status: 400 });
  const n = rp.refunds.length;
  const m = sent.length;
  const out = await refunds.approveRequest({ requestId: r._id, admin, amount: 60 });
  assert.equal(out.status, "refunded");
  assert.equal(out.approvedAmount, 6000);
  assert.equal(rp.refunds.length, n + 1);
  assert.equal(rp.refunds.at(-1).amount, 6000);
  const pay = await ConsultantPayment.findById(p._id).lean();
  assert.equal(pay.status, "used");
  assert.equal(pay.reviewRefundAmount, 60);
  assert.equal(pay.consultantShareBefore, 75);
  assert.equal(pay.consultantShare, 30); // 75 x 40%
  const told = sent.slice(m);
  assert.equal(told.length, 2);
  assert.ok(told.some((x) => String(x.receiverId) === String(p.user) && /₹60 is being refunded to your UPI/.test(x.message)));
  assert.ok(told.some((x) => String(x.receiverId) === String(consultantUser) && /Your share for that call was changed/.test(x.message)));
});

test("review retry with a different amount after a lost answer: only the difference is sent", { skip }, async () => {
  const p = await connectedCall({}, 60);
  const r = await ask(p, "call_dropped", "Call dropped after one minute.");
  rp.amountRefunded[p.paymentId] = 4000; // ₹40 reached Razorpay, answer lost
  await ConsultantRefundRequest.updateOne({ _id: r._id }, { $set: { status: "refund_failed" } });
  const n = rp.refunds.length;
  const out = await refunds.approveRequest({ requestId: r._id, admin, amount: 60 });
  assert.equal(out.status, "refunded");
  assert.equal(rp.refunds.length, n + 1);
  assert.equal(rp.refunds.at(-1).amount, 2000); // 60 - 40
  assert.equal(rp.amountRefunded[p.paymentId], 6000);
});

test("review rejected: nothing sent, share unchanged, user told", { skip }, async () => {
  const p = await connectedCall({}, 500);
  const r = await ask(p, "poor_quality", "Voice was breaking a little.");
  const n = rp.refunds.length;
  await refunds.rejectRequest({ requestId: r._id, admin, note: "Call ran for 8 of 10 minutes" });
  assert.equal(rp.refunds.length, n);
  assert.equal((await ConsultantPayment.findById(p._id).lean()).consultantShare, 75);
  assert.match(sent.at(-1).message, /no refund will be given: Call ran for 8 of 10 minutes/);
});

test("server stopped during the Razorpay call: sweep finishes it once", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  await ConsultantRefundRequest.collection.updateOne(
    { _id: r._id },
    { $set: { status: "processing", approvedAmount: 10000, updatedAt: new Date(Date.now() - 15 * 60000) } },
  );
  const n = rp.refunds.length;
  await refunds.sweepRefundRequests({ user: p.user });
  await refunds.sweepRefundRequests({ user: p.user });
  assert.equal(rp.refunds.length, n + 1);
  assert.equal((await ConsultantRefundRequest.findById(r._id).lean()).status, "refunded");
});

test("status follows Razorpay: pending -> processed with bank reference; failed goes back to the admin", { skip }, async () => {
  const p = await failedCall();
  const r = await ask(p);
  const done = await refunds.approveRequest({ requestId: r._id, admin });
  rp.states[done.razorpayRefundId] = { id: done.razorpayRefundId, status: "processed", acquirer_data: { arn: "ARN12345678" } };
  await refunds.refreshUserRefunds(p.user);
  const saved = await ConsultantRefundRequest.findById(r._id).lean();
  assert.equal(saved.gatewayStatus, "processed");
  assert.ok(saved.processedAt);
  assert.equal(saved.bankReference, "ARN12345678");
  assert.equal(refunds.requestView(saved).bankReference, "ARN12345678");

  const q = await failedCall();
  const r2 = await ask(q);
  const d2 = await refunds.approveRequest({ requestId: r2._id, admin });
  rp.states[d2.razorpayRefundId] = { id: d2.razorpayRefundId, status: "failed" };
  await refunds.refreshUserRefunds(q.user);
  const s2 = await ConsultantRefundRequest.findById(r2._id).lean();
  assert.equal(s2.status, "refund_failed");
  assert.match(s2.refundError, /could not send/);
});

// ---------- controllers ----------
const runController = async (fn, { params = {}, body = {}, userId, user, query = {} } = {}) => {
  const out = {};
  const res = {
    status(c) {
      out.status = c;
      return this;
    },
    json(j) {
      out.body = j;
      return this;
    },
    set() {
      return this;
    },
  };
  await fn({ params, body, query, userId, user: user || { _id: userId } }, res);
  return out;
};

test("refund screen data: requests, calls to ask for (with open time), reasons; ask through the API", { skip }, async () => {
  const ctrl = require("../controller/Rojgar/consultantController");
  const u = id();
  const p = await failedCall({ user: u });
  const c = await connectedCall({ user: u }, 60);
  const out = await runController(ctrl.getRefunds, { userId: u });
  assert.equal(out.status, 200);
  const d = out.body.data;
  assert.equal(d.enabled, true);
  assert.equal(d.isRefundAdmin, false);
  assert.equal(d.refundable.length, 1);
  assert.equal(d.refundable[0].consultantName, "Riya Consultant");
  assert.equal(d.refundable[0].methodLabel, "UPI");
  assert.ok(d.refundable[0].refundFrom);
  assert.equal(d.reviewable.length, 1);
  assert.equal(d.reviewable[0].usedSeconds, 60);
  assert.ok(d.reasons.length && d.reviewReasons.length);
  const bad = await runController(ctrl.createRefundRequest, { userId: u, body: { paymentId: "x" } });
  assert.equal(bad.status, 400);
  const okReq = await runController(ctrl.createRefundRequest, {
    userId: u,
    body: { paymentId: String(p._id), reason: "consultant_no_show", details: "I waited and nobody joined." },
  });
  assert.equal(okReq.status, 201);
  assert.equal(okReq.body.data.status, "pending");
  await runController(ctrl.createRefundRequest, {
    userId: u,
    body: { paymentId: String(c._id), reason: "call_dropped", details: "The call got cut off." },
  });
  const again = await runController(ctrl.getRefunds, { userId: u });
  assert.equal(again.body.data.refundable.length, 0);
  assert.equal(again.body.data.reviewable.length, 0);
  assert.equal(again.body.data.requests.length, 2);
  assert.deepEqual(again.body.data.requests.map((r) => r.kind).sort(), ["refund", "review"]);
  // switched off: nothing to ask for, and asking is refused
  await withEnv("CONSULTANT_REFUND_REQUESTS", undefined, async () => {
    const off = await runController(ctrl.getRefunds, { userId: u });
    assert.equal(off.body.data.enabled, false);
    assert.equal(off.body.data.refundable.length, 0);
  });
});

test("in-app admin screen: only superadmin or listed ids; same rules as the panel", { skip }, async () => {
  const ctrl = {
    ...require("../controller/Rojgar/consultantController"),
    ...require("../controller/Rojgar/consultantRefundAdminController"),
  };
  const p = await connectedCall({}, 60);
  const r = await ask(p, "call_dropped", "Call dropped after one minute.");
  const normal = { _id: id(), role: "user", fullName: "Normal" };
  const sangh = { _id: id(), role: "admin", fullName: "Sangh admin" };
  const boss = { _id: id(), role: "superadmin", fullName: "Boss" };
  for (const who of [normal, sangh]) {
    assert.equal((await runController(ctrl.adminRefundList, { userId: who._id, user: who })).status, 403);
    const dec = await runController(ctrl.adminRefundReview, {
      userId: who._id, user: who, params: { requestId: String(r._id) }, body: { action: "approve", amount: 100 },
    });
    assert.equal(dec.status, 403);
  }
  await withEnv("CONSULTANT_REFUND_ADMIN_IDS", ` ${sangh._id} `, async () => {
    assert.equal((await runController(ctrl.adminRefundStats, { userId: sangh._id, user: sangh })).status, 200);
  });
  const list = await runController(ctrl.adminRefundList, { userId: boss._id, user: boss, query: { status: "pending", kind: "review" } });
  assert.equal(list.status, 200);
  const row = list.body.data.items.find((i) => i.id === String(r._id));
  assert.ok(row);
  assert.equal(row.payment.usedSeconds, 60);
  assert.equal(row.payment.paidSeconds, 600);
  assert.equal(row.payment.methodLabel, "UPI");
  const detail = await runController(ctrl.adminRefundDetail, { userId: boss._id, user: boss, params: { requestId: String(r._id) } });
  assert.equal(detail.status, 200);
  assert.ok(Array.isArray(detail.body.data.history));
  const bad = await runController(ctrl.adminRefundReview, {
    userId: boss._id, user: boss, params: { requestId: String(r._id) }, body: { action: "approve", amount: 500 },
  });
  assert.equal(bad.status, 400);
  const ok = await runController(ctrl.adminRefundReview, {
    userId: boss._id, user: boss, params: { requestId: String(r._id) }, body: { action: "approve", amount: 25 },
  });
  assert.equal(ok.status, 200);
  assert.match(ok.body.message, /₹25 refund sent to the user's UPI/);
  const saved = await ConsultantRefundRequest.findById(r._id).lean();
  assert.equal(saved.reviewedVia, "app");
  assert.equal(String(saved.reviewedBy), String(boss._id));
  const twice = await runController(ctrl.adminRefundReview, {
    userId: boss._id, user: boss, params: { requestId: String(r._id) }, body: { action: "reject", note: "changed my mind" },
  });
  assert.equal(twice.status, 409);
  const mine = await runController(ctrl.getRefunds, { userId: p.user, user: { _id: p.user, role: "user" } });
  assert.equal(mine.body.data.isRefundAdmin, false);
  assert.equal(mine.body.data.requests[0].approvedAmount, 25);
  const bossView = await runController(ctrl.getRefunds, { userId: boss._id, user: boss });
  assert.equal(bossView.body.data.isRefundAdmin, true);
});

test("web admin panel: accept with amount works and is audit logged", { skip }, async () => {
  const panel = require("../adminPanel/controller/adminConsultantRefundController");
  const AuditLog = require("../adminPanel/model/auditLogModel");
  const p = await connectedCall({}, 60);
  const r = await ask(p, "call_dropped", "Call dropped after one minute.");
  const out = {};
  const panelAdmin = { _id: id(), name: "Panel admin", role: "admin" };
  await new Promise((done, bad) =>
    panel.reviewRefundRequest(
      { params: { id: String(r._id) }, body: { action: "approve", amount: 30 }, admin: panelAdmin, headers: {} },
      {
        status(c) {
          out.status = c;
          return this;
        },
        json(j) {
          out.body = j;
          done();
          return this;
        },
      },
      bad,
    ),
  );
  assert.equal(out.status || 200, 200);
  assert.equal(rp.refunds.at(-1).amount, 3000);
  assert.equal((await ConsultantRefundRequest.findById(r._id).lean()).reviewedVia, "panel");
  const log = await AuditLog.findOne({ targetId: r._id }).lean();
  assert.equal(log.action, "refund.approve");
  assert.equal(log.meta.amount, 30);
});

test("in-app admin can be switched off or removed; refunds keep working", { skip }, async () => {
  const ctrl = require("../controller/Rojgar/consultantController");
  const appAdmin = require("../controller/Rojgar/consultantRefundAdminController");
  const boss = { _id: id(), role: "superadmin", fullName: "Boss" };
  await withEnv("CONSULTANT_REFUND_ADMIN_APP", "false", async () => {
    assert.equal((await runController(appAdmin.adminRefundList, { userId: boss._id, user: boss })).status, 404);
    const w = await runController(ctrl.getRefunds, { userId: boss._id, user: boss });
    assert.equal(w.status, 200);
    assert.equal(w.body.data.isRefundAdmin, false);
  });
  // removed: load the user controller with the admin file missing
  const adminPath = require.resolve("../controller/Rojgar/consultantRefundAdminController");
  const ctrlPath = require.resolve("../controller/Rojgar/consultantController");
  const Module = require("module");
  const realResolve = Module._resolveFilename;
  delete require.cache[ctrlPath];
  delete require.cache[adminPath];
  Module._resolveFilename = function (req, ...rest) {
    if (String(req).includes("consultantRefundAdminController")) {
      const e = new Error(`Cannot find module '${req}'`);
      e.code = "MODULE_NOT_FOUND";
      throw e;
    }
    return realResolve.call(this, req, ...rest);
  };
  let bare;
  try {
    bare = require("../controller/Rojgar/consultantController");
  } finally {
    Module._resolveFilename = realResolve;
  }
  const w = await runController(bare.getRefunds, { userId: boss._id, user: boss });
  assert.equal(w.status, 200);
  assert.equal(w.body.data.isRefundAdmin, false);
  delete require.cache[ctrlPath];
});
