// ✅ NEW: Close friends list (used by post & story privacy "close_friends").
const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const User = require("../../model/UserRegistrationModels/userModel");

const USER_FIELDS =
  "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus";

const validIds = (list) =>
  [...new Set((Array.isArray(list) ? list : [list]).map(String))].filter((id) =>
    mongoose.Types.ObjectId.isValid(id),
  );

// GET /friendship/close-friends
const getCloseFriends = asyncHandler(async (req, res) => {
  const me = await User.findById(req.user._id)
    .select("closeFriends")
    .populate("closeFriends", USER_FIELDS)
    .lean();
  res.status(200).json({
    success: true,
    count: me?.closeFriends?.length || 0,
    closeFriends: me?.closeFriends || [],
  });
});

// PUT /friendship/close-friends  { userIds: [...] } — replaces the whole list
const setCloseFriends = asyncHandler(async (req, res) => {
  const ids = validIds(req.body?.userIds || []).filter(
    (id) => id !== String(req.user._id),
  );
  await User.updateOne({ _id: req.user._id }, { $set: { closeFriends: ids } });
  res.status(200).json({ success: true, count: ids.length, closeFriends: ids });
});

// POST /friendship/close-friends/:userId
const addCloseFriend = asyncHandler(async (req, res) => {
  const [id] = validIds(req.params.userId);
  if (!id || id === String(req.user._id)) {
    return res.status(400).json({ success: false, message: "Invalid user" });
  }
  await User.updateOne({ _id: req.user._id }, { $addToSet: { closeFriends: id } });
  res.status(200).json({ success: true, message: "Added to close friends" });
});

// DELETE /friendship/close-friends/:userId
const removeCloseFriend = asyncHandler(async (req, res) => {
  const [id] = validIds(req.params.userId);
  if (!id) {
    return res.status(400).json({ success: false, message: "Invalid user" });
  }
  await User.updateOne({ _id: req.user._id }, { $pull: { closeFriends: id } });
  res.status(200).json({ success: true, message: "Removed from close friends" });
});

module.exports = {
  getCloseFriends,
  setCloseFriends,
  addCloseFriend,
  removeCloseFriend,
};
