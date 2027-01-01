// Mini games API: sync finished games, read my profile, leaderboards.
const { GameProfile, GameResult } = require("../../model/GameModels/gameModels");
const User = require("../../model/UserRegistrationModels/userModel");
const { GAMES, validateResult, applyToProfile, weekKeyOf, levelFromPoints } = require("../../utils/gamePoints");
const quiz = require("../../utils/jainGyanCheck");

const MAX_BATCH = 30;

const userIdOf = (req) => (req.user && req.user._id ? req.user._id : null);

function displayName(u) {
  if (!u) return "Player";
  if (u.accountType === "business" && u.businessName) return u.businessName;
  if (u.accountType === "sadhu" && u.sadhuName) return u.sadhuName;
  if (u.accountType === "tirth" && u.tirthName) return u.tirthName;
  return u.fullName || [u.firstName, u.lastName].filter(Boolean).join(" ") || "Player";
}

async function rankOf(profile, period, wk) {
  if (!profile) return null;
  if (period === "week") {
    if (profile.weekKey !== wk || !profile.weekPoints) return null;
    return (await GameProfile.countDocuments({ weekKey: wk, weekPoints: { $gt: profile.weekPoints } })) + 1;
  }
  if (!profile.points) return null;
  return (await GameProfile.countDocuments({ points: { $gt: profile.points } })) + 1;
}

async function profilePayload(profile, now = Date.now()) {
  const wk = weekKeyOf(now);
  const p = profile || {};
  const current = p.weekKey === wk;
  return {
    points: p.points || 0,
    weekPoints: current ? p.weekPoints || 0 : 0,
    weekKey: wk,
    gamesPlayed: p.gamesPlayed || 0,
    wins: p.wins || 0,
    losses: p.losses || 0,
    level: levelFromPoints(p.points || 0),
    perGame: p.perGame || {},
    // 31 Dec 2026: the game ids this server accepts. The app holds results
    // of newer games on the phone until their id is listed here.
    games: Object.keys(GAMES),
    rank: await rankOf(p, "all", wk),
    weekRank: current ? await rankOf(p, "week", wk) : null,
  };
}

/** POST /api/games/results  {results: [...]} */
async function submitResults(req, res) {
  try {
    const uid = userIdOf(req);
    if (!uid) return res.status(401).json({ success: false, message: "Please log in again." });
    const list = Array.isArray(req.body && req.body.results) ? req.body.results.slice(0, MAX_BATCH) : null;
    if (!list) return res.status(400).json({ success: false, message: "results must be a list" });

    const now = Date.now();
    const accepted = [];
    const duplicates = [];
    const rejected = [];
    const retry = [];
    const fresh = [];
    for (const raw of list) {
      const v = validateResult(raw, now);
      if (!v.ok) {
        // 2.2.8: "retry" means the server could not check it now (e.g. the
        // quiz answer key is missing): the app keeps it and sends it later
        if (v.retry) retry.push({ id: raw && raw.id, reason: v.reason });
        else rejected.push({ id: raw && raw.id, reason: v.reason });
        continue;
      }
      try {
        await GameResult.create({
          user: uid,
          clientId: v.value.id,
          game: v.value.game,
          level: v.value.level,
          difficulty: v.value.difficulty,
          score: v.value.score,
          won: v.value.won,
          points: v.value.points,
          playedAt: new Date(v.value.playedAt),
        });
        accepted.push(v.value.id);
        fresh.push(v.value);
      } catch (e) {
        if (e && e.code === 11000) duplicates.push(v.value.id);
        else throw e;
      }
    }

    let profile = await GameProfile.findOne({ user: uid }).lean();
    if (fresh.length || !profile) {
      const p = applyToProfile(
        {
          points: profile?.points || 0,
          weekPoints: profile?.weekPoints || 0,
          weekKey: profile?.weekKey || "",
          gamesPlayed: profile?.gamesPlayed || 0,
          wins: profile?.wins || 0,
          losses: profile?.losses || 0,
          perGame: profile?.perGame || {},
        },
        fresh,
        now
      );
      await GameProfile.updateOne({ user: uid }, { $set: p, $setOnInsert: { user: uid } }, { upsert: true });
      profile = { ...p, user: uid };
    }

    // rejected ones are dropped from the app's queue too (they can never pass)
    return res.json({
      success: true,
      accepted: accepted.concat(rejected.map((r) => r.id).filter(Boolean)),
      duplicates,
      rejected,
      retry,
      profile: await profilePayload(profile, now),
    });
  } catch (err) {
    console.log("[games] submitResults", err && err.message);
    return res.status(500).json({ success: false, message: "Could not save game results." });
  }
}

/** GET /api/games/me */
async function getMyProfile(req, res) {
  try {
    const uid = userIdOf(req);
    if (!uid) return res.status(401).json({ success: false, message: "Please log in again." });
    const profile = await GameProfile.findOne({ user: uid }).lean();
    return res.json({ success: true, profile: await profilePayload(profile) });
  } catch (err) {
    console.log("[games] getMyProfile", err && err.message);
    return res.status(500).json({ success: false, message: "Could not load your games profile." });
  }
}

/** Points of a profile for a board: all games, or one game (2.2.8). */
function boardPoints(p, period, wk, game) {
  if (!p) return 0;
  if (game) {
    const g = (p.perGame || {})[game] || {};
    return period === "week" ? (g.weekKey === wk ? g.weekPoints || 0 : 0) : g.points || 0;
  }
  return period === "week" ? (p.weekKey === wk ? p.weekPoints || 0 : 0) : p.points || 0;
}

/** Database filter and sort for a board. */
function boardQuery(period, wk, game) {
  if (game) {
    const base = `perGame.${game}`;
    return period === "week"
      ? { filter: { [`${base}.weekKey`]: wk, [`${base}.weekPoints`]: { $gt: 0 } }, field: `${base}.weekPoints` }
      : { filter: { [`${base}.points`]: { $gt: 0 } }, field: `${base}.points` };
  }
  return period === "week"
    ? { filter: { weekKey: wk, weekPoints: { $gt: 0 } }, field: "weekPoints" }
    : { filter: { points: { $gt: 0 } }, field: "points" };
}

async function boardRank(profile, period, wk, game) {
  const pts = boardPoints(profile, period, wk, game);
  if (!pts) return null;
  const { filter, field } = boardQuery(period, wk, game);
  return (await GameProfile.countDocuments({ ...filter, [field]: { $gt: pts } })) + 1;
}

/**
 * GET /api/games/leaderboard?period=week|all&game=all|<gameId>&limit=50
 * game: 2.2.8, a board for one game (by the points earned in that game).
 */
async function getLeaderboard(req, res) {
  try {
    const uid = userIdOf(req);
    const period = req.query.period === "all" ? "all" : "week";
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 50));
    const game = req.query.game && req.query.game !== "all" ? String(req.query.game) : null;
    if (game && !GAMES[game]) return res.status(400).json({ success: false, message: "Unknown game" });
    const wk = weekKeyOf(Date.now());
    if (game) return getGameBoard(req, res, { uid, period, limit, game, wk });
    const filter = period === "week" ? { weekKey: wk, weekPoints: { $gt: 0 } } : { points: { $gt: 0 } };
    const sort = period === "week" ? { weekPoints: -1, updatedAt: 1 } : { points: -1, updatedAt: 1 };

    const rows = await GameProfile.find(filter).sort(sort).limit(limit).lean();
    const users = await User.find({ _id: { $in: rows.map((r) => r.user) }, accountStatus: { $ne: "deactivated" } })
      .select("fullName firstName lastName businessName sadhuName tirthName accountType profilePicture")
      .lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));

    const entries = [];
    let rank = 0;
    for (const r of rows) {
      const u = byId.get(String(r.user));
      if (!u) continue; // deleted or suspended accounts are not shown
      rank += 1;
      entries.push({
        rank,
        userId: String(r.user),
        name: displayName(u),
        profilePicture: u.profilePicture || null,
        points: period === "week" ? r.weekPoints : r.points,
        allPoints: r.points,
        level: levelFromPoints(r.points),
        isMe: uid ? String(r.user) === String(uid) : false,
      });
    }

    let me = null;
    if (uid) {
      const mine = await GameProfile.findOne({ user: uid }).lean();
      const myPoints = mine ? (period === "week" ? (mine.weekKey === wk ? mine.weekPoints : 0) : mine.points) : 0;
      me = { rank: await rankOf(mine, period, wk), points: myPoints || 0, allPoints: mine?.points || 0 };
    }
    return res.json({ success: true, period, weekKey: wk, entries, me });
  } catch (err) {
    console.log("[games] getLeaderboard", err && err.message);
    return res.status(500).json({ success: false, message: "Could not load the leaderboard." });
  }
}

const USER_FIELDS = "fullName firstName lastName businessName sadhuName tirthName accountType profilePicture";

/** Loads the shown users (deleted or suspended accounts are left out). */
async function usersFor(rows) {
  const users = await User.find({ _id: { $in: rows.map((r) => r.user) }, accountStatus: { $ne: "deactivated" } })
    .select(USER_FIELDS)
    .lean();
  return new Map(users.map((u) => [String(u._id), u]));
}

/** One game's board (2.2.8). */
async function getGameBoard(req, res, { uid, period, limit, game, wk }) {
  const { filter, field } = boardQuery(period, wk, game);
  const rows = await GameProfile.find(filter).sort({ [field]: -1, updatedAt: 1 }).limit(limit).lean();
  const byId = await usersFor(rows);
  const entries = [];
  let rank = 0;
  for (const r of rows) {
    const u = byId.get(String(r.user));
    if (!u) continue;
    rank += 1;
    const g = (r.perGame || {})[game] || {};
    entries.push({
      rank,
      userId: String(r.user),
      name: displayName(u),
      profilePicture: u.profilePicture || null,
      points: boardPoints(r, period, wk, game),
      allPoints: r.points || 0,
      level: levelFromPoints(r.points),
      gameLevel: g.unlockedLevel || 1,
      played: g.played || 0,
      wins: g.wins || 0,
      isMe: uid ? String(r.user) === String(uid) : false,
    });
  }
  let me = null;
  if (uid) {
    const mine = await GameProfile.findOne({ user: uid }).lean();
    me = { rank: await boardRank(mine, period, wk, game), points: boardPoints(mine, period, wk, game), allPoints: mine?.points || 0 };
  }
  return res.json({ success: true, period, game, weekKey: wk, entries, me });
}

/**
 * GET /api/games/active?period=week|all&limit=20  (2.2.8)
 * How many people play each game, and the players who played the most.
 */
async function getActive(req, res) {
  try {
    const uid = userIdOf(req);
    const period = req.query.period === "all" ? "all" : "week";
    const limit = Math.max(1, Math.min(50, parseInt(req.query.limit, 10) || 20));
    const wk = weekKeyOf(Date.now());
    const games = [];
    for (const id of Object.keys(GAMES)) {
      const base = `perGame.${id}`;
      const players =
        period === "week"
          ? await GameProfile.countDocuments({ [`${base}.weekKey`]: wk, [`${base}.weekPlayed`]: { $gt: 0 } })
          : await GameProfile.countDocuments({ [`${base}.played`]: { $gt: 0 } });
      games.push({ game: id, players });
    }
    const field = period === "week" ? "weekPlayed" : "gamesPlayed";
    const filter = period === "week" ? { weekKey: wk, weekPlayed: { $gt: 0 } } : { gamesPlayed: { $gt: 0 } };
    const totalPlayers = await GameProfile.countDocuments(filter);
    const rows = await GameProfile.find(filter).sort({ [field]: -1, updatedAt: 1 }).limit(limit).lean();
    const byId = await usersFor(rows);
    const players = [];
    let rank = 0;
    for (const r of rows) {
      const u = byId.get(String(r.user));
      if (!u) continue;
      rank += 1;
      // the game this player played most
      let fav = null;
      Object.entries(r.perGame || {}).forEach(([gid, g]) => {
        const n = period === "week" ? (g.weekKey === wk ? g.weekPlayed || 0 : 0) : g.played || 0;
        if (n > 0 && (!fav || n > fav.played)) fav = { game: gid, played: n };
      });
      players.push({
        rank,
        userId: String(r.user),
        name: displayName(u),
        profilePicture: u.profilePicture || null,
        played: r[field] || 0,
        level: levelFromPoints(r.points),
        favouriteGame: fav ? fav.game : null,
        isMe: uid ? String(r.user) === String(uid) : false,
      });
    }
    games.sort((a, b) => b.players - a.players);
    return res.json({ success: true, period, weekKey: wk, totalPlayers, games, players });
  } catch (err) {
    console.log("[games] getActive", err && err.message);
    return res.status(500).json({ success: false, message: "Could not load active players." });
  }
}

/**
 * POST /api/games/quiz/placement  {answers: [{id, pick, ms}] x 12}  (2.2.8)
 * Re-checks the Jain Gyan placement test, saves the band and opens the
 * levels up to its starting level. Once every 30 days.
 */
async function submitPlacement(req, res) {
  try {
    const uid = userIdOf(req);
    if (!uid) return res.status(401).json({ success: false, message: "Please log in again." });
    const check = quiz.checkPlacement(req.body && req.body.answers);
    if (!check.ok) {
      const code = check.retry ? 503 : 400;
      return res.status(code).json({ success: false, message: check.retry ? "Placement check is not available right now." : "Invalid placement answers.", reason: check.reason });
    }
    const now = Date.now();
    const profile = await GameProfile.findOne({ user: uid }).lean();
    const perGame = (profile && profile.perGame) || {};
    const g = perGame.jaingyan || { unlockedLevel: 1, best: {}, played: 0, wins: 0 };
    if (g.placement && g.placement.at && now - g.placement.at < quiz.PLACEMENT_RETAKE_MS) {
      return res.status(409).json({
        success: false,
        message: "You can take the placement test again 30 days after the last one.",
        placement: g.placement,
      });
    }
    const placement = { band: check.value.band, level: check.value.level, at: now };
    const next = { ...g, placement, unlockedLevel: Math.max(g.unlockedLevel || 1, check.value.level) };
    await GameProfile.updateOne(
      { user: uid },
      { $set: { "perGame.jaingyan": next }, $setOnInsert: { user: uid } },
      { upsert: true }
    );
    const saved = await GameProfile.findOne({ user: uid }).lean();
    return res.json({
      success: true,
      placement,
      knowledge: check.value.knowledge,
      reasoning: check.value.reasoning,
      profile: await profilePayload(saved, now),
    });
  } catch (err) {
    console.log("[games] submitPlacement", err && err.message);
    return res.status(500).json({ success: false, message: "Could not save the placement test." });
  }
}

module.exports = { submitResults, getMyProfile, getLeaderboard, getActive, submitPlacement, displayName };
