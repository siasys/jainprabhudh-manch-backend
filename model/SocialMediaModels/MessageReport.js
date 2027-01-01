// 2.2.7 (chat): one row per "Report" on a chat message.
// The app's long-press menu on a message the OTHER person sent offers Report;
// POST /api/messages/report/:messageId saves it here. One report per person
// per message (unique index). The message text is kept as a snapshot because
// the sender can still delete the message for everyone afterwards; the
// snapshot stays encrypted like the chat itself (decrypt() from messageModel).
const mongoose = require("mongoose");

const MESSAGE_REPORT_REASONS = [
  "spam",
  "harassment",
  "hate",
  "nudity",
  "scam",
  "violence",
  "other",
];

const messageReportSchema = new mongoose.Schema(
  {
    message: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Message",
      required: true,
      index: true,
    },
    reportedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // the person who SENT the reported message
    reportedUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    reason: { type: String, enum: MESSAGE_REPORT_REASONS, required: true },
    details: { type: String, default: "", maxlength: 500, trim: true },
    // snapshot of the message at report time (text stays encrypted)
    messageText: { type: String, default: "" },
    attachmentUrl: { type: String, default: null },
    messageCreatedAt: { type: Date, default: null },

    status: {
      type: String,
      enum: ["Pending", "Reviewed", "Resolved", "Rejected"],
      default: "Pending",
      index: true,
    },
    // admin review fields, same shape as the post Report model
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AdminUser",
      default: null,
    },
    reviewedAt: { type: Date, default: null },
    actionTaken: {
      type: String,
      enum: [
        "none",
        "ignored",
        "warned",
        "content_removed",
        "user_suspended",
      ],
      default: "none",
    },
    adminNote: { type: String, default: "" },
  },
  { timestamps: true },
);

messageReportSchema.index({ message: 1, reportedBy: 1 }, { unique: true });

module.exports = mongoose.model("MessageReport", messageReportSchema);
module.exports.MESSAGE_REPORT_REASONS = MESSAGE_REPORT_REASONS;
