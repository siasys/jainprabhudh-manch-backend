const mongoose = require('mongoose');

const storySchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  sanghId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "HierarchicalSangh",
  },
  isSanghStory: {
    type: Boolean,
    default: false,
  },

  media: [
    {
      url: {
        type: String,
        required: function () {
          return this.type !== "text"; // ✅ text stories ke liye url optional
        },
      },
      type: { type: String, enum: ["image", "video", "text"], required: true },
      // ✅ NEW (2.2.0, items 30/45): smaller photo copies (may be missing)
      small: { type: String },
      medium: { type: String },
      large: { type: String },
      // ✅ NEW (2.2.6): first-frame picture of a video story (made by the
      // upload middleware). Profile Story tab / highlights show it.
      thumbnail: { type: String },
      text: { type: String, default: "" },
      textStyle: {
        x: { type: Number, default: 0.5 },
        y: { type: Number, default: 0.5 },
        color: { type: String, default: "#ffffff" },
        fontFamily: { type: String, default: "System" },
        fontSize: { type: Number, default: 16 },
        // ✅ Gradient colors for text-only stories
        gradientColors: { type: [String], default: [] },
        gradientId: { type: String, default: "" },
        backgroundColor: { type: String, default: "" }, // fallback
      },
      mentionUsers: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
      ],
      // ✅ NEW: caption shown under the story
      caption: { type: String, default: "", maxlength: 500 },
      // ✅ NEW: post / mini that was shared to this story (tap -> opens it)
      sharedPost: { type: mongoose.Schema.Types.ObjectId, ref: "Post", default: null },
      // ✅ NEW: story privacy — public / followers / close_friends / only
      visibility: {
        type: String,
        enum: ["public", "followers", "close_friends", "only"],
        default: "public",
      },
      allowedUsers: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
      ],
      views: [
        {
          userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
          viewedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      likes: [
        {
          userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
          likedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      comments: [
        {
          userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
          },
          text: {
            type: String,
            required: true,
            trim: true,
          },
          createdAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      isDeleted: { type: Boolean, default: false },
      deletedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "AdminUser",
        default: null,
      },
      deletedAt: { type: Date, default: null },
      deleteReason: { type: String, default: "" },
      createdAt: {
        type: Date,
        default: Date.now,
      },
      status: {
        type: String,
        enum: ["Pending", "Reviewed", "Resolved", "Rejected"],
        default: "Pending",
      },

      // ── Admin review fields ──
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
      assignedTo: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "AdminUser",
        default: null,
      },
    },
  ],

  createdAt: {
    type: Date,
    default: Date.now,
  },
  // ✅ NEW (2.2.0, item 37): true while the story is in at least one
  // highlight. The cleanup job never deletes these.
  isHighlighted: {
    type: Boolean,
    default: false,
  },
});

// ✅ NEW (2.2.0): story ring / archive queries filter by owner + date
storySchema.index({ userId: 1, createdAt: -1 });
storySchema.index({ createdAt: 1 });

module.exports = mongoose.model('Story', storySchema);