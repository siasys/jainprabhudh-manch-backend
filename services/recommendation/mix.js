// Builds one page of the feed from scored candidates:
//   - explore picks: random posts from different interests (quality-weighted),
//     so a new user sees a varied first page and the feed keeps discovering,
//   - exploit picks: the best personal scores,
//   - a trial spot for a fresh upload, for about half of users,
//   - variety rules: at most 2 posts per creator, never the same creator twice in
//     a row, never 3 in a row from the same topic.

const { NAMED_TOPICS } = require("./topics");

const TRIAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TRIAL_MAX_VIEWS = 200;
const MAX_PER_CREATOR = 2;

/**
 * Share of a page that is exploration: 100% for a brand-new user, 50% after
 * about 20 signals, 15% from about 100 signals on (never 0, so the feed doesn't
 * narrow down to one interest).
 */
const exploreShareFor = (signalCount) => {
  const s = Math.max(0, Number(signalCount) || 0);
  if (s < 20) return 1 - 0.5 * (s / 20);
  if (s < 100) return 0.5 - 0.35 * ((s - 20) / 80);
  return 0.15;
};

// Stable 32-bit hash (FNV-1a): the same user always gets the same trial decision.
const hash = (str) => {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
const inTrialGroup = (userId, postId) => hash(`${userId}:${postId}`) % 2 === 0;

const shuffle = (list, random) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const pickWeighted = (list, weightOf, random) => {
  let total = 0;
  for (const item of list) total += weightOf(item);
  let r = random() * total;
  for (let i = 0; i < list.length; i++) {
    r -= weightOf(list[i]);
    if (r <= 0) return i;
  }
  return list.length - 1;
};

const qualityWeight = (c) => 0.2 + c.post.quality;

/**
 * Explore picks: about 70% tagged posts, one per topic (topics the user hasn't
 * shown interest in yet come first, the big named topics before rare tags), and
 * about 30% untagged posts from different creators (most posts have no tags).
 */
const explorePicks = (candidates, n, ctx, random) => {
  if (n <= 0 || !candidates.length) return [];
  const byTopic = new Map();
  const untagged = [];
  for (const c of candidates) {
    const t = c.post.primaryTopic;
    if (!t) untagged.push(c);
    else if (byTopic.has(t)) byTopic.get(t).push(c);
    else byTopic.set(t, [c]);
  }

  const isNew = (t) => !(ctx.topicScore.get(t) > 0);
  const topics = [...byTopic.keys()];
  const topicOrder = [
    ...shuffle(topics.filter((t) => isNew(t) && NAMED_TOPICS.includes(t)), random),
    ...shuffle(topics.filter((t) => isNew(t) && !NAMED_TOPICS.includes(t)), random),
    ...shuffle(topics.filter((t) => !isNew(t)), random),
  ];

  const picks = [];
  const used = new Set();
  const creators = new Set();
  const take = (c) => {
    picks.push(c);
    used.add(c.post.id);
    creators.add(c.post.creator);
  };

  const nUntagged = n >= 3 ? Math.max(1, Math.round(n * 0.3)) : 0;
  const nTagged = n - nUntagged;

  for (const topic of topicOrder) {
    if (picks.length >= nTagged) break;
    const pool = byTopic
      .get(topic)
      .filter((c) => !used.has(c.post.id) && !creators.has(c.post.creator));
    if (pool.length) take(pool[pickWeighted(pool, qualityWeight, random)]);
  }

  // Untagged (and any shortfall), preferring creators not on the page yet.
  let rest = untagged.filter((c) => !used.has(c.post.id));
  const fill = (pool) => {
    while (picks.length < n && pool.length) {
      const fresh = pool.filter((c) => !creators.has(c.post.creator));
      const from = fresh.length ? fresh : pool;
      const c = from[pickWeighted(from, qualityWeight, random)];
      take(c);
      pool = pool.filter((x) => x !== c);
    }
  };
  fill(rest);
  if (picks.length < n) fill(candidates.filter((c) => !used.has(c.post.id)));
  // Shuffle so untagged picks aren't always at the bottom of the page.
  return shuffle(picks, random);
};

/** Place items in order while keeping the variety rules; pull replacements from backup. */
const diversify = (ordered, backup, limit) => {
  const out = [];
  const used = new Set();
  const perCreator = new Map();
  const queue = [...ordered];
  const spare = [...backup];

  const fits = (c, strict) => {
    if (used.has(c.post.id)) return false;
    if ((perCreator.get(c.post.creator) || 0) >= MAX_PER_CREATOR) return false;
    if (!strict) return true;
    const last = out[out.length - 1];
    if (last && last.post.creator === c.post.creator) return false;
    const t = c.post.primaryTopic;
    if (
      t &&
      out.length >= 2 &&
      out[out.length - 1].post.primaryTopic === t &&
      out[out.length - 2].post.primaryTopic === t
    ) {
      return false;
    }
    return true;
  };
  const takeFrom = (list, strict) => {
    const i = list.findIndex((c) => fits(c, strict));
    return i >= 0 ? list.splice(i, 1)[0] : null;
  };

  while (out.length < limit) {
    const item =
      takeFrom(queue, true) ||
      takeFrom(spare, true) ||
      takeFrom(queue, false) ||
      takeFrom(spare, false);
    if (!item) break;
    out.push(item);
    used.add(item.post.id);
    perCreator.set(item.post.creator, (perCreator.get(item.post.creator) || 0) + 1);
  }
  return out;
};

/**
 * @param {object} p
 * @param {Array<{post, score}>} p.scored   unseen candidates
 * @param {Array<{post, score}>} p.fallback already-seen posts to use only when unseen run out
 * @param {Array<{post, score}>} [p.pinned] posts that must lead the page (e.g. own new post)
 */
const buildPage = ({
  scored,
  fallback = [],
  pinned = [],
  limit,
  ctx,
  userId,
  now,
  random = Math.random,
}) => {
  const share = exploreShareFor(ctx.signalCount);
  const chosen = new Set(pinned.map((c) => c.post.id));

  // Trial spot: one fresh upload (under 24 h, under 200 views) for about half of users.
  let trial = null;
  const trialPool = scored.filter(
    (c) =>
      !chosen.has(c.post.id) &&
      now - c.post.createdAt < TRIAL_MAX_AGE_MS &&
      c.post.views < TRIAL_MAX_VIEWS &&
      inTrialGroup(userId, c.post.id),
  );
  if (trialPool.length) {
    trial = trialPool[Math.floor(random() * trialPool.length)];
    chosen.add(trial.post.id);
  }

  const slots = Math.max(0, limit - pinned.length - (trial ? 1 : 0));
  const nExplore = Math.min(slots, Math.round(slots * share));
  const explore = explorePicks(
    scored.filter((c) => !chosen.has(c.post.id)),
    nExplore,
    ctx,
    random,
  );
  explore.forEach((c) => chosen.add(c.post.id));

  const ranked = scored
    .filter((c) => !chosen.has(c.post.id))
    .sort((a, b) => b.score - a.score);

  // Mix explore and exploit evenly through the page.
  const queue = [];
  let e = 0;
  let x = 0;
  while (queue.length < slots && (e < explore.length || x < ranked.length)) {
    const exploreTurn =
      e < explore.length && (x >= ranked.length || e / (queue.length + 1) < share);
    queue.push(exploreTurn ? explore[e++] : ranked[x++]);
  }
  if (trial) {
    const at = Math.min(queue.length, 1 + Math.floor(random() * 3));
    queue.splice(at, 0, trial);
  }

  const spare = [...ranked.slice(x), ...fallback];
  return diversify([...pinned, ...queue], spare, limit);
};

module.exports = {
  buildPage,
  exploreShareFor,
  explorePicks,
  diversify,
  inTrialGroup,
};
