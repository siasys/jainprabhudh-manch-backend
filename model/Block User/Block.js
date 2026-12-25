const mongoose = require('mongoose');

const blockSchema = new mongoose.Schema({
  blocker: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  blocked: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

// 2.2.6 (database speed): block checks run on feed, notifications and
// chat ({blocker} / {blocked} / $or of both); there was no index at all.
blockSchema.index({ blocker: 1, blocked: 1 }, { name: 'perf_blocker_blocked' });
blockSchema.index({ blocked: 1 }, { name: 'perf_blocked' });

module.exports = mongoose.model('Block', blockSchema);
