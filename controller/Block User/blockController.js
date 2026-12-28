// 2.2.5 (blocking): block / unblock now go through utils/blockSync so the
// Block collection and User.blockedUsers (chat) never disagree. Request and
// response shapes are the same as before, so older app builds keep working.
const { applyBlock, removeBlock, isBlockedByMe, listBlocked } = require("../../utils/blockSync");

// Block a user
exports.blockUser = async (req, res) => {
  try {
    const { blockedUserId } = req.body || {};
    const result = await applyBlock(req.user._id, blockedUserId);
    if (!result.ok) return res.status(result.status).json({ message: result.message });

    if (result.already) {
      // same reply as before; the chat list is synced above anyway
      return res.status(400).json({ message: "User already blocked", alreadyBlocked: true });
    }
    res.status(201).json({ message: "User blocked successfully", block: result.block });
  } catch (error) {
    console.error("Block error:", error);
    res.status(500).json({ message: "Something went wrong" });
  }
};

// Unblock a user
exports.unblockUser = async (req, res) => {
  try {
    const { blockedUserId } = req.params;
    const result = await removeBlock(req.user._id, blockedUserId);
    if (!result.ok) return res.status(result.status).json({ message: result.message });
    if (!result.found) return res.status(404).json({ message: "Block not found" });
    res.status(200).json({ message: "User unblocked successfully" });
  } catch (error) {
    console.error("Unblock error:", error);
    res.status(500).json({ message: "Something went wrong" });
  }
};

// Get blocked users of logged in user (blocked from any screen, chat included)
exports.getBlockedUsers = async (req, res) => {
  try {
    const blockedUsers = await listBlocked(req.user._id);
    res.status(200).json({ blockedUsers });
  } catch (error) {
    console.error("Get blocked users error:", error);
    res.status(500).json({ message: "Something went wrong" });
  }
};

exports.isUserBlockedByMe = async (req, res) => {
  try {
    const isBlocked = await isBlockedByMe(req.user._id, req.params.userId);
    res.status(200).json({ isBlocked });
  } catch (error) {
    console.error("Check block error:", error);
    res.status(500).json({ message: "Something went wrong" });
  }
};
