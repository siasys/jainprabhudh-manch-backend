// Explore search routes (Jaintva 2.2.0). Mounted at /api/search with auth.
const express = require("express");
const {
  search,
  locationPosts,
} = require("../controller/SocialMediaControllers/searchController");

const router = express.Router();

router.get("/location-posts", locationPosts);
router.get("/", search);

module.exports = router;
