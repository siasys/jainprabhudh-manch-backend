// routes/messageRoutes.js
const express = require("express");
const {
  createMessage,
  getAllMessages,
  getMessageById,
  getMessages,
  getUnreadMessagesCount,
  deleteMessagesBySenderId,
  updateMessagesBySenderId,
  deleteMessageById,
  sendImageMessage,
  updateMessageById,
  getConversations,
  getConversation,
  clearAllMessagesBetweenUsers,
  blockUnblockUser,
  broadcastMessage,
  getBlockStatus,
  deleteMessageOnlyForMe,
  sharePost,
  markMessagesRead,
} = require("../../controller/SocialMediaControllers/messageController");
// 2.2.7: emoji reactions + report a chat message
const {
  reactToMessage,
  reportMessage,
} = require("../../controller/SocialMediaControllers/messageReactionController");
const { authenticate } = require("../../middlewares/authMiddlewares");
const upload = require("../../middlewares/upload");
const { param } = require("express-validator");
const router = express.Router();
const { chatImageUpload } = require("../../middlewares/upload");
// Apply authentication middleware to all routes
const jwt = require("jsonwebtoken");
const authOnce = (req, res, next) => {
  try {
    const token = (req.headers.authorization || "").split(" ")[1];
    const decoded = token ? jwt.verify(token, process.env.JWT_SECRET) : null;
    if (decoded && req.user && String(req.user._id) === String(decoded._id)) {
      return next(); // user pehle se load hai, DB call skip
    }
  } catch (e) {}
  return authenticate(req, res, next);
};
router.use(authOnce);

// 2.2.7 build 80: a chat or inbox can be read only by its own account
const { requireSelf, requireSelfAmong } = require("../../utils/ownership");
const selfParam = requireSelf((req) => req.params.userId, "messages");

// Create a new message
router.post("/create", createMessage);
router.post("/share-post", sharePost);
router.get(
  "/",
  requireSelfAmong((req) => [req.query.sender, req.query.receiver], "messages"),
  getMessages,
);
// Send an image message
router.post("/send-image", chatImageUpload, sendImageMessage);
router.post("/broadcast", broadcastMessage);
// 2.2.7: { emoji } sets my reaction ("" / null removes it); report a message
router.post("/react/:messageId", reactToMessage);
router.post("/report/:messageId", reportMessage);
// ✅ NEW: chat kholne par unread messages ko read mark karta hai.
// Frontend pehle se ye call kar raha tha, par route missing hone se 404 aa rahi thi.
router.post("/mark-read", markMessagesRead);
// Get all messages for a user
router.get("/:userId", selfParam, getAllMessages);
router.get("/conversation/:userId", selfParam, getConversation);
router.get(
  "/conversations/:userId",
  [param("userId").isMongoId().withMessage("Invalid user ID")],
  selfParam,
  getConversations,
);
// Get a specific message by its ID
router.get("/:messageId", getMessageById);
router.get("/block-status/:userId/:targetUserId", selfParam, getBlockStatus);

router.delete("/delete", deleteMessageById);
router.delete("/delete-onlyme", deleteMessageOnlyForMe);

router.patch("/clear/:receiverId", clearAllMessagesBetweenUsers);

// Update messages by senderId
router.put("/update/:messageId", updateMessageById);
router.patch("/block-unblock", blockUnblockUser);
// Get unread messages count
router.get("/unread/:userId", selfParam, getUnreadMessagesCount);
router.get(
  "/conversations/:userId",
  [param("userId").isMongoId().withMessage("Invalid user ID")],
  getConversations,
);

module.exports = router;
