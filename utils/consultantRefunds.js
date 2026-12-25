// utils/consultantRefunds.js
// NEW (25 Dec 2026): refund requests for Employment consultant calls. No wallet.
//
// Flow:  user asks for a refund  ->  admin accepts or rejects
//        accept  -> Razorpay refund to the ORIGINAL payment mode (same UPI / card / bank)
//        reject  -> nothing is sent; the user sees the admin's reason
// Then the app follows Razorpay: "refund sent" -> "processed" (bank reference shown).
//
// kind "refund" (call or extension never connected; payment status "not_connected"):
//   full amount. Asked CONSULTANT_REFUND_WAIT_HOURS (24) after the call failed and
//   within CONSULTANT_REFUND_WINDOW_DAYS (30).
// kind "review" (call connected, then dropped; payment status "used"):
//   asked within CONSULTANT_REVIEW_WINDOW_DAYS (7). The admin picks ₹1 up to the price,
//   and the consultant's share is cut by the same part.
// The consultant is never paid for a call that did not connect (it never becomes "used").
// One request per payment, ever. Money is never sent twice: before every Razorpay refund
// we ask Razorpay how much is already refunded and only send the rest.
const { ConsultantPayment } = require("../model/Rojgar Modal/ConsultantModel");
const {
  ConsultantRefundRequest,
  REFUND_REASONS,
  REVIEW_REASONS,
} = require("../model/Rojgar Modal/ConsultantRefundModel");
const {
  razorpay,
  notifyUser,
  requestsEnabled,
  REFUND_WINDOW_DAYS,
  REFUND_WAIT_HOURS,
  REVIEW_WINDOW_DAYS,
  indiaTime,
} = require("./consultantPayments");

class RefundError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const toPaise = (rupees) => Math.round(Number(rupees || 0) * 100);
const toRupees = (paise) => Math.round(Number(paise || 0)) / 100;

const REASON_LABELS = {
  consultant_cancelled: "Consultant cancelled or declined",
  consultant_no_show: "Consultant did not join",
  technical_issue: "Technical problem (call did not connect)",
  other: "Other",
};
const REVIEW_LABELS = {
  call_dropped: "Call got cut off",
  consultant_left: "Consultant left the call early",
  poor_quality: "Could not hear or see properly",
  other: "Other",
};
const labelFor = (r) =>
  (r.kind === "review" ? REVIEW_LABELS : REASON_LABELS)[r.reason] || r.reason;

// payment mode in words: "UPI", "card" …
const METHOD_LABELS = {
  upi: "UPI",
  card: "card",
  netbanking: "net banking",
  wallet: "Paytm / PhonePe wallet",
  emi: "EMI",
  paylater: "Pay Later",
};
const methodLabel = (m) => METHOD_LABELS[String(m || "").toLowerCase()] || "the same payment mode";

const windowStart = () => new Date(Date.now() - REFUND_WINDOW_DAYS() * 86400000);
// earliest time a failed call's refund can be asked
const refundFrom = (failedAt) => new Date(+new Date(failedAt) + REFUND_WAIT_HOURS() * 3600000);
const lastDateFor = (failedAt) => new Date(+new Date(failedAt) + REFUND_WINDOW_DAYS() * 86400000);
const reviewStart = () => new Date(Date.now() - REVIEW_WINDOW_DAYS() * 86400000);

const cleanDetails = (details) => {
  const text = String(details || "").trim().replace(/\s+/g, " ");
  if (text.length < 10)
    throw new RefundError(400, "Please tell us what happened (at least 10 letters).");
  if (text.length > 500) throw new RefundError(400, "Please keep it under 500 letters.");
  return text;
};

// paid seconds of a call (package + added time) and what was used
const callTime = (payment) => {
  const se = payment?.session && typeof payment.session === "object" ? payment.session : null;
  const paidSeconds = Number(payment?.minutes || 0) * 60 + Number(se?.extendedSeconds || 0);
  const usedSeconds = Number(se?.usedSeconds || 0);
  return {
    paidSeconds,
    usedSeconds,
    endedEarly: !!se && paidSeconds > 0 && usedSeconds < paidSeconds - 60,
  };
};

const withoutRequest = async (list) => {
  if (!list.length) return [];
  const asked = new Set(
    (
      await ConsultantRefundRequest.find({ payment: { $in: list.map((p) => p._id) } })
        .select("payment")
        .lean()
    ).map((r) => String(r.payment)),
  );
  return list.filter((p) => !asked.has(String(p._id)));
};

// Failed calls of this user that can still be asked for
const refundablePayments = async (user) => {
  if (!requestsEnabled()) return [];
  const list = await ConsultantPayment.find({
    user,
    status: "not_connected",
    paymentId: { $nin: ["", null] },
    failedAt: { $gt: windowStart() },
  })
    .populate("consultant", "name")
    .sort({ failedAt: -1 })
    .limit(50)
    .lean();
  return withoutRequest(list);
};

// Connected calls of this user that can still be sent for admin review
const reviewablePayments = async (user) => {
  if (!requestsEnabled()) return [];
  const list = await ConsultantPayment.find({
    user,
    kind: "call",
    status: "used",
    paymentId: { $nin: ["", null] },
    startedAt: { $gt: reviewStart() },
    reviewRefundAmount: { $exists: false },
  })
    .populate("consultant", "name")
    .populate("session", "usedSeconds extendedSeconds minutes")
    .sort({ startedAt: -1 })
    .limit(30)
    .lean();
  return withoutRequest(list);
};

const requestView = (r) => ({
  id: String(r._id),
  paymentId: String(r.payment?._id || r.payment || ""),
  kind: r.kind || "refund",
  amount: toRupees(r.amount),
  approvedAmount: r.approvedAmount ? toRupees(r.approvedAmount) : 0,
  method: r.method || "",
  methodLabel: methodLabel(r.method),
  reason: r.reason,
  reasonLabel: labelFor(r),
  details: r.details,
  status: r.status,
  consultantName: r.consultantName || "",
  adminNote: r.adminNote || "",
  createdAt: r.createdAt,
  reviewedAt: r.reviewedAt,
  refundedAt: r.refundedAt,
  // Razorpay's own refund state, for the last step of the status card
  gatewayStatus: r.gatewayStatus || "",
  processedAt: r.processedAt,
  bankReference: r.bankReference || "",
});

// ---------- user: ask for a refund ----------
// The server decides the kind from the payment: never connected = refund, connected = review.
const createRequest = async ({ user, paymentDocId, reason, details }) => {
  if (!requestsEnabled()) throw new RefundError(404, "Refund requests are not available yet.");
  const payment = await ConsultantPayment.findOne({ _id: paymentDocId, user })
    .populate("consultant", "name")
    .lean();
  if (!payment) throw new RefundError(404, "Payment not found.");
  if (!payment.paymentId) throw new RefundError(409, "This payment cannot be refunded.");
  if (await ConsultantRefundRequest.exists({ payment: payment._id }))
    throw new RefundError(409, "You have already asked for a refund for this call.");

  let kind;
  if (payment.status === "not_connected") {
    kind = "refund";
    if (!REFUND_REASONS.includes(reason)) throw new RefundError(400, "Choose why you want a refund.");
    if (!payment.failedAt || payment.failedAt <= windowStart())
      throw new RefundError(409, `A refund can be asked within ${REFUND_WINDOW_DAYS()} days of the call.`);
    const from = refundFrom(payment.failedAt);
    if (from > new Date())
      throw new RefundError(
        409,
        `You can ask for this refund ${REFUND_WAIT_HOURS()} hours after the call, from ${indiaTime(from)}.`,
      );
  } else if (payment.status === "used" && payment.startedAt && payment.kind === "call") {
    kind = "review";
    if (!REVIEW_REASONS.includes(reason)) throw new RefundError(400, "Choose what went wrong.");
    if (payment.startedAt <= reviewStart())
      throw new RefundError(409, `A call can be sent for review within ${REVIEW_WINDOW_DAYS()} days.`);
    if (payment.reviewRefundAmount !== undefined && payment.reviewRefundAmount !== null)
      throw new RefundError(409, "This call was already reviewed.");
  } else if (["refunding", "refunded"].includes(payment.status)) {
    throw new RefundError(409, "This payment was already refunded.");
  } else {
    throw new RefundError(409, "This payment cannot be refunded.");
  }
  const text = cleanDetails(details);
  try {
    const r = await ConsultantRefundRequest.create({
      user,
      payment: payment._id,
      kind,
      consultant: payment.consultant?._id || payment.consultant || null,
      consultantName: payment.consultant?.name || "",
      amount: toPaise(payment.amount),
      method: payment.method || "",
      reason,
      details: text,
      status: "pending",
    });
    return r.toObject();
  } catch (e) {
    if (e?.code === 11000)
      throw new RefundError(409, "You have already asked for a refund for this call.");
    throw e;
  }
};

// ---------- admin: accept ----------
// refund: full amount. review: body gives amount (₹1 up to the price).
const approveRequest = async ({ requestId, admin, note = "", amount, via = "panel" }) => {
  const before = await ConsultantRefundRequest.findById(requestId).lean();
  if (!before) throw new RefundError(404, "Refund request not found.");
  let approved = before.amount;
  if (before.kind === "review") {
    const paise = Math.round(Number(amount) * 100);
    if (!Number.isFinite(paise) || paise < 100)
      throw new RefundError(400, "Enter the amount to give back (at least ₹1).");
    if (paise > before.amount)
      throw new RefundError(400, `The most you can give back is ₹${toRupees(before.amount)}.`);
    approved = paise;
  }
  const r = await ConsultantRefundRequest.findOneAndUpdate(
    { _id: requestId, status: { $in: ["pending", "refund_failed"] } },
    {
      $set: {
        status: "processing",
        reviewedBy: admin?._id || null,
        reviewedByName: admin?.name || "",
        reviewedVia: via,
        reviewedAt: new Date(),
        adminNote: String(note || "").trim().slice(0, 500),
        approvedAmount: approved,
        refundError: "",
      },
    },
    { new: true },
  );
  if (!r) throw new RefundError(409, "This request was already handled.");
  return sendRefund(r);
};

// note it on a reviewed payment and cut the consultant's share — once
const markReviewed = async (payment, r) => {
  if (!payment) return false;
  const back = toRupees(r.approvedAmount);
  const keep = Math.max(0, (Number(payment.amount) - back) / Number(payment.amount || 1));
  const res = await ConsultantPayment.updateOne(
    { _id: payment._id, reviewRefundAmount: { $exists: false } },
    [
      {
        $set: {
          reviewRefundAmount: back,
          consultantShareBefore: "$consultantShare",
          consultantShare: { $round: [{ $multiply: ["$consultantShare", keep] }, 2] },
        },
      },
    ],
  );
  return res.modifiedCount > 0;
};

// Razorpay refund to the original payment mode. Sends only what is not refunded yet.
const sendRefund = async (r) => {
  const payment = await ConsultantPayment.findById(r.payment);
  const fail = async (message) => {
    r.status = "refund_failed";
    r.refundError = String(message || "Refund failed").slice(0, 200);
    await r.save();
    return r.toObject();
  };
  if (!payment || !payment.paymentId) return fail("No UPI / card payment to refund.");
  const review = r.kind === "review";
  const want = r.approvedAmount || r.amount; // paise
  let out = null;
  try {
    const p = await razorpay.fetchPayment(payment.paymentId);
    const already = Number(p?.amount_refunded || 0);
    if (already >= want) {
      // an earlier try reached Razorpay (lost answer) — do not refund again
      const list = await razorpay.paymentRefunds(payment.paymentId).catch(() => null);
      out = list?.items?.[0] || null;
      if (already > want) r.approvedAmount = already; // record what really went back
    } else {
      out = await razorpay.refund(payment.paymentId, want - already, {
        reason: review ? "Consultant call reviewed" : "Consultant call did not happen",
        refund_request: String(r._id),
      });
    }
  } catch (e) {
    console.error("consultant refund error:", e.message);
    return fail(e.message);
  }
  r.status = "refunded";
  r.razorpayRefundId = out?.id || r.razorpayRefundId || "";
  r.refundedAt = r.refundedAt || new Date();
  r.gatewayStatus = out?.status || "pending";
  if (r.gatewayStatus === "processed") r.processedAt = new Date();
  r.bankReference = bankRefOf(out) || r.bankReference;
  await r.save();

  const back = toRupees(r.approvedAmount || r.amount);
  const mode = methodLabel(payment.method);
  if (review) {
    if (await markReviewed(payment.toObject(), r)) {
      notifyUser(
        r.user,
        `We reviewed your call with ${r.consultantName || "the consultant"}. ₹${back} is being refunded to your ${mode}. It usually reaches you in 5–7 working days.`,
        payment.consultantUser,
      );
      notifyUser(
        payment.consultantUser,
        `After review, ₹${back} of a call's ₹${payment.amount} was refunded to the user. Your share for that call was changed.`,
        r.user,
      );
    }
  } else {
    const res = await ConsultantPayment.updateOne(
      { _id: payment._id, status: "not_connected" },
      { $set: { status: "refunded", refundId: r.razorpayRefundId, refundedAt: new Date() } },
    );
    if (res.modifiedCount)
      notifyUser(
        r.user,
        `Your refund of ₹${back} for the call with ${r.consultantName || "the consultant"} was accepted. It is being sent to your ${mode} and usually reaches you in 5–7 working days.`,
        payment.consultantUser,
      );
  }
  return r.toObject();
};

const bankRefOf = (refund) => {
  const a = refund?.acquirer_data || {};
  return String(a.arn || a.rrn || a.utr || "").slice(0, 40);
};

// ---------- admin: reject ----------
const rejectRequest = async ({ requestId, admin, note, via = "panel" }) => {
  const text = String(note || "").trim().slice(0, 500);
  if (text.length < 5)
    throw new RefundError(400, "Write a short reason for the user (at least 5 letters).");
  const before = await ConsultantRefundRequest.findById(requestId).lean();
  if (!before) throw new RefundError(404, "Refund request not found.");
  if (before.status === "refund_failed") {
    // a failed try may still have reached Razorpay — then it must be finished, not rejected
    const pay = await ConsultantPayment.findById(before.payment).select("paymentId").lean();
    const p = pay?.paymentId ? await razorpay.fetchPayment(pay.paymentId).catch(() => null) : null;
    if (Number(p?.amount_refunded || 0) > 0)
      throw new RefundError(
        409,
        `Razorpay shows ₹${toRupees(p.amount_refunded)} was already refunded for this payment. Accept it again to finish; nothing more will be sent.`,
      );
  }
  const r = await ConsultantRefundRequest.findOneAndUpdate(
    { _id: requestId, status: { $in: ["pending", "refund_failed"] } },
    {
      $set: {
        status: "rejected",
        reviewedBy: admin?._id || null,
        reviewedByName: admin?.name || "",
        reviewedVia: via,
        reviewedAt: new Date(),
        adminNote: text,
      },
    },
    { new: true },
  );
  if (!r) throw new RefundError(409, "This request was already handled.");
  const pay = await ConsultantPayment.findById(r.payment).select("consultantUser").lean();
  notifyUser(
    r.user,
    r.kind === "review"
      ? `We reviewed your call with ${r.consultantName || "the consultant"} and no refund will be given: ${text}.`
      : `Your refund request of ₹${toRupees(r.amount)} was not accepted: ${text}.`,
    pay?.consultantUser,
  );
  return r.toObject();
};

// ---------- follow Razorpay: refund "pending" -> "processed" (or "failed") ----------
const trackRefund = async (r) => {
  if (r.status !== "refunded" || !r.razorpayRefundId) return r;
  if (["processed", "failed"].includes(r.gatewayStatus)) return r;
  let out;
  try {
    out = await razorpay.fetchRefund(r.razorpayRefundId);
  } catch (e) {
    await ConsultantRefundRequest.updateOne({ _id: r._id }, { $set: { checkedAt: new Date() } });
    return r;
  }
  const set = { checkedAt: new Date(), gatewayStatus: out?.status || r.gatewayStatus || "pending" };
  const ref = bankRefOf(out);
  if (ref) set.bankReference = ref;
  if (set.gatewayStatus === "processed") set.processedAt = r.processedAt || new Date();
  if (set.gatewayStatus === "failed") {
    // Razorpay could not send it: back to the admin to try again
    set.status = "refund_failed";
    set.refundError = "Razorpay could not send this refund to the bank. Please try again.";
  }
  return ConsultantRefundRequest.findOneAndUpdate(
    { _id: r._id, status: "refunded" },
    { $set: set },
    { new: true },
  ).lean();
};

// the user's own refunds, freshest Razorpay state (a few at a time, not more than once a minute)
const refreshUserRefunds = async (user) => {
  const list = await ConsultantRefundRequest.find({
    user,
    status: "refunded",
    razorpayRefundId: { $ne: "" },
    gatewayStatus: { $nin: ["processed", "failed"] },
    $or: [{ checkedAt: null }, { checkedAt: { $lt: new Date(Date.now() - 60000) } }],
  })
    .limit(5)
    .lean();
  await Promise.all(list.map((r) => trackRefund(r).catch(() => null)));
};

// ---------- sweep: finish half-done work after a server stop ----------
const sweepRefundRequests = async (extra = {}) => {
  const userFilter = extra.user ? { user: extra.user } : {};
  // 1) accepted but the server stopped during the Razorpay call — finish it (never twice)
  const stuck = await ConsultantRefundRequest.find({
    ...userFilter,
    status: "processing",
    updatedAt: { $lt: new Date(Date.now() - 10 * 60000) },
  }).limit(10);
  for (const r of stuck)
    await sendRefund(r).catch((e) => console.error("refund processing sweep error:", e.message));
  // 2) refunds on their way: ask Razorpay if they reached the bank
  const moving = await ConsultantRefundRequest.find({
    ...userFilter,
    status: "refunded",
    razorpayRefundId: { $ne: "" },
    gatewayStatus: { $nin: ["processed", "failed"] },
    $or: [{ checkedAt: null }, { checkedAt: { $lt: new Date(Date.now() - 30 * 60000) } }],
  })
    .limit(20)
    .lean();
  for (const r of moving)
    await trackRefund(r).catch((e) => console.error("refund track sweep error:", e.message));
};

module.exports = {
  RefundError,
  REASON_LABELS,
  REVIEW_LABELS,
  toPaise,
  toRupees,
  methodLabel,
  refundFrom,
  lastDateFor,
  callTime,
  refundablePayments,
  reviewablePayments,
  requestView,
  createRequest,
  approveRequest,
  rejectRequest,
  trackRefund,
  refreshUserRefunds,
  sweepRefundRequests,
};
