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
router.get("/videos", optionalAuth, getAllVideoPosts);

router.get("/:postId", optionalAuth, getPostById);
// router.get("/public/:postId", getPostById);
// Apply authentication middleware to all routes
router.use(authMiddleware);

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
router.delete('/:postId', deletePost); // Delete a post
router.get('/user/:userId/posts', getPostsByUser);
router.get("/user/:userId/collab-posts", getCollabPostsByUser);
router.get("/scheduled/me", getMyScheduledPosts);

router.get('/:postId/likes', getLikedUsers);
// routes/postRoutes.js
router.post('/:postId/vote', voteOnPoll);
router.post('/comment', addComment);
router.post('/comment/reply', addReply);
router.post('/like-comment', likeComment);
router.post('/like-reply', likeReply);
router.post('/deleteComment', deleteComment);
router.post('/deleteReply', deleteReply);
router.put('/:postId/like', toggleLike);
router.put('/:postId', editPost);
router.get('/comments/:commentId/replies', getReplies);

// Visibility routes
router.put('/:postId/hide', hidePost);
router.put('/:postId/unhide', unhidePost);
router.patch("/watch-time", updateWatchTime);


module.exports = router;
