// ✅ NEW (Share module) routes — public (bina login ke bhi chalenge)
const express = require("express");
const rateLimit = require("express-rate-limit");
const {
  getPublicPost,
  getShareMeta,
  getMorePosts,
} = require("../../controller/SocialMediaControllers/shareController");
// ✅ NEW: Render par /post/:id ka HTML (WhatsApp preview ke liye OG tags)
const {
  getSharePage,
} = require("../../controller/SocialMediaControllers/sharePageController");
const { optionalAuth } = require("../../middlewares/optionalAuth");

const router = express.Router();

// Public page API — scraping se bachne ke liye per-IP limit
const publicPostLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// Meta API Netlify Edge Function se aati hai (kai users ek hi edge IP share karte hain),
// isliye limit zyada rakhi hai
const metaLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// ✅ NEW: "More from Jaintva" — scroll par har page ek call
const moreLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

router.get("/post/:postId", publicPostLimiter, optionalAuth, getPublicPost);
// ✅ NEW: shared post ke neeche "More from Jaintva" (scroll par agli posts)
router.get("/post/:postId/more", moreLimiter, optionalAuth, getMorePosts);
router.get("/meta/:postId", metaLimiter, optionalAuth, getShareMeta); // optionalAuth → private posts stay private
// ✅ NEW: jaintva.com/post/:id → (Render rewrite) → yahan. Browser + WhatsApp dono yahi page lete hain,
// isliye per-IP limit nahi (sab request Render ke proxy se aati hain); meta 5 min cache me hai
router.get("/page/:postId", optionalAuth, getSharePage); // optionalAuth → private posts stay private

module.exports = router;
