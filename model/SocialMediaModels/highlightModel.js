// Story highlights (Jaintva 2.2.0, plan item 37).
// A highlight keeps a list of the owner's stories on their profile. Stories in
// a highlight are not deleted by jobs/storyCleanupJob.js.
const mongoose = require("mongoose");

const highlightSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 30,
      default: "Highlights",
    },
    cover: {
      type: String,
      default: null,
    },
    stories: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Story",
      },
    ],
  },
  { timestamps: true },
);

highlightSchema.index({ user: 1, createdAt: -1 });
highlightSchema.index({ stories: 1 });

module.exports =
  mongoose.models.Highlight || mongoose.model("Highlight", highlightSchema);
