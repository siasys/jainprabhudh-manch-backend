// model/Rojgar Modal/ConsultantModels.js
// NEW: Consultant module (Employment) ke saare models ek file me.
// Video call ab Razorpay se paid hai (ConsultantPayment). Purane record "free_test" hi rehte hai.

const mongoose = require("mongoose");
const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

// Model names "Rojgar..." rakhe hai taaki project ke kisi aur model se naam na takraye
const model = (name, schema) =>
  mongoose.models[name] || mongoose.model(name, schema);

// ---------- NEW: Bank details (payout) — account number encrypted, list / profile me kabhi nahi jata ----------
const bankSchema = new Schema(
  {
    holderName: { type: String, trim: true, maxlength: 80, default: "" },
    bankName: { type: String, trim: true, maxlength: 80, default: "" },
    ifsc: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 11,
      default: "",
    },
    accountLast4: { type: String, maxlength: 4, default: "" }, // sirf dikhane ke liye (XXXX1234)
    accountEnc: { type: String, default: "" }, // AES-256-GCM (BANK_DETAILS_SECRET)
    updatedAt: { type: Date, default: null },
  },
  { _id: false },
);

// ---------- Consultant card (ek user = ek card) ----------
const consultantSchema = new Schema(
  {
    user: { type: ObjectId, ref: "User", required: true, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    role: { type: String, required: true, trim: true, maxlength: 80 },
    category: { type: String, trim: true, maxlength: 40, default: "Career" },
    experience: { type: Number, min: 1, max: 60, required: true },
    languages: [{ type: String, maxlength: 30 }],
    tags: [{ type: String, maxlength: 40 }],
    bio: { type: String, maxlength: 1000, default: "" },
    online: { type: Boolean, default: true },
    responseTime: { type: String, maxlength: 20, default: "10 min" },
    rateMultiplier: { type: Number, enum: [1, 1.2, 1.4], default: 1 },
    // NEW: consultant ka apna rate (₹ per minute). 0 = purana rateMultiplier wala price
    callPrice: { type: Number, min: 0, max: 10000, default: 0 },
    // NEW: har call time ka alag price (consultant khud bharta hai). Khaali = purana callPrice / multiplier
    packagePrices: [
      {
        _id: false,
        packageId: { type: String, required: true },
        price: { type: Number, min: 1, max: 100000, required: true },
      },
    ],
    tone: { type: String, maxlength: 20, default: "rose" },
    // Admin verify karega
    verified: { type: Boolean, default: false },
    active: { type: Boolean, default: true, index: true },
    ratingAvg: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    completedCalls: { type: Number, default: 0 },
    // NEW: payout ke liye bank details — select:false (public list me nahi aate)
    bankDetails: { type: bankSchema, select: false, default: undefined },
  },
  { timestamps: true },
);

// ---------- Booking (book for later) ----------
const bookingSchema = new Schema(
  {
    consultant: {
      type: ObjectId,
      ref: "RojgarConsultant",
      required: true,
      index: true,
    },
    consultantUser: {
      type: ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    consultantName: { type: String, default: "" },
    user: { type: ObjectId, ref: "User", required: true, index: true },
    userName: { type: String, default: "" },
    dateKey: { type: String, required: true }, // YYYY-MM-DD
    time: { type: String, required: true }, // HH:mm
    packageId: { type: String, required: true },
    packageLabel: { type: String, default: "" },
    minutes: { type: Number, required: true },
    price: { type: Number, default: 0 }, // sirf dikhane ke liye (payment coming soon)
    platformFee: { type: Number, default: 0 }, // NEW: 25% platform fee (price ke andar se)
    paymentStatus: { type: String, default: "free_test" },
    reminder: { type: Boolean, default: true },
    // NEW (25 Dec): booked-call reminders — set once when sent, so each goes only once
    remindedHourAt: { type: Date, default: null }, // "starts in 1 hour"
    remindedSoonAt: { type: Date, default: null }, // "starts in 10 minutes"
    // NEW (31 Dec): call rescheduled after a missed / failed paid call — already paid, no new payment
    payment: { type: ObjectId, ref: "RojgarConsultantPayment", default: null },
    rescheduled: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["confirmed", "cancelled", "completed"],
      default: "confirmed",
    },
  },
  { timestamps: true },
);
// Ek consultant ka ek slot ek hi baar book ho
bookingSchema.index(
  { consultant: 1, dateKey: 1, time: 1 },
  { unique: true, partialFilterExpression: { status: "confirmed" } },
);

// ---------- Session (call / chat ka record) ----------
const sessionSchema = new Schema(
  {
    consultant: {
      type: ObjectId,
      ref: "RojgarConsultant",
      required: true,
      index: true,
    },
    consultantUser: { type: ObjectId, ref: "User", required: true },
    consultantName: { type: String, default: "" },
    user: { type: ObjectId, ref: "User", required: true, index: true },
    kind: { type: String, enum: ["call", "chat"], default: "call" },
    booking: { type: ObjectId, ref: "RojgarConsultantBooking", default: null },
    packageId: { type: String, default: "" },
    packageLabel: { type: String, default: "" },
    minutes: { type: Number, default: 0 }, // call = minutes, chat = days
    usedSeconds: { type: Number, default: 0 },
    extendedSeconds: { type: Number, default: 0 }, // NEW: call me badhaya gaya time
    reason: { type: String, default: "" },
    notes: { type: String, maxlength: 1000, default: "" },
    price: { type: Number, default: 0 },
    platformFee: { type: Number, default: 0 }, // NEW
    paymentStatus: { type: String, default: "free_test" },
    // NEW: Razorpay payment (paid call ka record)
    payment: { type: ObjectId, ref: "RojgarConsultantPayment", default: null },
    rating: { type: Number, min: 1, max: 5 },
  },
  { timestamps: true },
);

// ---------- Review (ek user ka ek consultant par ek review) ----------
const reviewSchema = new Schema(
  {
    consultant: {
      type: ObjectId,
      ref: "RojgarConsultant",
      required: true,
      index: true,
    },
    reviewer: { type: ObjectId, ref: "User", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, maxlength: 1000, default: "" },
  },
  { timestamps: true },
);
reviewSchema.index({ consultant: 1, reviewer: 1 }, { unique: true });

// ---------- Saved / favourite ----------
const favouriteSchema = new Schema(
  {
    user: { type: ObjectId, ref: "User", required: true, index: true },
    consultant: { type: ObjectId, ref: "RojgarConsultant", required: true },
  },
  { timestamps: true },
);
favouriteSchema.index({ user: 1, consultant: 1 }, { unique: true });

// ---------- Call request (customer ne call kiya, consultant ko "Join" dikhe) ----------
const callRequestSchema = new Schema(
  {
    consultant: { type: ObjectId, ref: "RojgarConsultant", required: true },
    consultantUser: {
      type: ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    from: { type: ObjectId, ref: "User", required: true },
    booking: { type: ObjectId, ref: "RojgarConsultantBooking", default: null },
    room: { type: String, required: true }, // ConsultantCall _id
    invite: { type: String, required: true, select: false }, // "<roomId>.<secret>"
    minutes: { type: Number, required: true },
    packageLabel: { type: String, default: "" },
    // NEW: consultant ke popup me dikhane ke liye (server khud nikalta hai)
    price: { type: Number, default: 0 },
    platformFee: { type: Number, default: 0 },
    status: {
      type: String,
      // NEW (31 Dec): "missed" = consultant did not answer in 2 minutes (paid call is kept for retry)
      enum: ["pending", "accepted", "declined", "cancelled", "missed"],
      default: "pending",
    },
    // 10 min baad apne aap DB se hat jayega
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

// ---------- NEW: Payment (Razorpay) — video call + call extension ----------
// Amount server khud nikalta hai. KEY_SECRET sirf backend .env me.
const paymentSchema = new Schema(
  {
    user: { type: ObjectId, ref: "User", required: true, index: true },
    consultant: { type: ObjectId, ref: "RojgarConsultant", required: true },
    consultantUser: { type: ObjectId, ref: "User", required: true },
    kind: { type: String, enum: ["call", "extension"], default: "call" },
    booking: { type: ObjectId, ref: "RojgarConsultantBooking", default: null },
    packageId: { type: String, default: "" },
    packageLabel: { type: String, default: "" },
    minutes: { type: Number, required: true },
    price: { type: Number, required: true }, // consultant ka price (customer yahi deta hai)
    platformFee: { type: Number, default: 0 }, // UPDATED: 25% — price ke andar se katta hai
    amount: { type: Number, required: true }, // customer ne diya (₹) = price
    consultantShare: { type: Number, default: 0 }, // NEW: consultant ko milega = price - 25%
    currency: { type: String, default: "INR" },
    orderId: { type: String, required: true, unique: true },
    paymentId: { type: String, default: "" },
    method: { type: String, default: "" },
    status: {
      type: String,
      enum: [
        "created", // order bana, pay nahi hua
        "paid", // verify ho gaya
        "used", // call / extension me lag gaya
        "refunding",
        "refunded",
        "refund_failed",
        "failed",
        // NEW (25 Dec, refund by request): call / extension nahi hua. Paisa platform ke paas,
        // consultant ko kabhi nahi milta. User refund maangta hai, admin accept / reject karta hai.
        "not_connected",
      ],
      default: "created",
      index: true,
    },
    room: { type: String, default: "" }, // ConsultantCall _id
    callRequest: { type: ObjectId, default: null, index: true },
    session: { type: ObjectId, ref: "RojgarConsultantSession", default: null },
    usedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null }, // call connect hui — ab refund nahi
    refundId: { type: String, default: "" },
    refundedAt: { type: Date, default: null },
    refundReason: { type: String, default: "" },
    refundError: { type: String, default: "" },
    // NEW (25 Dec, refund by request): naya app refund card dikhata hai — call fail ho to
    // user refund maangta hai (admin decide karta hai). Purana app / web (false) = pehle jaisa
    // seedha auto refund.
    refundByRequest: { type: Boolean, default: false },
    failedAt: { type: Date, default: null }, // call / extension kab fail hua (not_connected)
    // NEW (review): admin ne dropped call ka kuch paisa wapas diya (original payment mode me)
    reviewRefundAmount: { type: Number, default: undefined }, // ₹
    consultantShareBefore: { type: Number, default: undefined }, // ₹, review se pehle
    // NEW (31 Dec): call missed / failed before it connected — the payment is kept for the user.
    // retryAfter: from this time the user can call again without paying (10 min after the miss).
    // holdUntil: the kept payment is not auto refunded before this time (then the normal refund flow).
    keepOnMiss: { type: Boolean, default: false }, // new app: keep the payment instead of auto refund
    // free call for the unused minutes of a paid call that connected and then dropped
    // (amount 0, no Razorpay payment; points to the paid call)
    makeupOf: { type: ObjectId, ref: "RojgarConsultantPayment", default: null, index: true },
    retryAfter: { type: Date, default: null },
    holdUntil: { type: Date, default: null },
    // call log for the user (missed, failed, rescheduled …). Small, at most 30 items.
    events: [
      {
        _id: false,
        kind: { type: String, maxlength: 30 },
        at: { type: Date, default: Date.now },
        note: { type: String, maxlength: 160, default: "" },
      },
    ],
  },
  { timestamps: true },
);
paymentSchema.index({ room: 1, kind: 1 });
paymentSchema.index({ status: 1, updatedAt: 1 });

module.exports = {
  Consultant: model("RojgarConsultant", consultantSchema),
  ConsultantBooking: model("RojgarConsultantBooking", bookingSchema),
  ConsultantSession: model("RojgarConsultantSession", sessionSchema),
  ConsultantReview: model("RojgarConsultantReview", reviewSchema),
  ConsultantFavourite: model("RojgarConsultantFavourite", favouriteSchema),
  ConsultantCallRequest: model(
    "RojgarConsultantCallRequest",
    callRequestSchema,
  ),
  // NEW
  ConsultantPayment: model("RojgarConsultantPayment", paymentSchema),
};
