// adminPanel/controller/adminConsultantRefundController.js
// NEW (25 Dec 2026): Employment call refund requests — admin list, detail, accept, reject.
// Accept = Razorpay refund to the user's original payment mode (same UPI / card / bank).
// Reject = nothing is sent; the user sees the admin's reason. No wallet.
// Every web panel decision is written to the audit log. The in-app admin screen uses the
// same statsData / listData / detailData / decide below, so both follow the same rules.
const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { logAction } = require("../utils/audit");
const { ConsultantRefundRequest, STATUSES } = require("../../model/Rojgar Modal/ConsultantRefundModel");
const refunds = require("../../utils/consultantRefunds");

const { toRupees } = refunds;
const isId = (v) => mongoose.isValidObjectId(String(v || ""));

const userView = (u) =>
  u && u._id
    ? {
        _id: u._id,
        fullName: u.fullName || "",
        phoneNumber: u.phoneNumber || "",
        profilePicture: u.profilePicture || "",
      }
    : null;

const paymentView = (p) =>
  p && p._id
    ? {
        _id: p._id,
        kind: p.kind,
        amount: p.amount,
        ...refunds.callTime(p), // paidSeconds, usedSeconds, endedEarly
        startedAt: p.startedAt, // call connected
        failedAt: p.failedAt, // call did not connect
        reviewRefundAmount: p.reviewRefundAmount ?? null,
        method: p.method || "",
        methodLabel: refunds.methodLabel(p.method),
        razorpayPaymentId: p.paymentId || "",
        status: p.status,
        minutes: p.minutes,
        packageLabel: p.packageLabel || "",
        whatHappened: p.refundReason || "",
        paidAt: p.createdAt,
        ringingAt: p.usedAt,
        acceptedAt: p.acceptedAt,
      }
    : null;

const rowView = (r) => ({
  ...refunds.requestView(r),
  rawStatus: r.status,
  user: userView(r.user),
  payment: paymentView(r.payment),
  reviewedByName: r.reviewedByName || "",
  reviewedVia: r.reviewedVia || "",
  razorpayRefundId: r.razorpayRefundId || "",
  refundError: r.refundError || "",
});

const PAYMENT_POPULATE = {
  path: "payment",
  populate: { path: "session", select: "usedSeconds extendedSeconds minutes" },
};

// ---- shared by the admin panel and the in-app admin screen ----
const statsData = async () => {
  const rows = await ConsultantRefundRequest.aggregate([
    { $group: { _id: "$status", count: { $sum: 1 }, amount: { $sum: "$amount" } } },
  ]);
  const out = Object.fromEntries(STATUSES.map((s) => [s, { count: 0, amount: 0 }]));
  for (const r of rows) {
    if (!out[r._id]) continue;
    out[r._id].count += r.count;
    out[r._id].amount += toRupees(r.amount);
  }
  return out;
};

// null = bad status
const listData = async (query = {}) => {
  const status = String(query.status || "pending");
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  if (status !== "all" && !STATUSES.includes(status)) return null;
  const filter = status === "all" ? {} : { status };
  if (["refund", "review"].includes(query.kind)) filter.kind = query.kind;
  const [items, total] = await Promise.all([
    ConsultantRefundRequest.find(filter)
      .populate("user", "fullName phoneNumber profilePicture")
      .populate(PAYMENT_POPULATE)
      .sort({ createdAt: status === "pending" ? 1 : -1 }) // oldest waiting first
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ConsultantRefundRequest.countDocuments(filter),
  ]);
  return { items: items.map(rowView), page, limit, total, pages: Math.ceil(total / limit) };
};

// null = not found
const detailData = async (id) => {
  if (!isId(id)) return null;
  const r = await ConsultantRefundRequest.findById(id)
    .populate("user", "fullName phoneNumber profilePicture")
    .populate(PAYMENT_POPULATE)
    .lean();
  if (!r) return null;
  const userId = r.user?._id || r.user;
  const others = await ConsultantRefundRequest.find({ user: userId, _id: { $ne: r._id } })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();
  return {
    ...rowView(r),
    otherRequestsByUser: others.length,
    // the user's earlier requests, so the admin can spot repeat claims
    history: others.map((o) => ({
      id: String(o._id),
      kind: o.kind,
      amount: toRupees(o.amount),
      approvedAmount: toRupees(o.approvedAmount),
      status: o.status,
      createdAt: o.createdAt,
    })),
  };
};

// accept / reject. Throws RefundError. Returns { r, action, message }
const decide = async ({ id, body = {}, admin, via }) => {
  if (!isId(id)) throw new refunds.RefundError(404, "Not found");
  const action = body.action;
  if (!["approve", "reject"].includes(action))
    throw new refunds.RefundError(400, "Choose accept or reject");
  const r =
    action === "approve"
      ? await refunds.approveRequest({
          requestId: id,
          admin,
          note: body.note,
          amount: body.amount, // review only (₹)
          via,
        })
      : await refunds.rejectRequest({ requestId: id, admin, note: body.note, via });
  const back = toRupees(r.approvedAmount || r.amount);
  const message =
    r.status === "refunded"
      ? `₹${back} refund sent to the user's ${refunds.methodLabel(r.method)}`
      : r.status === "refund_failed"
        ? `Refund failed: ${r.refundError}. You can try again or reject.`
        : "Rejected. No money is sent. The user sees your reason.";
  return { r, action, message };
};

// GET /consultant-refunds/stats
const getRefundStats = asyncHandler(async (req, res) => successResponse(res, await statsData()));

// GET /consultant-refunds?status=pending&kind=review&page=1&limit=20
const listRefundRequests = asyncHandler(async (req, res) => {
  const out = await listData(req.query);
  if (!out) return errorResponse(res, "Invalid status", 400);
  return successResponse(res, out);
});

// GET /consultant-refunds/:id — request + call + the user's earlier requests
const getRefundRequestDetail = asyncHandler(async (req, res) => {
  const out = await detailData(req.params.id);
  if (!out) return errorResponse(res, "Not found", 404);
  return successResponse(res, out);
});

// PUT /consultant-refunds/:id/review   body: { action: "approve" | "reject", note, amount? }
const reviewRefundRequest = asyncHandler(async (req, res) => {
  try {
    const { r, action, message } = await decide({
      id: req.params.id,
      body: req.body,
      admin: req.admin,
      via: "panel",
    });
    await logAction(req, {
      action: action === "approve" ? "refund.approve" : "refund.reject",
      targetType: "ConsultantRefundRequest",
      targetId: r._id,
      description: `${action === "approve" ? "Accepted" : "Rejected"} Employment call ${r.kind === "review" ? "review" : "refund"} of ₹${toRupees(r.approvedAmount || r.amount)} → ${r.status}`,
      meta: {
        kind: r.kind || "refund",
        amount: toRupees(r.approvedAmount || r.amount),
        status: r.status,
        note: r.adminNote,
        razorpayRefundId: r.razorpayRefundId || "",
        refundError: r.refundError || "",
      },
    });
    return successResponse(res, { status: r.status, refundError: r.refundError || "" }, message);
  } catch (e) {
    if (e instanceof refunds.RefundError) return errorResponse(res, e.message, e.status);
    throw e;
  }
});

module.exports = {
  statsData,
  listData,
  detailData,
  decide,
  getRefundStats,
  listRefundRequests,
  getRefundRequestDetail,
  reviewRefundRequest,
};
