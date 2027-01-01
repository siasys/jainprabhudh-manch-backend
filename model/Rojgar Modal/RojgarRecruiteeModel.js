const mongoose = require('mongoose');

const RojgarRecruiteeSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    jainAadhar: {
      type: String,
    },
    jobType: {
      type: String,
      default: 'recruitee',
    },
    candidateName: {
      type: String,
    },
    education: {
      type: String,
    },
    field: {
      type: String,
    },
    experience: {
      type: String,
    },
    gender: {
      type: String,
    },
    candidateResume:{
      type: String,
    },
  },
  { timestamps: true }
);

// 2.2.5 indexes (31 Dec): load one person's recruitee profile.
RojgarRecruiteeSchema.index({ user: 1 }, { name: "user_1" });

const RojgarRecruitee = mongoose.model('RojgarRecruitee', RojgarRecruiteeSchema);

module.exports = RojgarRecruitee;
