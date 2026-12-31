// Mini games API: points, validation, sync (idempotent), profile and
// leaderboard. Runs without a database: the models' DB calls are replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const NATIVE = new Set(["bcrypt", "sharp", "canvas", "fluent-ffmpeg", "@ffmpeg-installer/ffmpeg"]);
const origLoad = Module._load;
Module._load = function (request) {
  if (NATIVE.has(request)) return new Proxy(function () {}, { get: () => () => ({}) });
  return origLoad.apply(this, arguments);
};

const mongoose = require("mongoose");
const g = require("../utils/gamePoints");
const { GameProfile, GameResult } = require("../model/GameModels/gameModels");
const User = require("../model/UserRegistrationModels/userModel");
const ctrl = require("../controller/GameControllers/gameController");
const quiz = require("../utils/jainGyanCheck");

// 2.2.8 Jain Gyan: answers for one level from the real answer key
const KEY = quiz.loadKey();
const levelAnswers = (level, { right = 10, ms = 3000, hint = 0 } = {}) =>
  Object.entries(KEY)
    .filter(([, k]) => k.L === level)
    .slice(0, 10)
    .map(([id, k], i) => ({ id, pick: i < right ? k.a : "nope", ms, hint: i < hint }));

const NOW = Date.UTC(2026, 11, 17, 6, 0, 0); // Thu 17 Dec 2026, 11:30 IST

/* ---------------- pure ---------------- */

test("points match the app's formula", () => {
  assert.equal(g.pointsFor({ game: "inkslash", score: 20, level: 3, won: true }), 50);
  assert.equal(g.pointsFor({ game: "inkslash", score: 20, level: 3, won: false }), 20);
  assert.equal(g.pointsFor({ game: "chroma", score: 450, level: 1, won: true }), 100);
  assert.equal(g.pointsFor({ game: "inkslash", score: 99999, level: 1 }), 400);
  assert.equal(g.pointsFor({ game: "pulse", score: 30, practice: true }), 0);
});

test("player level thresholds", () => {
  assert.deepEqual([0, 49, 50, 150, 300, 750].map(g.levelFromPoints), [1, 1, 2, 3, 4, 6]);
});

test("week starts Monday in Indian time", () => {
  assert.equal(g.weekKeyOf(NOW), "2026-12-14");
  // Sunday 20 Dec 23:00 IST is still that week; Monday 00:30 IST is the next
  assert.equal(g.weekKeyOf(Date.UTC(2026, 11, 20, 17, 30)), "2026-12-14");
  assert.equal(g.weekKeyOf(Date.UTC(2026, 11, 20, 19, 0)), "2026-12-21");
});

test("validation rejects bad results", () => {
  const ok = { id: "a1", game: "inkslash", level: 2, score: 20, won: true, playedAt: NOW - 1000, difficulty: "RELAXED" };
  assert.equal(g.validateResult(ok, NOW).ok, true);
  assert.equal(g.validateResult(ok, NOW).value.points, 40);
  const bad = [
    { ...ok, id: "" },
    { ...ok, id: "x".repeat(65) },
    { ...ok, game: "chess" },
    { ...ok, level: 0 },
    { ...ok, level: 501 },
    { ...ok, level: 2.5 },
    { ...ok, score: -1 },
    { ...ok, score: 401 },
    { ...ok, score: "abc" },
    { ...ok, playedAt: NOW + 3600 * 1000 },
    { ...ok, playedAt: NOW - 30 * 24 * 3600 * 1000 },
    { ...ok, practice: true },
    null,
  ];
  bad.forEach((b) => assert.equal(g.validateResult(b, NOW).ok, false, JSON.stringify(b)));
  // xox and chroma use their own limits
  assert.equal(g.validateResult({ ...ok, game: "chroma", level: 4, score: 500 }, NOW).ok, true);
  assert.equal(g.validateResult({ ...ok, game: "xox", level: 5, score: 40 }, NOW).ok, false);
});

test("applyToProfile adds totals, bests and unlocks; resets the week", () => {
  const p = g.applyToProfile({ points: 100, weekPoints: 70, weekKey: "2026-12-07", perGame: {} }, [
    { game: "inkslash", level: 2, score: 20, won: true, difficulty: "RELAXED", points: 40, playedAt: NOW },
    { game: "inkslash", level: 3, score: 10, won: false, difficulty: "CLASSIC", points: 10, playedAt: NOW },
  ], NOW);
  assert.equal(p.points, 150);
  assert.equal(p.weekKey, "2026-12-14");
  assert.equal(p.weekPoints, 50);
  assert.equal(p.gamesPlayed, 2);
  assert.equal(p.wins, 1);
  assert.equal(p.losses, 1);
  assert.equal(p.perGame.inkslash.unlockedLevel, 3);
  assert.deepEqual(p.perGame.inkslash.best, { RELAXED: 20, CLASSIC: 10 });
  const top = g.applyToProfile({ perGame: {} }, [{ game: "xox", level: 500, score: 30, won: true, difficulty: "B", points: 1, playedAt: NOW }], NOW);
  assert.equal(top.perGame.xox.unlockedLevel, 500); // 2.2.8: never past the last level
});

/* ---------------- controller with an in-memory store ---------------- */

const id = () => new mongoose.Types.ObjectId();
let results = [];
let profiles = [];
let users = [];

const getPath = (doc, k) => k.split(".").reduce((o, p) => (o == null ? undefined : o[p]), doc);
const matches = (doc, q) =>
  Object.entries(q).every(([k, v]) => {
    const val = getPath(doc, k);
    if (v && typeof v === "object" && !(v instanceof mongoose.Types.ObjectId)) {
      if ("$gt" in v) return val > v.$gt;
      if ("$in" in v) return v.$in.some((x) => String(x) === String(val));
      if ("$ne" in v) return val !== v.$ne;
    }
    return String(val) === String(v);
  });
const chain = (rows) => {
  let out = rows.slice();
  const c = {
    sort(s) {
      const [[k, dir]] = Object.entries(s);
      out.sort((a, b) => ((getPath(a, k) || 0) - (getPath(b, k) || 0)) * dir);
      return c;
    },
    limit(n) {
      out = out.slice(0, n);
      return c;
    },
    select() {
      return c;
    },
    lean: async () => out.map((x) => ({ ...x })),
  };
  return c;
};

GameResult.create = async (doc) => {
  if (results.some((r) => String(r.user) === String(doc.user) && r.clientId === doc.clientId)) {
    const e = new Error("dup");
    e.code = 11000;
    throw e;
  }
  results.push(doc);
  return doc;
};
GameProfile.findOne = (q) => ({ lean: async () => {
  const p = profiles.find((x) => matches(x, q));
  return p ? JSON.parse(JSON.stringify(p)) : null;
} });
GameProfile.updateOne = async (q, upd) => {
  let p = profiles.find((x) => matches(x, q));
  if (!p) {
    p = { ...upd.$setOnInsert };
    profiles.push(p);
  }
  Object.entries(upd.$set).forEach(([k, v]) => {
    const parts = k.split(".");
    let o = p;
    parts.slice(0, -1).forEach((x) => (o = o[x] = o[x] || {}));
    o[parts[parts.length - 1]] = v;
  });
  p.updatedAt = Date.now();
  return { acknowledged: true };
};
GameProfile.countDocuments = async (q) => profiles.filter((x) => matches(x, q)).length;
GameProfile.find = (q) => chain(profiles.filter((x) => matches(x, q)));
User.find = (q) => chain(users.filter((x) => matches(x, q)));

const resMock = () => {
  const r = { code: 200, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  return r;
};
const call = async (fn, req) => {
  const res = resMock();
  await fn(req, res);
  return res;
};

test.beforeEach(() => {
  results = [];
  profiles = [];
  users = [];
});

const result = (over = {}) => ({
  id: `r-${Math.random().toString(36).slice(2)}`,
  game: "inkslash",
  level: 2,
  score: 20,
  won: true,
  difficulty: "RELAXED",
  playedAt: Date.now() - 1000,
  ...over,
});

test("submit: saves, is idempotent and returns the profile", async () => {
  const uid = id();
  const r1 = result({ id: "same" });
  let res = await call(ctrl.submitResults, { user: { _id: uid }, body: { results: [r1, result({ score: 5, won: false })] } });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.accepted.length, 2);
  assert.equal(res.body.profile.points, 45);
  assert.equal(res.body.profile.gamesPlayed, 2);
  assert.equal(res.body.profile.perGame.inkslash.unlockedLevel, 3);
  assert.equal(res.body.profile.rank, 1);

  // the same result again (e.g. a retry after a timeout) is not counted twice
  res = await call(ctrl.submitResults, { user: { _id: uid }, body: { results: [r1] } });
  assert.deepEqual(res.body.duplicates, ["same"]);
  assert.equal(res.body.profile.points, 45);
  assert.equal(results.length, 2);
});

test("submit: invalid results are rejected but cleared from the queue", async () => {
  const uid = id();
  const res = await call(ctrl.submitResults, { user: { _id: uid }, body: { results: [result({ id: "bad", score: 9999 })] } });
  assert.equal(res.body.rejected[0].reason, "bad score");
  assert.ok(res.body.accepted.includes("bad"));
  assert.equal(res.body.profile.points, 0);
});

test("submit: needs a user and a list", async () => {
  assert.equal((await call(ctrl.submitResults, { user: null, body: {} })).code, 401);
  assert.equal((await call(ctrl.submitResults, { user: { _id: id() }, body: { results: "x" } })).code, 400);
});

test("me: empty profile for a new player", async () => {
  const res = await call(ctrl.getMyProfile, { user: { _id: id() } });
  assert.equal(res.code, 200);
  assert.equal(res.body.profile.points, 0);
  assert.equal(res.body.profile.rank, null);
});

test("leaderboard: week and all time, ranks, my row, hides suspended users", async () => {
  const a = id();
  const b = id();
  const c = id();
  const banned = id();
  users = [
    { _id: a, fullName: "Asha" },
    { _id: b, accountType: "business", businessName: "Jain Sweets", fullName: "B" },
    { _id: c, fullName: "Chetan" },
    { _id: banned, fullName: "Gone", accountStatus: "deactivated" },
  ];
  await call(ctrl.submitResults, { user: { _id: a }, body: { results: [result({ score: 30 })] } }); // 50
  await call(ctrl.submitResults, { user: { _id: b }, body: { results: [result({ score: 60 })] } }); // 80
  await call(ctrl.submitResults, { user: { _id: c }, body: { results: [result({ score: 10, won: false })] } }); // 10
  await call(ctrl.submitResults, { user: { _id: banned }, body: { results: [result({ score: 300 })] } });
  // an old week for c: all-time points but nothing this week
  profiles.find((p) => String(p.user) === String(c)).weekKey = "2020-01-06";

  let res = await call(ctrl.getLeaderboard, { user: { _id: a }, query: { period: "week" } });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.entries.map((e) => e.name), ["Jain Sweets", "Asha"]);
  assert.deepEqual(res.body.entries.map((e) => e.rank), [1, 2]);
  assert.equal(res.body.entries[1].isMe, true);
  assert.equal(res.body.me.points, 50);

  res = await call(ctrl.getLeaderboard, { user: { _id: c }, query: { period: "all", limit: "2" } });
  assert.equal(res.body.entries.length, 1); // limit 2, one of them suspended
  assert.equal(res.body.me.points, 10);
  assert.equal(res.body.me.rank, 4);
});

test("2.2.8: 500 levels, band bonus, Jain Gyan earns most", () => {
  for (let l = 1; l <= 7; l++) assert.equal(g.winBonusFor("inkslash", l), 10 * l);
  assert.equal(g.winBonusFor("pulse", 51), 120);
  assert.equal(g.winBonusFor("pulse", 500), 280);
  assert.equal(g.winBonusFor("jaingyan", 11), 240);
  assert.equal(g.pointsFor({ game: "jaingyan", score: 150, level: 100, won: true }), 450 + 560);
  assert.equal(g.validateResult({ id: "q1", game: "jaingyan", level: 100, score: 150, won: true, playedAt: Date.now(), answers: levelAnswers(100) }).ok, true);
  assert.equal(g.validateResult({ id: "q2", game: "jaingyan", level: 101, score: 10, playedAt: Date.now() }).ok, false);
  assert.equal(g.validateResult({ id: "q3", game: "jaingyan", level: 3, score: 151, playedAt: Date.now() }).ok, false);
  assert.equal(g.validateResult({ id: "i1", game: "inkslash", level: 500, score: 140, won: true, playedAt: Date.now() }).ok, true);
});

test("2.2.8: per-game points and week points", () => {
  const now = Date.now();
  const p = g.applyToProfile({ perGame: {} }, [
    { game: "jaingyan", level: 1, score: 100, won: true, difficulty: "L1", points: 320, playedAt: now },
    { game: "pulse", level: 1, score: 20, won: false, difficulty: "L1", points: 20, playedAt: now },
    { game: "jaingyan", level: 2, score: 50, won: false, difficulty: "L2", points: 150, playedAt: now },
  ], now);
  assert.equal(p.perGame.jaingyan.points, 470);
  assert.equal(p.perGame.jaingyan.weekPoints, 470);
  assert.equal(p.perGame.pulse.points, 20);
  assert.equal(p.points, 490);
});

/* ---------------- 2.2.8 Jain Gyan quiz checks ---------------- */

test("Jain Gyan: answer key is loaded and covers 100 levels and the placement questions", () => {
  assert.ok(KEY, "data/jaingyan/answers.json must exist");
  const levels = new Set(Object.values(KEY).map((k) => k.L));
  for (let L = 1; L <= 100; L++) assert.ok(levels.has(L), `level ${L}`);
  assert.ok(Object.values(KEY).filter((k) => k.t === "reasoning").length >= 8);
  assert.ok(Object.keys(KEY).length >= 1000);
});

test("Jain Gyan: the server scores the answers itself, not the app's score", () => {
  const base = { id: "j1", game: "jaingyan", level: 5, playedAt: NOW - 1000 };
  // the app claims 150 and a win, but only 6 answers are right
  let v = g.validateResult({ ...base, score: 150, won: true, answers: levelAnswers(5, { right: 6 }) }, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.value.score, 90); // 6 x (10 + 5)
  assert.equal(v.value.won, false);
  assert.equal(v.value.correct, 6);
  assert.equal(v.value.difficulty, "L5");
  // 8 right, 2 with hint, slow (12 s -> speed 3)
  v = g.validateResult({ ...base, score: 0, answers: levelAnswers(5, { right: 8, ms: 12000, hint: 2 }) }, NOW);
  assert.equal(v.value.score, 8 * 13 - 2 * 3);
  assert.equal(v.value.won, true);
  assert.equal(v.value.points, g.pointsFor({ game: "jaingyan", score: 98, level: 5, won: true }));
  const topicTotal = Object.values(v.value.topics).reduce((a, t) => a + t.total, 0);
  assert.equal(topicTotal, 10);
  // taps under 300 ms earn nothing
  v = g.validateResult({ ...base, score: 0, answers: levelAnswers(5, { ms: 100 }) }, NOW);
  assert.equal(v.value.score, 0);
  assert.equal(v.value.won, true); // still right answers
});

test("Jain Gyan: bad answer lists are rejected", () => {
  const base = { id: "j2", game: "jaingyan", level: 5, score: 10, playedAt: NOW - 1000 };
  const a = levelAnswers(5);
  const bad = [
    { ...base }, // no answers
    { ...base, answers: a.slice(0, 9) }, // 9 answers
    { ...base, answers: [...a.slice(0, 9), a[0]] }, // repeated question
    { ...base, answers: levelAnswers(6) }, // questions of another level
    { ...base, answers: [...a.slice(0, 9), { id: "made.up", pick: "x", ms: 1000 }] },
    { ...base, answers: [...a.slice(0, 9), { ...a[9], ms: -5 }] },
    { ...base, answers: [...a.slice(0, 9), { ...a[9], pick: 42 }] },
  ];
  bad.forEach((b, i) => assert.equal(g.validateResult(b, NOW).ok, false, `case ${i}`));
});

test("Jain Gyan: without the answer key the result is kept for later, not dropped", async () => {
  quiz.__setKey(null);
  try {
    const uid = id();
    const r = { id: "later", game: "jaingyan", level: 1, score: 50, won: true, playedAt: Date.now() - 1000, answers: levelAnswers(1) };
    const res = await call(ctrl.submitResults, { user: { _id: uid }, body: { results: [r] } });
    assert.equal(res.code, 200);
    assert.equal(res.body.accepted.includes("later"), false);
    assert.deepEqual(res.body.retry.map((x) => x.id), ["later"]);
  } finally {
    quiz.__setKey(KEY);
  }
});

test("Jain Gyan: submit saves topics and unlocks the next level", async () => {
  const uid = id();
  const r = { id: "jg1", game: "jaingyan", level: 1, score: 1, won: false, playedAt: Date.now() - 1000, answers: levelAnswers(1, { right: 9 }), lang: "hi" };
  const res = await call(ctrl.submitResults, { user: { _id: uid }, body: { results: [r] } });
  const jg = res.body.profile.perGame.jaingyan;
  assert.equal(jg.unlockedLevel, 2);
  assert.equal(Object.values(jg.topics).reduce((a, t) => a + t.right, 0), 9);
  assert.equal(jg.weekPlayed, 1);
  assert.equal(res.body.profile.points, g.pointsFor({ game: "jaingyan", score: 135, level: 1, won: true }));
});

test("Jain Gyan: Marathi and Gujarati results score the same and keep their language", () => {
  const answers = levelAnswers(3, { right: 8 });
  const en = quiz.rescoreQuiz({ level: 3, answers, lang: "en" });
  ["hi", "mr", "gu"].forEach((lang) => {
    const v = quiz.rescoreQuiz({ level: 3, answers, lang });
    assert.equal(v.ok, true);
    assert.equal(v.value.lang, lang);
    assert.equal(v.value.score, en.value.score);
    assert.equal(v.value.won, en.value.won);
  });
  assert.equal(quiz.rescoreQuiz({ level: 3, answers, lang: "ta" }).value.lang, "en");
});

const placementAnswers = (rightKnow, rightReason) => {
  const know = Object.entries(KEY).filter(([, k]) => k.L > 0).slice(0, 8);
  const reas = Object.entries(KEY).filter(([, k]) => k.t === "reasoning").slice(0, 4);
  return [
    ...know.map(([qid, k], i) => ({ id: qid, pick: i < rightKnow ? k.a : null, ms: 5000 })),
    ...reas.map(([qid, k], i) => ({ id: qid, pick: i < rightReason ? k.a : "x", ms: 5000 })),
  ];
};

test("Jain Gyan placement: bands match the app", () => {
  const band = (k, r) => quiz.checkPlacement(placementAnswers(k, r)).value.level;
  assert.equal(band(0, 0), 1);
  assert.equal(band(3, 0), 21);
  assert.equal(band(5, 0), 51);
  assert.equal(band(8, 4), 81);
  assert.equal(band(4, 4), 51);
  assert.equal(band(2, 1), 1);
  // 12 knowledge questions is not a placement test
  const wrongMix = Object.entries(KEY).filter(([, k]) => k.L > 0).slice(0, 12).map(([qid, k]) => ({ id: qid, pick: k.a, ms: 1000 }));
  assert.equal(quiz.checkPlacement(wrongMix).ok, false);
});

test("Jain Gyan placement endpoint: saves the band, opens levels, once in 30 days", async () => {
  const uid = id();
  let res = await call(ctrl.submitPlacement, { user: { _id: uid }, body: { answers: placementAnswers(5, 1), band: "gyani", level: 81 } });
  assert.equal(res.code, 200);
  // the server's own band, not the one the app sent
  assert.equal(res.body.placement.band, "scholar");
  assert.equal(res.body.profile.perGame.jaingyan.unlockedLevel, 51);
  res = await call(ctrl.submitPlacement, { user: { _id: uid }, body: { answers: placementAnswers(8, 4) } });
  assert.equal(res.code, 409);
  assert.equal((await call(ctrl.submitPlacement, { user: { _id: id() }, body: { answers: [] } })).code, 400);
  assert.equal((await call(ctrl.submitPlacement, { user: null, body: {} })).code, 401);
});

test("leaderboard per game and most active players", async () => {
  const a = id();
  const b = id();
  users = [
    { _id: a, fullName: "Asha" },
    { _id: b, fullName: "Bharat" },
  ];
  await call(ctrl.submitResults, { user: { _id: a }, body: { results: [result({ score: 300, game: "pulse", difficulty: "L2" }), result({ score: 10 })] } });
  await call(ctrl.submitResults, {
    user: { _id: b },
    body: { results: [{ id: "q", game: "jaingyan", level: 1, score: 0, playedAt: Date.now() - 1000, answers: levelAnswers(1) }] },
  });
  let res = await call(ctrl.getLeaderboard, { user: { _id: a }, query: { period: "all", game: "pulse" } });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.entries.map((e) => e.name), ["Asha"]);
  assert.equal(res.body.entries[0].points, 320);
  assert.equal(res.body.me.rank, 1);
  res = await call(ctrl.getLeaderboard, { user: { _id: a }, query: { period: "week", game: "jaingyan" } });
  assert.deepEqual(res.body.entries.map((e) => e.name), ["Bharat"]);
  assert.equal(res.body.me.rank, null);
  assert.equal((await call(ctrl.getLeaderboard, { user: { _id: a }, query: { game: "chess" } })).code, 400);
  // the all-games board is unchanged
  res = await call(ctrl.getLeaderboard, { user: { _id: a }, query: { period: "all" } });
  assert.deepEqual(res.body.entries.map((e) => e.name), ["Bharat", "Asha"]);

  res = await call(ctrl.getActive, { user: { _id: a }, query: { period: "week" } });
  assert.equal(res.code, 200);
  assert.equal(res.body.totalPlayers, 2);
  assert.deepEqual(res.body.players.map((p) => [p.name, p.played]), [["Asha", 2], ["Bharat", 1]]);
  assert.equal(res.body.players[1].favouriteGame, "jaingyan");
  const by = Object.fromEntries(res.body.games.map((x) => [x.game, x.players]));
  assert.equal(by.pulse, 1);
  assert.equal(by.inkslash, 1);
  assert.equal(by.jaingyan, 1);
  assert.equal(by.xox, 0);
});

// found on the emulator: "Most active" showed 0 players because the profile
// schema had no weekPlayed field, so Mongoose dropped it on save
test("profile schema keeps every field applyToProfile writes", () => {
  const p = g.applyToProfile({}, [{ game: "jaingyan", level: 1, score: 50, won: true, points: 10, playedAt: Date.now() }]);
  for (const k of Object.keys(p)) {
    assert.ok(GameProfile.schema.path(k), `GameProfile schema is missing "${k}"`);
  }
  const doc = new GameProfile({ user: new mongoose.Types.ObjectId(), ...p });
  assert.equal(doc.weekPlayed, 1);
});

// 31 Dec 2026: Number Path ("zip") and Arrow Exit ("arrow") are accepted;
// Starlink Trail left the app's hub but its results still count; the
// profile lists the game ids so the app knows what it may send.
test("2.2.5: zip and arrow results are saved; starlink still counts; profile lists the games", async () => {
  const uid = id();
  const res = await call(ctrl.submitResults, {
    user: { _id: uid },
    body: {
      results: [
        result({ id: "z1", game: "zip", level: 3, score: 250, won: true, difficulty: "5x5" }),
        result({ id: "a1", game: "arrow", level: 2, score: 80, won: false, difficulty: "5x5" }),
        result({ id: "s1", game: "starlink", level: 1, score: 30, won: false, difficulty: "N12" }),
        result({ id: "z2", game: "zip", level: 1, score: 301, won: true }),
      ],
    },
  });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.rejected.map((r) => [r.id, r.reason]), [["z2", "bad score"]]);
  assert.equal(res.body.profile.perGame.zip.unlockedLevel, 4);
  assert.equal(res.body.profile.perGame.arrow.played, 1);
  assert.equal(res.body.profile.perGame.starlink.played, 1);
  assert.equal(res.body.profile.points, 250 + g.winBonusFor("zip", 3) + 80 + 30);
  for (const k of ["inkslash", "starlink", "pulse", "chroma", "xox", "jaingyan", "zip", "arrow"]) {
    assert.ok(res.body.profile.games.includes(k), k);
  }
  const me = await call(ctrl.getMyProfile, { user: { _id: id() } });
  assert.ok(me.body.profile.games.includes("zip"));
  const board = await call(ctrl.getLeaderboard, { user: { _id: uid }, query: { period: "all", game: "arrow" } });
  assert.equal(board.code, 200);
  assert.equal(board.body.game, "arrow");
});
