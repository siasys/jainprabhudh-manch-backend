// Personal score for one post, 0..~1. Every part is scaled to 0..1 first, so no
// single part (like freshness in the old feed) can drown out the others.

const HOUR_MS = 60 * 60 * 1000;

const WEIGHTS = {
  minis: { interest: 0.35, creator: 0.15, quality: 0.35, fresh: 0.15, tauHours: 96 },
  home: { interest: 0.25, creator: 0.3, quality: 0.25, fresh: 0.2, tauHours: 36 },
};

const JITTER = 0.05; // small randomness so equal posts don't always come in the same order

// Interest scores run 0..50; 5 already means a clear interest.
const saturate = (x) => (x > 0 ? x / (x + 5) : 0);

/**
 * Per-user lookup tables built once per request.
 * @param {object|null} interestDoc UserInterest (lean)
 * @param {Set<string>} following creator ids the user follows
 */
const buildUserContext = (interestDoc, following) => {
  const tagScore = new Map();
  const topicScore = new Map();
  const creatorScore = new Map();
  for (const h of interestDoc?.hashtags || []) {
    if (h?.name) tagScore.set(String(h.name).toLowerCase(), Number(h.score) || 0);
  }
  for (const t of interestDoc?.topics || []) {
    if (t?.name) topicScore.set(t.name, Number(t.score) || 0);
  }
  for (const c of interestDoc?.creators || []) {
    if (c?.user) creatorScore.set(String(c.user), Number(c.score) || 0);
  }
  return {
    tagScore,
    topicScore,
    creatorScore,
    following: following || new Set(),
    signalCount: Number(interestDoc?.signalCount) || 0,
  };
};

const interestOf = (post, ctx) => {
  let topic = 0;
  for (const t of post.topics) topic = Math.max(topic, saturate(ctx.topicScore.get(t)));
  let tag = 0;
  for (const t of post.tags) tag = Math.max(tag, saturate(ctx.tagScore.get(t)));
  return 0.6 * topic + 0.4 * tag;
};

const creatorOf = (post, ctx) =>
  Math.min(
    1,
    saturate(ctx.creatorScore.get(post.creator)) +
      (ctx.following.has(post.creator) ? 0.5 : 0),
  );

const scorePost = (post, ctx, surface, now, random = Math.random) => {
  const w = WEIGHTS[surface] || WEIGHTS.minis;
  const ageHours = Math.max(0, (now - post.createdAt) / HOUR_MS);
  const fresh = Math.exp(-ageHours / w.tauHours);
  return (
    w.interest * interestOf(post, ctx) +
    w.creator * creatorOf(post, ctx) +
    w.quality * post.quality +
    w.fresh * fresh +
    (random() - 0.5) * 2 * JITTER
  );
};

module.exports = {
  WEIGHTS,
  buildUserContext,
  scorePost,
  interestOf,
  creatorOf,
  saturate,
};
