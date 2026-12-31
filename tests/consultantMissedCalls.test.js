// 31 Dec 2026: Employment consultant calls — missed / failed call keeps the payment.
// Real MongoDB (throwaway, in memory), Razorpay replaced by a stand-in (no network, no keys).
//   node --test tests/consultantMissedCalls.test.js
// Covers: 2-min no answer -> payment kept, call again free only after 10 min, reschedule
// (already paid), decline, refund instead, sweeper, free call for the rest of a dropped call,
// paid extension rate, call log.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const crypto = require("crypto");

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = require(path.join(__dirname, "..", "localdev", "node_modules", "mongodb-memory-server")));
} catch {
  try {
    ({ MongoMemoryServer } = require("mongodb-memory-server"));
  } catch {
    MongoMemoryServer = null;
  }
}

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
process.env.CONSULTANT_REFUND_WAIT_HOURS = "0";
process.env.CONSULTANT_BOOKING_REMINDERS = "false";

const mongoose = require("mongoose");
const {
  ConsultantPayment,
  Consultant,
  ConsultantSession,
  ConsultantBooking,
  ConsultantCallRequest,
} = require("../model/Rojgar Modal/ConsultantModel");
const ConsultantCall = require("../model/Rojgar Modal/ConsultantCallModel");
const payments = require("../utils/consultantPayments");

const rp = { refunds: [], orders: [] };
payments.razorpay.refund = async (paymentId, amount) => {
  rp.refunds.push({ paymentId, amount });
  return { id: `rfnd_${rp.refunds.length}`, status: "pending" };
};
payments.razorpay.fetchPayment = async (id) => ({ id, amount_refunded: 0 });
payments.razorpay.createOrder = async (o) => {
  rp.orders.push(o);
  return { id: `order_${rp.orders.length}_${Date.now()}`, amount: o.amount, currency: "INR" };
};

const ctrl = require("../controller/Rojgar/consultantController");

const id = () => new mongoose.Types.ObjectId();
const skip = !MongoMemoryServer && "mongodb-memory-server not installed";
let server;
let consultant;
const consultantUser = id();

// call a controller like Express does
const call = (fn, { user, params = {}, body = {} }) =>
  new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) {
        this.statusCode = c;
        return this;
      },
      set() {
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
      },
    };
    fn({ userId: String(user), user: { _id: user, fullName: "Asha User" }, params, body }, res);
  });

const makePayment = (over = {}) =>
  ConsultantPayment.create({
    user: id(),
    consultant: consultant._id,
    consultantUser,
    kind: "call",
    packageId: "focus",
    packageLabel: "Focused call",
    minutes: 10,
    price: 100,
    platformFee: 25,
    amount: 100,
    consultantShare: 75,
    orderId: `order_${id()}`,
    paymentId: `pay_${id()}`,
    method: "upi",
    status: "paid",
    refundByRequest: true,
    keepOnMiss: true,
    ...over,
  });

// customer rings: room + call request, payment "used" (as createCallRequest does)
const ring = async (p) => {
  const secret = crypto.randomBytes(32).toString("hex");
  const room = await ConsultantCall.create({
    host: String(p.user),
    minutes: p.minutes,
    inviteHash: crypto.createHash("sha256").update(secret).digest("hex"),
    expiresAt: new Date(Date.now() + 600000),
  });
  return call(ctrl.createCallRequest, {
    user: p.user,
    params: { id: String(consultant._id) },
    body: { invite: `${room._id}.${secret}`, packageId: p.packageId, paymentId: String(p._id) },
  }).then((r) => ({ ...r, room }));
};

const slotTomorrow = () => {
  const d = new Date(Date.now() + 86400000 + 330 * 60000); // India date of tomorrow
  return { dateKey: d.toISOString().slice(0, 10), time: "12:00" };
};

test.before(async () => {
  if (skip) return;
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all([ConsultantPayment.init(), ConsultantBooking.init()]);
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

test("no answer in 2 min: payment kept (not refunded), retry only after 10 min, user told once", { skip }, async () => {
  const p = await makePayment();
  const r = await ring(p);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const reqId = r.data.data._id;
  const n = sent.length;
  const refundsBefore = rp.refunds.length;
  const [a, b] = await Promise.all([
    call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "no_answer" } }),
    call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "no_answer" } }),
  ]);
  assert.ok([a.status, b.status].includes(200));
  const kept = await ConsultantPayment.findById(p._id).lean();
  assert.equal(kept.status, "paid");
  assert.equal(kept.room, "");
  assert.ok(+kept.retryAfter > Date.now() + 9 * 60000 && +kept.retryAfter <= Date.now() + 10 * 60000);
  assert.ok(+kept.holdUntil > Date.now() + 23 * 3600000);
  assert.equal(kept.events.filter((e) => e.kind === "no_answer").length, 1);
  assert.equal(sent.length - n, 1, "one notification");
  assert.match(sent[sent.length - 1].message, /did not answer.*₹100 is safe.*call again without paying from/);
  assert.equal(rp.refunds.length, refundsBefore, "no money moved");
  const cr = await ConsultantCallRequest.findById(reqId).lean();
  assert.equal(cr.status, "missed");
  const room = await ConsultantCall.findById(r.room._id).lean();
  assert.ok(room.endedAt, "room closed");

  // call again before 10 min: refused, no payment needed message
  const early = await ring(kept);
  assert.equal(early.status, 409);
  assert.match(early.data.message, /call again from/);
  // after 10 min: works without a new payment
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { retryAfter: new Date(Date.now() - 1000) } });
  const again = await ring(kept);
  assert.equal(again.status, 201, JSON.stringify(again.data));
  const used = await ConsultantPayment.findById(p._id).lean();
  assert.equal(used.status, "used");
  assert.equal(used.holdUntil, null);
  assert.ok(used.events.some((e) => e.kind === "called_again"));
});

test("a call that connected is never kept as missed", { skip }, async () => {
  const p = await makePayment();
  const r = await ring(p);
  await ConsultantCall.updateOne({ _id: r.room._id }, { $set: { startedAt: new Date() } });
  const h = await call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "failed" } });
  assert.equal(h.status, 409);
  const after = await ConsultantPayment.findById(p._id).lean();
  assert.equal(after.status, "used");
  assert.ok(after.startedAt);
});

test("someone else's payment cannot be kept, rescheduled or continued", { skip }, async () => {
  const p = await makePayment();
  const other = id();
  for (const fn of [ctrl.holdPayment, ctrl.reschedulePayment, ctrl.makeupCall]) {
    const r = await call(fn, { user: other, params: { paymentId: String(p._id) }, body: { reason: "failed", ...slotTomorrow() } });
    assert.ok([404, 409].includes(r.status), `${fn.name}: ${r.status}`);
  }
});

test("consultant declines (new app): payment kept, not refunded; old app: refund as before", { skip }, async () => {
  const p = await makePayment();
  const r = await ring(p);
  const before = rp.refunds.length;
  const d = await call(ctrl.updateCallRequest, { user: consultantUser, params: { reqId: String(r.data.data._id) }, body: { status: "declined" } });
  assert.equal(d.status, 200);
  const kept = await ConsultantPayment.findById(p._id).lean();
  assert.equal(kept.status, "paid");
  assert.ok(kept.events.some((e) => e.kind === "declined"));
  assert.equal(rp.refunds.length, before);
  assert.match(sent[sent.length - 1].message, /could not take your video call.*is safe/);
  // the app then says "declined" too: no second log line
  await call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "declined" } });
  const again = await ConsultantPayment.findById(p._id).lean();
  assert.equal(again.events.filter((e) => e.kind === "declined").length, 1);

  const old = await makePayment({ keepOnMiss: false });
  const r2 = await ring(old);
  await call(ctrl.updateCallRequest, { user: consultantUser, params: { reqId: String(r2.data.data._id) }, body: { status: "declined" } });
  const oldAfter = await ConsultantPayment.findById(old._id).lean();
  assert.equal(oldAfter.status, "not_connected", "old app keeps the refund-request flow");
});

test("reschedule: already paid booking, no new order; same slot twice = one booking; join completes it", { skip }, async () => {
  const p = await makePayment();
  await ring(p);
  await call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "no_answer" } });
  const orders = rp.orders.length;
  const slot = slotTomorrow();
  const r1 = await call(ctrl.reschedulePayment, { user: p.user, params: { paymentId: String(p._id) }, body: slot });
  assert.equal(r1.status, 201, JSON.stringify(r1.data));
  const r2 = await call(ctrl.reschedulePayment, { user: p.user, params: { paymentId: String(p._id) }, body: slot });
  assert.equal(r2.status, 200);
  assert.equal(rp.orders.length, orders, "no payment order");
  const bks = await ConsultantBooking.find({ payment: p._id, status: "confirmed" }).lean();
  assert.equal(bks.length, 1);
  assert.equal(bks[0].paymentStatus, "paid");
  const kept = await ConsultantPayment.findById(p._id).lean();
  assert.equal(String(kept.booking), String(bks[0]._id));
  assert.ok(+kept.holdUntil > Date.now() + 24 * 3600000, "kept until after the new time");
  assert.ok(sent.some((x) => /rescheduled to .*already paid, so you will not pay again/.test(x.message)));

  // activity: booking shows it is already paid; call log says "rescheduled"
  const act = await call(ctrl.getMyActivity, { user: p.user });
  const b = act.data.bookings.find((x) => String(x._id) === String(bks[0]._id));
  assert.equal(b.paidPaymentId, String(p._id));
  const item = act.data.callLog.find((x) => x.paymentId === String(p._id));
  assert.equal(item.state, "rescheduled");
  assert.ok(item.events.some((e) => e.kind === "rescheduled"));

  // a past time is refused
  const past = await call(ctrl.reschedulePayment, {
    user: p.user,
    params: { paymentId: String(p._id) },
    body: { dateKey: new Date(Date.now() - 86400000 + 330 * 60000).toISOString().slice(0, 10), time: "09:00" },
  });
  assert.equal(past.status, 400);

  // consultant cancels the new time: the money stays with the user
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { retryAfter: null } });
  const c = await call(ctrl.updateBooking, { user: consultantUser, params: { bookingId: String(bks[0]._id) }, body: { status: "cancelled" } });
  assert.equal(c.status, 200);
  const afterCancel = await ConsultantPayment.findById(p._id).lean();
  assert.equal(afterCancel.status, "paid");
  assert.equal(afterCancel.booking, null);
  assert.ok(afterCancel.events.some((e) => e.kind === "booking_cancelled"));
  assert.match(sent[sent.length - 1].message, /was cancelled\. Your ₹100 is safe/);
});

test("refund instead: release -> refund request flow, rescheduled booking cancelled, consultant told", { skip }, async () => {
  const p = await makePayment();
  await ring(p);
  await call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "no_answer" } });
  await call(ctrl.reschedulePayment, { user: p.user, params: { paymentId: String(p._id) }, body: { ...slotTomorrow(), time: "14:00" } });
  const rel = await call(ctrl.releasePayment, { user: p.user, params: { paymentId: String(p._id) } });
  assert.equal(rel.status, 200, JSON.stringify(rel.data));
  assert.equal(rel.data.data.refundByRequest, true);
  const after = await ConsultantPayment.findById(p._id).lean();
  assert.equal(after.status, "not_connected");
  assert.equal(await ConsultantBooking.countDocuments({ payment: p._id, status: "confirmed" }), 0);
  // after choosing a refund: no free reschedule, no free call again, no keeping again (server rule)
  const resch = await call(ctrl.reschedulePayment, { user: p.user, params: { paymentId: String(p._id) }, body: slotTomorrow() });
  assert.equal(resch.status, 409);
  const hold = await call(ctrl.holdPayment, { user: p.user, params: { paymentId: String(p._id) }, body: { reason: "failed" } });
  assert.equal(hold.status, 409);
  const again = await ring(after);
  assert.equal(again.status, 402, "a new call needs a new payment");
  const ask = await call(ctrl.createRefundRequest, {
    user: p.user,
    body: { paymentId: String(p._id), reason: "consultant_no_show", details: "Consultant did not answer my call." },
  });
  assert.equal(ask.status, 201, JSON.stringify(ask.data));
  assert.match(sent[sent.length - 1].message, /Refund request sent for ₹100/);
  const act = await call(ctrl.getMyActivity, { user: p.user });
  const item = act.data.callLog.find((x) => x.paymentId === String(p._id));
  assert.equal(item.state, "refund_requested");
  assert.ok(item.events.some((e) => e.kind === "refund_asked"));
});

test("sweeper: kept payment not touched before holdUntil; then the normal refund flow; app closed while ringing = kept", { skip }, async () => {
  const old = new Date(Date.now() - 60 * 60000);
  const kept = await makePayment({ holdUntil: new Date(Date.now() + 3600000), retryAfter: new Date() });
  await ConsultantPayment.collection.updateOne({ _id: kept._id }, { $set: { updatedAt: old } });
  const expired = await makePayment({ holdUntil: new Date(Date.now() - 1000) });
  await ConsultantPayment.collection.updateOne({ _id: expired._id }, { $set: { updatedAt: old } });
  const ringing = await makePayment({ status: "used" }); // app closed while ringing
  await ConsultantPayment.collection.updateOne({ _id: ringing._id }, { $set: { updatedAt: old } });
  await payments.sweepStalePayments();
  assert.equal((await ConsultantPayment.findById(kept._id).lean()).status, "paid");
  assert.equal((await ConsultantPayment.findById(expired._id).lean()).status, "not_connected");
  const r = await ConsultantPayment.findById(ringing._id).lean();
  assert.equal(r.status, "paid");
  assert.ok(r.holdUntil);
  assert.ok(r.events.some((e) => e.kind === "failed"));
});

test("call cut off: free call for the unused minutes (once), extension at the paid rate, never refunded as money", { skip }, async () => {
  const p = await makePayment({ status: "used", startedAt: new Date(Date.now() - 600000), room: String(id()) });
  const se = await ConsultantSession.create({
    consultant: consultant._id,
    consultantUser,
    user: p.user,
    minutes: 10,
    usedSeconds: 250,
    reason: "dropped",
    payment: p._id,
  });
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { session: se._id } });
  const [m1, m2] = await Promise.all([
    call(ctrl.makeupCall, { user: p.user, params: { paymentId: String(p._id) } }),
    call(ctrl.makeupCall, { user: p.user, params: { paymentId: String(p._id) } }),
  ]);
  assert.ok([m1.status, m2.status].every((s) => [200, 201].includes(s)), `${m1.status} ${m2.status}`);
  assert.equal(await ConsultantPayment.countDocuments({ makeupOf: p._id }), 1);
  const mk = await ConsultantPayment.findOne({ makeupOf: p._id }).lean();
  assert.equal(mk.minutes, 5); // 600 - 250 = 350 s -> 5 full minutes
  assert.equal(mk.amount, 0);
  assert.equal(mk.status, "paid");

  // it rings like a kept call (no 10-min wait for a cut-off call)
  const r = await ring(mk);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await ConsultantCall.updateOne({ _id: r.room._id }, { $set: { startedAt: new Date(Date.now() - 60000) } });
  // extension during the free call is paid, at the rate of the paid call (₹10 / min)
  const ext = await call(ctrl.createExtensionOrder, { user: p.user, body: { room: String(r.room._id), minutes: 5 } });
  assert.equal(ext.status, 201, JSON.stringify(ext.data));
  assert.equal(ext.data.data.total, 50);
  // the free call is saved with its own 5 minutes and shows in the call log as the free call
  await ConsultantPayment.updateOne({ _id: mk._id }, { $set: { startedAt: new Date(Date.now() - 60000) } });
  const fs = await call(ctrl.recordSession, {
    user: p.user,
    params: { id: String(consultant._id) },
    body: { kind: "call", packageId: "focus", usedSeconds: 280, reason: "timeup", paymentId: String(mk._id) },
  });
  assert.equal(fs.status, 201, JSON.stringify(fs.data));
  assert.equal(fs.data.data.minutes, 5);
  const log = (await call(ctrl.getMyActivity, { user: p.user })).data.callLog;
  assert.equal(log.find((x) => x.paymentId === String(mk._id)).makeupOf, String(p._id));

  // a call that the user ended themselves gets no free call
  const q = await makePayment({ status: "used", startedAt: new Date(Date.now() - 600000) });
  const se2 = await ConsultantSession.create({ consultant: consultant._id, consultantUser, user: q.user, usedSeconds: 100, reason: "manual", payment: q._id });
  await ConsultantPayment.updateOne({ _id: q._id }, { $set: { session: se2._id } });
  const no = await call(ctrl.makeupCall, { user: q.user, params: { paymentId: String(q._id) } });
  assert.equal(no.status, 409);
});

test("unused free call ends (no money) when it expires or a review refund is asked", { skip }, async () => {
  const p = await makePayment({ status: "used", startedAt: new Date(Date.now() - 600000) });
  const se = await ConsultantSession.create({ consultant: consultant._id, consultantUser, user: p.user, usedSeconds: 120, reason: "failed", payment: p._id });
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { session: se._id } });
  await call(ctrl.makeupCall, { user: p.user, params: { paymentId: String(p._id) } });
  const before = rp.refunds.length;
  const ask = await call(ctrl.createRefundRequest, {
    user: p.user,
    body: { paymentId: String(p._id), reason: "call_dropped", details: "The call got cut after 2 minutes." },
  });
  assert.equal(ask.status, 201, JSON.stringify(ask.data));
  await new Promise((r) => setTimeout(r, 100));
  const mk = await ConsultantPayment.findOne({ makeupOf: p._id }).lean();
  assert.equal(mk.status, "failed");
  // returnPayment on a free call never sends money
  const p2 = await makePayment({ status: "used", startedAt: new Date(Date.now() - 600000) });
  const se2 = await ConsultantSession.create({ consultant: consultant._id, consultantUser, user: p2.user, usedSeconds: 60, reason: "remote", payment: p2._id });
  await ConsultantPayment.updateOne({ _id: p2._id }, { $set: { session: se2._id } });
  await call(ctrl.makeupCall, { user: p2.user, params: { paymentId: String(p2._id) } });
  const mk2 = await ConsultantPayment.findOne({ makeupOf: p2._id }).lean();
  await payments.returnPayment(mk2._id, "Not used in time");
  assert.equal((await ConsultantPayment.findById(mk2._id).lean()).status, "failed");
  assert.equal(rp.refunds.length, before);
  const rel = await call(ctrl.releasePayment, { user: p2.user, params: { paymentId: String(mk2._id) } });
  assert.equal(rel.status, 409);
});

test("completed paid call: call log + notification with talk time and amount", { skip }, async () => {
  const p = await makePayment();
  const r = await ring(p);
  // as POST /consultant-call/:id/connected does
  const startedAt = new Date(Date.now() + 5);
  await ConsultantCall.updateOne({ _id: r.room._id }, { $set: { startedAt } });
  await ConsultantPayment.updateOne({ _id: p._id }, { $set: { startedAt } });
  const n = sent.length;
  const s = await call(ctrl.recordSession, {
    user: p.user,
    params: { id: String(consultant._id) },
    body: { kind: "call", packageId: "focus", usedSeconds: 570, reason: "manual", paymentId: String(p._id) },
  });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  assert.equal(sent.length - n, 1);
  assert.match(sent[sent.length - 1].message, /ended\. You talked 9 min 30 sec of 10 min\. Paid ₹100\./);
  const act = await call(ctrl.getMyActivity, { user: p.user });
  const item = act.data.callLog.find((x) => x.paymentId === String(p._id));
  assert.equal(item.state, "completed");
  assert.deepEqual(
    item.events.map((e) => e.kind).filter((k) => ["paid", "connected", "completed"].includes(k)),
    ["paid", "connected", "completed"],
  );
});
