// Jain Gyan quiz (2.2.8): the server re-checks every quiz answer, so a
// changed app cannot claim a higher score or a placement band it did not earn.
//
// The answer key data/jaingyan/answers.json is made by the app's
// scripts/exportJainGyan.js from the same question bank the app uses:
//   {version, count, key: {questionId: {a: right option, t: topic, L: level (0 = placement only), d: difficulty}}}
// Run that script again and deploy the file whenever the questions change.
//
// Scoring mirrors the app (src/screen/auth/Games/lib/jainGyanEngine.js):
//   right answer 10, + speed bonus up to 5 (5 within 4 s, 0 at 20 s),
//   - 3 when the hint was used (never below 0). Wrong, no answer, or faster
//   than 300 ms: 0. 7 or more right out of 10 wins the level.
const fs = require("fs");
const path = require("path");

const PER_LEVEL = 10;
const PASS_CORRECT = 7;
const QUESTION_MS = 20000;
const FAST_MS = 4000;
const SPEED_MAX = 5;
const BASE_POINTS = 10;
const HINT_COST = 3;
const MIN_ANSWER_MS = 300;
const MAX_MS = 10 * 60 * 1000; // practice/placement have no timer; anything above is junk
// 2.2.8: Marathi and Gujarati added to the quiz. Answers are checked by
// option key, so the language never changes the score.
const LANGS = ["en", "hi", "mr", "gu"];

const PLACEMENT_KNOWLEDGE = 8;
const PLACEMENT_REASONING = 4;
const PLACEMENT_RETAKE_MS = 30 * 24 * 3600 * 1000;
const BANDS = [
  { key: "beginner", level: 1 },
  { key: "learner", level: 21 },
  { key: "scholar", level: 51 },
  { key: "gyani", level: 81 },
];

const KEY_FILE = path.join(__dirname, "..", "data", "jaingyan", "answers.json");
let cached;
/** The answer key, or null when the file is missing or broken. */
function loadKey() {
  if (cached !== undefined) return cached;
  try {
    const raw = JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
    cached = raw && raw.key && typeof raw.key === "object" ? raw.key : null;
  } catch (e) {
    console.log("[games] Jain Gyan answer key not loaded:", e && e.message);
    cached = null;
  }
  return cached;
}

function speedBonus(ms) {
  if (ms <= FAST_MS) return SPEED_MAX;
  if (ms >= QUESTION_MS) return 0;
  return Math.round((SPEED_MAX * (QUESTION_MS - ms)) / (QUESTION_MS - FAST_MS));
}

function pointsForAnswer({ right, ms, hint }) {
  if (!right || ms < MIN_ANSWER_MS) return 0;
  return Math.max(0, BASE_POINTS + speedBonus(ms) - (hint ? HINT_COST : 0));
}

/** Cleans the answers list. Returns {ok, list} or {ok: false, reason}. */
function cleanAnswers(raw, count, maxMs) {
  if (!Array.isArray(raw) || raw.length !== count) return { ok: false, reason: "bad answers" };
  const seen = new Set();
  const list = [];
  for (const a of raw) {
    if (!a || typeof a !== "object") return { ok: false, reason: "bad answers" };
    const id = typeof a.id === "string" ? a.id : "";
    if (!id || id.length > 80 || seen.has(id)) return { ok: false, reason: "bad answers" };
    seen.add(id);
    const pick = a.pick == null ? null : typeof a.pick === "string" && a.pick.length <= 16 ? a.pick : undefined;
    if (pick === undefined) return { ok: false, reason: "bad answers" };
    const ms = Number(a.ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > maxMs) return { ok: false, reason: "bad answers" };
    list.push({ id, pick, ms: Math.round(ms), hint: a.hint === true });
  }
  return { ok: true, list };
}

/**
 * Re-scores one level-path result. r: {level, answers, lang}
 * Returns {ok: true, value: {score, correct, won, topics, lang}} or
 * {ok: false, reason, retry?} (retry: the server cannot check it now, keep it).
 */
function rescoreQuiz(r, key = loadKey()) {
  if (!key) return { ok: false, reason: "quiz check unavailable", retry: true };
  const c = cleanAnswers(r && r.answers, PER_LEVEL, QUESTION_MS + 2000);
  if (!c.ok) return c;
  let score = 0;
  let correct = 0;
  const topics = {};
  for (const a of c.list) {
    const k = key[a.id];
    if (!k) return { ok: false, reason: "unknown question" };
    if (k.L !== r.level) return { ok: false, reason: "question not in this level" };
    const right = a.pick != null && a.pick === k.a;
    // the timer ends at 20 s, so no answer can take longer
    const ms = Math.min(a.ms, QUESTION_MS);
    score += pointsForAnswer({ right, ms, hint: a.hint });
    if (right) correct += 1;
    const t = topics[k.t] || { right: 0, total: 0 };
    topics[k.t] = { right: t.right + (right ? 1 : 0), total: t.total + 1 };
  }
  const lang = LANGS.includes(r.lang) ? r.lang : "en";
  return { ok: true, value: { score, correct, won: correct >= PASS_CORRECT, topics, lang } };
}

/** Same band rule as the app: knowledge counts most, reasoning can lift one band. */
function placementBand(knowledge, reasoning) {
  let idx = knowledge >= 7 ? 3 : knowledge >= 5 ? 2 : knowledge >= 3 ? 1 : 0;
  if (idx < 3 && reasoning >= 3 && [2, 4, 6].includes(knowledge)) idx += 1;
  return BANDS[idx];
}

/**
 * Checks a placement test: 8 knowledge + 4 reasoning answers.
 * Returns {ok: true, value: {band, level, knowledge, reasoning}} or {ok: false, reason, retry?}.
 */
function checkPlacement(answers, key = loadKey()) {
  if (!key) return { ok: false, reason: "quiz check unavailable", retry: true };
  const c = cleanAnswers(answers, PLACEMENT_KNOWLEDGE + PLACEMENT_REASONING, MAX_MS);
  if (!c.ok) return c;
  let k = 0;
  let r = 0;
  let nk = 0;
  let nr = 0;
  for (const a of c.list) {
    const q = key[a.id];
    if (!q) return { ok: false, reason: "unknown question" };
    const right = a.pick != null && a.pick === q.a;
    if (q.t === "reasoning") {
      nr += 1;
      if (right) r += 1;
    } else {
      nk += 1;
      if (right) k += 1;
    }
  }
  if (nk !== PLACEMENT_KNOWLEDGE || nr !== PLACEMENT_REASONING) return { ok: false, reason: "bad answers" };
  const band = placementBand(k, r);
  return { ok: true, value: { band: band.key, level: band.level, knowledge: k, reasoning: r } };
}

/** Adds a round's topic counts to the totals (in place) and returns them. */
function mergeTopics(into, add) {
  const out = into && typeof into === "object" ? into : {};
  Object.entries(add || {}).forEach(([t, v]) => {
    const cur = out[t] || { right: 0, total: 0 };
    out[t] = { right: cur.right + (Number(v.right) || 0), total: cur.total + (Number(v.total) || 0) };
  });
  return out;
}

module.exports = {
  PER_LEVEL,
  PASS_CORRECT,
  MIN_ANSWER_MS,
  PLACEMENT_RETAKE_MS,
  BANDS,
  loadKey,
  speedBonus,
  pointsForAnswer,
  rescoreQuiz,
  checkPlacement,
  placementBand,
  mergeTopics,
  __setKey: (k) => {
    cached = k;
  },
};
