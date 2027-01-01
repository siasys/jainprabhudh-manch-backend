// Mini games: points, levels and result validation (pure, no database).
// Mirrors the app's src/screen/auth/Games/lib/ranks.js. The server always
// recomputes points itself, so a changed app cannot award more.

// 2.2.8: 500 levels in each game; the Jain Gyan quiz has 100 levels of 10
// questions (score up to 150 = 10 x (10 + 5 speed)).
const quiz = require("./jainGyanCheck");
const GAMES = {
  inkslash: { maxLevel: 500, maxScore: 400 },
  starlink: { maxLevel: 500, maxScore: 300 },
  pulse: { maxLevel: 500, maxScore: 400 },
  chroma: { maxLevel: 500, maxScore: 500 },
  xox: { maxLevel: 500, maxScore: 30 },
  jaingyan: { maxLevel: 100, maxScore: 150 },
  // 31 Dec 2026: Number Path (the "Zip" game) and Arrow Exit (the "Arrow
  // Escape" game). Starlink Trail left the app's hub but stays here, so its
  // saved results, points and leaderboard rows keep counting.
  zip: { maxLevel: 500, maxScore: 300 },
  arrow: { maxLevel: 500, maxScore: 300 },
};

// Jain Gyan counts 3x and its win bonus is doubled, so it earns the most.
const POINT_SCALE = { inkslash: 1, starlink: 1, pulse: 1, chroma: 0.2, xox: 1, jaingyan: 3, zip: 1, arrow: 1 };
const MAX_POINTS_SCORE = 400;
const MAX_POINTS_BY_GAME = { jaingyan: 450 };
const WIN_BONUS_PER_LEVEL = 10;
const WIN_BONUS_SCALE = { jaingyan: 2 };
const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const FUTURE_SLACK_MS = 10 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;

/** Levels 1-10: 10 per level; then +20 per band (50 levels, 10 in the quiz). */
function winBonusFor(game, level) {
  const max = (GAMES[game] && GAMES[game].maxLevel) || 500;
  const l = Math.max(1, Math.min(max, Math.floor(Number(level) || 1)));
  const bandSize = Math.max(1, Math.round(max / 10));
  const band = Math.min(10, Math.ceil(l / bandSize));
  return (WIN_BONUS_PER_LEVEL * Math.min(l, 10) + 20 * (band - 1)) * (WIN_BONUS_SCALE[game] || 1);
}

function pointsFor(r) {
  if (!r || r.practice) return 0;
  const scale = POINT_SCALE[r.game] ?? 1;
  const raw = Math.floor((Number(r.score) || 0) * scale);
  const score = Math.max(0, Math.min(MAX_POINTS_BY_GAME[r.game] ?? MAX_POINTS_SCORE, raw));
  return score + (r.won ? winBonusFor(r.game, r.level) : 0);
}

const pointsForLevel = (n) => 25 * n * (n - 1);
function levelFromPoints(points) {
  const p = Math.max(0, Number(points) || 0);
  let n = Math.floor((1 + Math.sqrt(1 + (4 * p) / 25)) / 2);
  while (pointsForLevel(n + 1) <= p) n++;
  while (n > 1 && pointsForLevel(n) > p) n--;
  return Math.max(1, n);
}

const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
/** Week starting Monday, Indian time, e.g. "2026-12-14". */
function weekKeyOf(ms) {
  const d = new Date(ms + IST_OFFSET_MS); // read UTC fields as IST
  const day = (d.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  return `${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}`;
}

/**
 * Checks one result from the app. Returns {ok: true, value} with a clean
 * copy, or {ok: false, reason}.
 */
function validateResult(r, now = Date.now(), { quizKey } = {}) {
  if (!r || typeof r !== "object") return { ok: false, reason: "not an object" };
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!id || id.length > 64) return { ok: false, reason: "bad id" };
  const spec = GAMES[r.game];
  if (!spec) return { ok: false, reason: "unknown game" };
  const level = Number(r.level);
  if (!Number.isInteger(level) || level < 1 || level > spec.maxLevel) return { ok: false, reason: "bad level" };
  const score = Number(r.score);
  if (!Number.isFinite(score) || score < 0 || score > spec.maxScore) return { ok: false, reason: "bad score" };
  const playedAt = Number(r.playedAt);
  if (!Number.isFinite(playedAt) || playedAt > now + FUTURE_SLACK_MS || playedAt < now - MAX_AGE_MS) {
    return { ok: false, reason: "bad time" };
  }
  if (r.practice) return { ok: false, reason: "practice" };
  let won = r.won === true;
  const difficulty = typeof r.difficulty === "string" ? r.difficulty.slice(0, 32) : "";
  const value = { id, game: r.game, level, score: Math.floor(score), won, difficulty, playedAt };
  // 2.2.8 Jain Gyan: score, win and topics come from the server's own check
  if (r.game === "jaingyan") {
    const q = quiz.rescoreQuiz({ level, answers: r.answers, lang: r.lang }, quizKey === undefined ? quiz.loadKey() : quizKey);
    if (!q.ok) return { ok: false, reason: q.reason, retry: !!q.retry };
    value.score = q.value.score;
    value.won = q.value.won;
    value.correct = q.value.correct;
    value.topics = q.value.topics;
    value.lang = q.value.lang;
    value.difficulty = `L${level}`;
  }
  value.points = pointsFor(value);
  return { ok: true, value };
}

/**
 * Applies accepted results to a plain profile object (in place) and returns
 * it. profile: {points, weekPoints, weekKey, gamesPlayed, wins, losses, perGame}
 */
function applyToProfile(profile, results, now = Date.now()) {
  const p = profile;
  const wk = weekKeyOf(now);
  if (p.weekKey !== wk) {
    p.weekKey = wk;
    p.weekPoints = 0;
    p.weekPlayed = 0;
  }
  p.perGame = p.perGame || {};
  for (const r of results) {
    const thisWeek = weekKeyOf(r.playedAt) === wk;
    p.points = (p.points || 0) + r.points;
    if (thisWeek) p.weekPoints = (p.weekPoints || 0) + r.points;
    p.gamesPlayed = (p.gamesPlayed || 0) + 1;
    // 2.2.8: games played this week, for "most active players"
    if (thisWeek) p.weekPlayed = (p.weekPlayed || 0) + 1;
    if (r.won) p.wins = (p.wins || 0) + 1;
    else p.losses = (p.losses || 0) + 1;
    const g = p.perGame[r.game] || { unlockedLevel: 1, best: {}, played: 0, wins: 0 };
    g.played = (g.played || 0) + 1;
    // 2.2.8: points per game, for the per-game leaderboard
    g.points = (g.points || 0) + r.points;
    if (g.weekKey !== wk) {
      g.weekKey = wk;
      g.weekPoints = 0;
      g.weekPlayed = 0;
    }
    if (thisWeek) {
      g.weekPoints = (g.weekPoints || 0) + r.points;
      g.weekPlayed = (g.weekPlayed || 0) + 1;
    }
    if (r.topics) g.topics = quiz.mergeTopics(g.topics, r.topics);
    if (r.won) {
      g.wins = (g.wins || 0) + 1;
      g.unlockedLevel = Math.max(g.unlockedLevel || 1, Math.min(GAMES[r.game].maxLevel, r.level + 1));
    }
    g.best = g.best || {};
    if (r.difficulty && r.score > (g.best[r.difficulty] || 0)) g.best[r.difficulty] = r.score;
    p.perGame[r.game] = g;
  }
  return p;
}

module.exports = {
  GAMES,
  POINT_SCALE,
  winBonusFor,
  pointsFor,
  pointsForLevel,
  levelFromPoints,
  weekKeyOf,
  validateResult,
  applyToProfile,
};
