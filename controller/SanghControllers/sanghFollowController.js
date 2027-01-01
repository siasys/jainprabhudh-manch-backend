// Sangh follow / unfollow / "which Sanghs do I follow" (2.2.7 API check).
//
// Why a new file: the old followSangh / unfollowSangh loaded the whole Sangh
// and called sangh.save(). That re-validates every member, panch and team
// entry, so one old member row with a missing required field made Follow
// fail with 500 for everyone. Unfollow also never removed the Sangh from the
// user's followedSanghs. And the app asks GET /following/:userId (Home and
// Minis post menus), which did not exist, so the menu always showed
// "Follow" and tapping it on a followed Sangh failed with "Already following".
//
// These handlers use single atomic updates (no full-document save, safe on
// rapid double taps) and keep both sides in step.

const mongoose = require("mongoose");
const asyncHandler = require("express-async-handler");
const HierarchicalSangh = require("../../model/SanghModels/hierarchicalSanghModel");
const User = require("../../model/UserRegistrationModels/userModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));

const followersCount = async (sanghId) => {
  const rows = await HierarchicalSangh.aggregate([
    { $match: { _id: new mongoose.Types.ObjectId(String(sanghId)) } },
    { $project: { n: { $size: { $ifNull: ["$followers", []] } } } },
  ]);
  return rows[0]?.n || 0;
};

// POST /api/hierarchical-sangh/:sanghId/follow
const followSangh = asyncHandler(async (req, res) => {
  const { sanghId } = req.params;
  if (!isId(sanghId)) return res.status(400).json({ success: false, message: "Invalid Sangh id" });
  const userId = req.user._id;

  // Only add when not there yet: two quick taps can't both succeed.
  const r = await HierarchicalSangh.updateOne(
    { _id: sanghId, followers: { $ne: userId } },
    { $addToSet: { followers: userId } },
  );
  if (!r.matchedCount) {
    const exists = await HierarchicalSangh.exists({ _id: sanghId });
    if (!exists) return res.status(404).json({ success: false, message: "Sangh not found" });
    // already following: make sure the user side matches too
    await User.updateOne({ _id: userId }, { $addToSet: { followedSanghs: sanghId } });
    return res.status(400).json({ success: false, message: "Already following" });
  }
  await User.updateOne({ _id: userId }, { $addToSet: { followedSanghs: sanghId } });
  return res.status(200).json({
    success: true,
    message: "Followed successfully",
    followersCount: await followersCount(sanghId),
  });
});

// POST /api/hierarchical-sangh/:sanghId/unfollow
const unfollowSangh = asyncHandler(async (req, res) => {
  const { sanghId } = req.params;
  if (!isId(sanghId)) return res.status(400).json({ success: false, message: "Invalid Sangh id" });
  const userId = req.user._id;

  const r = await HierarchicalSangh.updateOne({ _id: sanghId }, { $pull: { followers: userId } });
  if (!r.matchedCount) return res.status(404).json({ success: false, message: "Sangh not found" });
  await User.updateOne({ _id: userId }, { $pull: { followedSanghs: sanghId } });
  return res.status(200).json({
    success: true,
    message: "Unfollowed successfully",
    followersCount: await followersCount(sanghId),
  });
});

// GET /api/hierarchical-sangh/following/:userId
// -> { success, count, followingSanghs: [{ _id, name, level, sanghType, sanghImage, location }] }
// The Sangh's followers list is the source of truth (it is what the Sangh
// profile counts). Small rows only: no members, posts or payments.
const getFollowingSanghs = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isId(userId)) return res.status(400).json({ success: false, message: "Invalid user id" });
  const rows = await HierarchicalSangh.find({ followers: userId, status: { $ne: "inactive" } })
    .select("name level sanghType sanghImage location.city location.state")
    .sort({ name: 1 })
    .limit(1000)
    .lean();
  const followingSanghs = rows.map((s) => ({
    _id: s._id,
    name: s.name,
    level: s.level,
    sanghType: s.sanghType || "main",
    sanghImage: s.sanghImage ? convertS3UrlToCDN(s.sanghImage) : null,
    location: s.location || {},
  }));
  return res.status(200).json({ success: true, count: followingSanghs.length, followingSanghs });
});

module.exports = { followSangh, unfollowSangh, getFollowingSanghs };
