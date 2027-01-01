// models/UserInterest.js
// What a user is interested in, learned from what they watch, like, skip, comment
// on, share, save and follow. Written through utils/interest.js, which keeps every
// score between 0 and 50 and lets old interests fade.
const mongoose = require('mongoose');

const userInterestSchema = new mongoose.Schema({
  user: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true,
    index: true // fast lookup for feed ranking
  },
  hashtags: [
    {
      name: { type: String, lowercase: true, trim: true },
      score: { type: Number, default: 1 }
    }
  ],
  // Broad interests (see services/recommendation/topics.js), e.g. "dharma", "comedy".
  topics: [
    {
      _id: false,
      name: { type: String, trim: true },
      score: { type: Number, default: 0 }
    }
  ],
  // Creators whose posts the user engages with (or follows).
  creators: [
    {
      _id: false,
      user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      score: { type: Number, default: 0 }
    }
  ],
  // How many signals have been recorded; the feed explores less as this grows.
  signalCount: { type: Number, default: 0 },
  lastDecayAt: { type: Date, default: null },
  // Set by scripts/rescale-interest-scores.js once old scores are converted.
  rescaledAt: { type: Date }
}, { timestamps: true });

module.exports = mongoose.model('UserInterest', userInterestSchema);
