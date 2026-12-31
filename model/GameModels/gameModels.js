// Mini games: one profile per user (totals, bests, unlocks) and one
// document per finished game (for idempotent sync and history).
const mongoose = require("mongoose");

const gameProfileSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    points: { type: Number, default: 0 },
    weekPoints: { type: Number, default: 0 },
    weekKey: { type: String, default: "" },
    gamesPlayed: { type: Number, default: 0 },
    // 2.2.8: games played this week (weekKey), for "most active players"
    weekPlayed: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    losses: { type: Number, default: 0 },
    // {gameId: {unlockedLevel, best: {difficulty: score}, played, wins}}
    perGame: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false }
);
gameProfileSchema.index({ points: -1, updatedAt: 1 });
gameProfileSchema.index({ weekKey: 1, weekPoints: -1, updatedAt: 1 });
gameProfileSchema.index({ weekKey: 1, weekPlayed: -1 });
// 2.2.5 indexes (31 Dec): all-time "most active players" board.
gameProfileSchema.index({ gamesPlayed: -1, updatedAt: 1 }, { name: "gamesPlayed_-1_updatedAt_1" });

const gameResultSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, required: true },
    game: { type: String, required: true },
    level: { type: Number, required: true },
    difficulty: { type: String, default: "" },
    score: { type: Number, required: true },
    won: { type: Boolean, default: false },
    points: { type: Number, default: 0 },
    playedAt: { type: Date, required: true },
  },
  { timestamps: true }
);
gameResultSchema.index({ user: 1, clientId: 1 }, { unique: true });
gameResultSchema.index({ user: 1, playedAt: -1 });

const GameProfile = mongoose.models.GameProfile || mongoose.model("GameProfile", gameProfileSchema);
const GameResult = mongoose.models.GameResult || mongoose.model("GameResult", gameResultSchema);

module.exports = { GameProfile, GameResult };
