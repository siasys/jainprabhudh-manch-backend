// model/Rojgar Modal/ConsultantRefundModel.js
// NEW (25 Dec 2026): refund requests for Employment consultant calls. No wallet.
//
//   user asks  ->  admin accepts or rejects  ->  accepted money goes back to the
//   ORIGINAL payment mode (the same UPI / card / net banking, by Razorpay refund).
//
// kind "refund": a paid call (or extension) that never connected. Full amount.
// kind "review": a call that connected and then dropped. The admin picks the amount.
// One request per payment, ever. Only this new collection; no other collection changes.

const mongoose = require("mongoose");
const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const model = (name, schema) =>
  mongoose.models[name] || mongoose.model(name, schema);

// call never connected
const REFUND_REASONS = [
  "consultant_cancelled",
  "consultant_no_show",
  "technical_issue",
  "other",
];
// call connected, then went wrong
const REVIEW_REASONS = [
  "call_dropped",
  "consultant_left",
  "poor_quality",
  "other",
];

const STATUSES = [
  "pending", // waiting for admin
  "processing", // admin accepted, Razorpay refund being created
  "refunded", // Razorpay refund created (money on its way to the original mode)
  "refund_failed", // Razorpay refused — admin can try again or reject
  "rejected", // admin said no (note tells the user why)
];

const refundRequestSchema = new Schema(
  {
    user: { type: ObjectId, ref: "User", required: true, index: true },
    payment: {
      type: ObjectId,
      ref: "RojgarConsultantPayment",
      required: true,
      unique: true, // one request per payment, ever
    },
    consultant: { type: ObjectId, ref: "RojgarConsultant", default: null },
    consultantName: { type: String, default: "" },
    kind: { type: String, enum: ["refund", "review"], default: "refund", index: true },
    amount: { type: Number, required: true, min: 1 }, // paise: what was paid
    method: { type: String, default: "" }, // original payment mode (upi, card, netbanking …)
    reason: {
      type: String,
      enum: [...new Set([...REFUND_REASONS, ...REVIEW_REASONS])],
      required: true,
    },
    details: { type: String, maxlength: 500, required: true },
    status: { type: String, enum: STATUSES, default: "pending", index: true },
    adminNote: { type: String, maxlength: 500, default: "" },
    reviewedBy: { type: ObjectId, default: null }, // AdminUser (panel) or User (app)
    reviewedByName: { type: String, default: "" },
    reviewedVia: { type: String, enum: ["panel", "app", ""], default: "" },
    reviewedAt: { type: Date, default: null },
    approvedAmount: { type: Number, default: 0 }, // paise: what the admin gave back
    razorpayRefundId: { type: String, default: "" },
    refundError: { type: String, default: "" },
    refundedAt: { type: Date, default: null }, // Razorpay refund created
    // Razorpay's own refund state: "pending" -> "processed" (sent to the bank) or "failed"
    gatewayStatus: { type: String, default: "" },
    processedAt: { type: Date, default: null },
    bankReference: { type: String, default: "" }, // ARN / RRN / UTR the user can give their bank
    checkedAt: { type: Date, default: null }, // last time we asked Razorpay
  },
  { timestamps: true },
);
refundRequestSchema.index({ status: 1, createdAt: -1 });

module.exports = {
  REFUND_REASONS,
  REVIEW_REASONS,
  STATUSES,
  ConsultantRefundRequest: model(
    "RojgarConsultantRefundRequest",
    refundRequestSchema,
  ),
};
