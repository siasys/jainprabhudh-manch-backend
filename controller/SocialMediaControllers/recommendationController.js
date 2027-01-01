// Recommendation feed endpoints (see services/recommendation/index.js).
// The user always comes from the auth token, never from the request body or URL.
const { recommend, recordViews } = require("../../services/recommendation");
const { successResponse, errorResponse } = require("../../utils/apiResponse");

const userIdOf = (req) => (req.user?._id ? String(req.user._id) : null);

const feedHandler = (surface, message) => async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return errorResponse(res, "Not authorized", 401);
  try {
    const { limit, excludeIds } = req.body || {};
    const { posts, hasMore } = await recommend({
      userId,
      surface,
      limit,
      excludeIds,
    });
    return successResponse(
      res,
      { posts, pagination: { hasMore, nextCursor: null } },
      message,
    );
  } catch (err) {
    console.error(`❌ recommended ${surface} feed failed:`, err);
    return errorResponse(res, "Failed to fetch posts", 500, err.message);
  }
};

// POST /posts/videos/recommended  { limit?, excludeIds? }
const getRecommendedVideos = feedHandler(
  "minis",
  "Recommended videos fetched successfully",
);

// POST /posts/feed/recommended  { limit?, excludeIds? }
const getRecommendedFeed = feedHandler(
  "home",
  "Recommended posts fetched successfully",
);

// POST /posts/views  { views: [{ postId, surface, watchSec, durationSec, completed }] }
const postViews = async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return errorResponse(res, "Not authorized", 401);
  const views = req.body?.views;
  if (!Array.isArray(views)) {
    return errorResponse(res, "views must be an array", 400);
  }
  try {
    const { recorded } = await recordViews(userId, views);
    return successResponse(res, { recorded }, "Views recorded");
  } catch (err) {
    console.error("❌ recording views failed:", err);
    return errorResponse(res, "Failed to record views", 500, err.message);
  }
};

module.exports = { getRecommendedVideos, getRecommendedFeed, postViews };
