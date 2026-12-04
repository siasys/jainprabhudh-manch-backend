// model/Rojgar Modal/ConsultantModels.js
// NEW: Consultant module (Employment) ke saare models ek file me.
// Payment abhi band hai — har booking / session "free_test" ke saath save hota hai.
const mongoose = require("mongoose");
const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

// Model names "Rojgar..." rakhe hai taaki project ke kisi aur model se naam na takraye
const model = (name, schema) =>
  mongoose.models[name] || mongoose.model(name, schema);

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
    platformFee: { type: Number, default: 0 }, // NEW: 25% platform fee (customer deta hai)
    paymentStatus: { type: String, default: "free_test" },
    reminder: { type: Boolean, default: true },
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
      enum: ["pending", "accepted", "declined", "cancelled"],
      default: "pending",
    },
    // 10 min baad apne aap DB se hat jayega
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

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
};
