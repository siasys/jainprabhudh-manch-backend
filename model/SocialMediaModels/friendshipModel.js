const mongoose = require('mongoose');

// Friendship Schema
const friendshipSchema = new mongoose.Schema(
  {
    follower: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    following: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    followStatus: {
      type: String,
      enum: ['follow', 'following', 'unfollow','pending'],
      default: 'follow',
    },
  },
  {
    timestamps: true,
  }
);

// 2.2.6 (database speed): this collection had no index, so every
// "does A follow B", followers list, following list and feed check read the
// whole collection. Not unique on purpose: old duplicate rows must not stop
// the server from starting.
friendshipSchema.index({ follower: 1, following: 1 }, { name: 'perf_follower_following' });
friendshipSchema.index({ following: 1, followStatus: 1 }, { name: 'perf_following_status' });
friendshipSchema.index({ follower: 1, followStatus: 1 }, { name: 'perf_follower_status' });

module.exports = mongoose.model('Friendship', friendshipSchema);
