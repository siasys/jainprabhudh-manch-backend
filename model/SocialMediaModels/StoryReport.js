// models/SocialMediaModels/StoryReport.js
const mongoose = require('mongoose');

const storyReportSchema = new mongoose.Schema({
  storyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Story',
    required: true
  },
  reportType:{
    type: String
  },
  reportedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  reason: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['Pending', 'Reviewed'],
    default: 'Pending'
  }
}, { timestamps: true });

// 2.2.5 indexes (31 Dec): story row hides stories I reported; delete story removes its reports.
storyReportSchema.index({ reportedBy: 1, storyId: 1 }, { name: "reportedBy_1_storyId_1" });
storyReportSchema.index({ storyId: 1 }, { name: "storyId_1" });

module.exports = mongoose.model('StoryReport', storyReportSchema);
