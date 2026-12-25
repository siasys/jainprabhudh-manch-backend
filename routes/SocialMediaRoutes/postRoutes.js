const express = require('express');
const {
  createPost,
  getAllPosts,
  likePost,
  unlikePost,
  deletePost,
  getPostsByUser,
  getPostById,
  addComment,
  addReply,
  toggleLike,
  getReplies,
  editPost,
  hidePost,
  unhidePost,
  getCombinedFeed,
  getCombinedFeedOptimized,
  getLikedUsers,
  getPostViewers,
  searchHashtags,
  likeComment,
  likeReply,
  sharePost,
  deleteComment,
  deleteReply,
  voteOnPoll,
  getAllVideoPosts,
  toggleSavePost,
  updateWatchTime,
  getCollabPostsByUser,
  getMyScheduledPosts,
  setPostInterest,
} = require("../../controller/SocialMediaControllers/postController");
const {
  getRecommendedVideos,
  getRecommendedFeed,
  postViews,
} = require("../../controller/SocialMediaControllers/recommendationController");
const { authMiddleware } = require('../../middlewares/authMiddlewares');
const { optionalAuth } = require('../../middlewares/optionalAuth');
const rateLimit = require('express-rate-limit');

const router = express.Router();
// ✅ NEW: optionalAuth → guests see only public posts, logged-in users see
// what their privacy settings allow (utils/visibility.js)
// 2.2.7 build 80: a malformed post id is a 400, not a server error (500)
router.param("postId", (req, res, next, value) => {
  if (!require("mongoose").Types.ObjectId.isValid(String(value))) {
    return res.status(400).json({ success: false, message: "Invalid post id" });
  }
  return next();
});
router.get("/videos", optionalAuth, getAllVideoPosts);

router.get("/:postId", optionalAuth, getPostById);
// router.get("/public/:postId", getPostById);
// Apply authentication middleware to all routes
router.use(authMiddleware);

// 2.2.7 build 80: the acting user always comes from the token. A body/query
// userId (or sanghId) that is not the caller's own is refused, so nobody can
// like, comment, delete or edit as someone else.
const { requireSelf, isSelf } = require("../../utils/ownership");
const bodyUserIsMe = requireSelf((req) => req.body && req.body.userId, "account");
const deleterIsMe = (req, res, next) => {
  const { userId, sanghId } = req.query || {};
  const claimed = sanghId || userId;
  if (!claimed || !isSelf(req, claimed)) {
    return res.status(403).json({ success: false, error: "Unauthorized to delete this post" });
  }
  return next();
};
// Comment / reply text: a string, not empty, at most 2,200 characters
const MAX_COMMENT = 2200;
const textField = (name) => (req, res, next) => {
  const v = req.body && req.body[name];
  if (typeof v !== "string" || !v.trim()) {
    return res.status(400).json({ success: false, message: `${name} must be text` });
  }
  if (v.length > MAX_COMMENT) {
    return res.status(400).json({ success: false, message: `Comment is too long (max ${MAX_COMMENT} characters)` });
  }
  return next();
};

// Recommendation feed (new app versions). The old GET /videos and GET / stay
// unchanged for app versions already installed.
router.post("/videos/recommended", getRecommendedVideos);
router.post("/feed/recommended", getRecommendedFeed);
router.post("/views", postViews);
// Rate limiting for post creation
const postCreationLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // limit each user to 5 posts per 15 minutes
    message: {
      success: false,
      message: 'Too many posts created. Please try again later.'
    },
    standardHeaders: true,
    keyGenerator: (req) => req.user ? req.user.id : req.ip
  });

router.post('/create', createPost, postCreationLimiter);
router.post("/:postId/share", sharePost);
router.post("/:postId/save", toggleSavePost);
router.post("/:postId/interest", setPostInterest); // ✅ NEW: Minis interested / not interested

router.get('/', getAllPosts);
router.get('/combined-feed', getCombinedFeed);
router.get('/hashtags/search', searchHashtags);
// Get optimized combined feed with cursor-based pagination
router.get('/combined-feed-optimized', getCombinedFeedOptimized);

router.put('/:postId/unlike', unlikePost); // Unlike a post
router.delete('/:postId', deleterIsMe, deletePost); // Delete a post
router.get('/user/:userId/posts', getPostsByUser);
router.get("/user/:userId/collab-posts", getCollabPostsByUser);
router.get("/scheduled/me", getMyScheduledPosts);

router.get('/:postId/likes', getLikedUsers);
router.get('/:postId/viewers', getPostViewers); // owner only
// routes/postRoutes.js
router.post('/:postId/vote', voteOnPoll);
router.post('/comment', bodyUserIsMe, textField('commentText'), addComment);
router.post('/comment/reply', bodyUserIsMe, textField('replyText'), addReply);
router.post('/like-comment', bodyUserIsMe, likeComment);
router.post('/like-reply', bodyUserIsMe, likeReply);
router.post('/deleteComment', bodyUserIsMe, deleteComment);
router.post('/deleteReply', bodyUserIsMe, deleteReply);
router.put('/:postId/like', bodyUserIsMe, toggleLike);
router.put('/:postId', editPost);
router.get('/comments/:commentId/replies', getReplies);

// Visibility routes
router.put('/:postId/hide', hidePost);
router.put('/:postId/unhide', unhidePost);
router.patch("/watch-time", updateWatchTime);


module.exports = router;
