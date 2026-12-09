// Learns what a user likes, for the recommendation feed (Minis + Home).
//
// Every user action becomes a signal with a weight (see WEIGHTS). A signal raises
// or lowers the user's score for the post's hashtags, its topics (see
// services/recommendation/topics.js) and its creator. Scores:
//   - stay between 0 and 50 (the old code let them grow without limit),
//   - fade by 3% a day, applied when the next signal arrives,
//   - keep only the strongest 200 hashtags, 50 topics and 100 creators.
//
// One read and one write per call, even for a batch of signals. The write replaces
// the arrays with $set, so two requests at the same moment can't throw a version
// error; the later one wins, which at worst drops one tiny signal.

const UserInterest = require("../model/SocialMediaModels/UserInterest");
const {
  topicsForTags,
  usefulTags,
} = require("../services/recommendation/topics");

const MAX_SCORE = 50;
const DAILY_DECAY = 0.97;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIMITS = { hashtags: 200, topics: 50, creators: 100 };

const WEIGHTS = {
  complete: 2, // watched a video to the end (or it looped)
  half: 1, // watched at least half
  skip: -1, // swiped away within ~3 s
  like: 3,
  unlike: -3,
  comment: 3,
  share: 4,
  save: 4,
  unsave: -4,
  follow: 10, // creator only
  unfollow: -10, // creator only
};

const clamp = (n) => Math.max(0, Math.min(MAX_SCORE, n));
const round2 = (n) => Math.round(n * 100) / 100;

const toMap = (list, keyField) => {
  const map = new Map();
  for (const entry of list || []) {
    const raw = entry?.[keyField];
    if (raw == null || raw === "") continue;
    const key = String(raw);
    map.set(key, clamp((map.get(key) || 0) + (Number(entry.score) || 0)));
  }
  return map;
};

const fromMap = (map, keyField, limit) =>
  [...map.entries()]
    .filter(([, score]) => score >= 0.05)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, score]) => ({ [keyField]: key, score: round2(score) }));

// A negative signal only lowers an interest that exists; it never adds one.
const bump = (map, key, weight) => {
  if (!key || !weight) return;
  if (weight < 0 && !map.has(key)) return;
  map.set(key, clamp((map.get(key) || 0) + weight));
};

/**
 * Apply several signals for one user in one read + one write.
 * @param {string} userId
 * @param {Array<{hashtags?: string[], creatorId?: string, weight: number, creatorWeight?: number}>} signals
 */
const applySignals = async (userId, signals = []) => {
  if (!userId) return;
  const useful = (signals || []).filter((s) => s && Number(s.weight));
  if (!useful.length) return;

  const doc = await UserInterest.findOne({ user: userId }).lean();
  const now = new Date();

  const hashtags = toMap(doc?.hashtags, "name");
  const topics = toMap(doc?.topics, "name");
  const creators = toMap(doc?.creators, "user");

  // Fade old interests: 3% per day since the last signal.
  const last = doc ? doc.lastDecayAt || doc.updatedAt : null;
  if (last) {
    const days = (now - new Date(last)) / DAY_MS;
    if (days > 0.01) {
      const factor = Math.pow(DAILY_DECAY, days);
      for (const map of [hashtags, topics, creators]) {
        for (const [key, score] of map) map.set(key, score * factor);
      }
    }
  }

  for (const signal of useful) {
    const weight = Number(signal.weight);
    const tags = usefulTags(signal.hashtags || []);
    for (const tag of tags) bump(hashtags, tag, weight);
    for (const topic of topicsForTags(tags)) bump(topics, topic, weight);
    if (signal.creatorId) {
      bump(
        creators,
        String(signal.creatorId),
        signal.creatorWeight != null ? Number(signal.creatorWeight) : weight,
      );
    }
  }

  await UserInterest.updateOne(
    { user: userId },
    {
      $set: {
        hashtags: fromMap(hashtags, "name", LIMITS.hashtags),
        topics: fromMap(topics, "name", LIMITS.topics),
        creators: fromMap(creators, "user", LIMITS.creators),
        lastDecayAt: now,
      },
      $inc: { signalCount: useful.length },
    },
    { upsert: true },
  );
};

const applySignal = (userId, signal) => applySignals(userId, [signal]);

/**
 * Fire-and-forget version for request handlers: never throws and never delays
 * the response, so a failure here can't break liking, sharing, saving etc.
 */
const recordSignal = (userId, signal) => {
  applySignal(userId, signal).catch((err) =>
    console.error("interest signal failed:", err.message),
  );
};

module.exports = {
  applySignals,
  applySignal,
  recordSignal,
  WEIGHTS,
  MAX_SCORE,
};
