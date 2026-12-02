// model/Rojgar Modal/RojgarReportModel.js
// NEW: Employment me Job / Freelancer service / Candidate profile / Consultant ki report.
// Ek user ek cheez ko ek hi baar report kar sakta hai (dobara karne par 409).
const mongoose = require("mongoose");
const { Schema } = mongoose;

const ENTITY_TYPES = ["job", "freelancer", "seeker", "consultant"];
const REASONS = [
  "fake",
  "spam",
  "inappropriate",
  "scam",
  "wrong_info",
  "other",
];
const STATUSES = ["pending", "reviewed", "action_taken", "dismissed"];

const rojgarReportSchema = new Schema(
  {
    entityType: { type: String, enum: ENTITY_TYPES, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    // Jiski post/profile report hui (admin ke liye)
    entityOwner: { type: Schema.Types.ObjectId, ref: "User", default: null },
    entityName: { type: String, maxlength: 200, default: "" },
    reporter: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    reason: { type: String, enum: REASONS, required: true },
    details: { type: String, maxlength: 500, default: "" },
    status: { type: String, enum: STATUSES, default: "pending", index: true },
    adminNote: { type: String, maxlength: 500, default: "" },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Ek user ek cheez ko ek hi baar report kare
rojgarReportSchema.index(
  { entityType: 1, entityId: 1, reporter: 1 },
  { unique: true },
);

const RojgarReport =
  mongoose.models.RojgarReport ||
  mongoose.model("RojgarReport", rojgarReportSchema);

module.exports = RojgarReport;
module.exports.ENTITY_TYPES = ENTITY_TYPES;
module.exports.REASONS = REASONS;
module.exports.STATUSES = STATUSES;
