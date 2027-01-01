// Mini games: /api/games (mounted behind authMiddleware in index.js)
const express = require("express");
const rateLimit = require("express-rate-limit");
const {
  submitResults,
  getMyProfile,
  getLeaderboard,
  getActive,
  submitPlacement,
} = require("../../controller/GameControllers/gameController");

const router = express.Router();

const submitLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user && req.user._id ? String(req.user._id) : req.ip),
  message: { success: false, message: "Too many game results. Please wait a minute." },
});

router.post("/results", submitLimiter, submitResults);
router.get("/me", getMyProfile);
router.get("/leaderboard", getLeaderboard);
// 2.2.8
router.get("/active", getActive);
router.post("/quiz/placement", submitLimiter, submitPlacement);

module.exports = router;
