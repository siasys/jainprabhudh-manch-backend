// One row per (user, post): what the user has seen in Minis or Home and how it went.
// Used by the recommendation feed to hide recently watched Minis, to put already
// seen Home posts below new ones, and to learn from completions and skips.
const mongoose = require("mongoose");

const contentViewSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  post: { type: mongoose.Schema.Types.ObjectId, ref: "Post", required: true },
  surface: { type: String, enum: ["minis", "home"], default: "minis" },
  views: { type: Number, default: 0 },
  // Total seconds watched (videos) or on screen (other posts), across all views.
  watchSec: { type: Number, default: 0 },
  durationSec: { type: Number, default: 0 },
  completed: { type: Boolean, default: false }, // watched to the end at least once
  skipped: { type: Boolean, default: false }, // the latest view was a skip
  lastSeenAt: { type: Date, default: Date.now },
});

contentViewSchema.index({ user: 1, post: 1 }, { unique: true });
contentViewSchema.index({ user: 1, lastSeenAt: -1 });
// Old views are dropped after 90 days so the collection stays small.
contentViewSchema.index(
  { lastSeenAt: 1 },
  { expireAfterSeconds: 90 * 24 * 60 * 60 },
);

module.exports = mongoose.model("ContentView", contentViewSchema);
