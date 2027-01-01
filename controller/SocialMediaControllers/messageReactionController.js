// 2.2.7 (chat): emoji reactions and reports on 1:1 chat messages.
//
//   POST /api/messages/react/:messageId   body { emoji }   emoji = "" / null removes
//   POST /api/messages/report/:messageId  body { reason, details? }
//
// Reactions SET a value (they do not toggle), so a double tap or a retry on a
// bad network can never flip the reaction back. One reaction per person per
// message (like WhatsApp / Telegram's free tier): a new emoji replaces the old.
// Both people in the chat get the new list live on the socket event
// "messageReaction" { messageId, reactions }.
const mongoose = require("mongoose");
const { Message, encrypt } = require("../../model/SocialMediaModels/messageModel");
const MessageReport = require("../../model/SocialMediaModels/MessageReport");
const { MESSAGE_REPORT_REASONS } = MessageReport;
const User = require("../../model/UserRegistrationModels/userModel");
const { getIo } = require("../../websocket/socket");

// Keep in step with the app: src/components/chat/messageReactions.js
const CHAT_REACTIONS = ["❤️", "👍", "😂", "😮", "😢", "🙏", "🔥"];

const idOf = (v) => (v && v._id ? String(v._id) : String(v || ""));

// Loads the message and checks the caller may act on it. Returns
// { msg } or { code, message } for the error response.
async function loadForParticipant(messageId, userId) {
  if (!mongoose.Types.ObjectId.isValid(messageId)) {
    return { code: 400, message: "Invalid message id" };
  }
  const msg = await Message.findById(messageId);
  if (!msg) return { code: 404, message: "Message not found" };
  const uid = String(userId);
  const sender = idOf(msg.sender);
  const receiver = idOf(msg.receiver);
  if (uid !== sender && uid !== receiver) {
    return { code: 403, message: "You are not part of this chat" };
  }
  if ((msg.deletedBy || []).some((d) => String(d) === uid)) {
    return { code: 404, message: "Message not found" };
  }
  if (msg.deleteAt && new Date(msg.deleteAt) <= new Date()) {
    return { code: 404, message: "Message not found" };
  }
  return { msg, sender, receiver, uid };
}

exports.reactToMessage = async (req, res) => {
  try {
    const { messageId } = req.params;
    const raw = req.body ? req.body.emoji : undefined;
    const emoji = raw === null || raw === undefined ? "" : String(raw).trim();
    if (emoji && !CHAT_REACTIONS.includes(emoji)) {
      return res
        .status(400)
        .json({ success: false, message: "This reaction is not supported" });
    }

    const found = await loadForParticipant(messageId, req.user._id);
    if (!found.msg) {
      return res
        .status(found.code)
        .json({ success: false, message: found.message });
    }
    const { msg, sender, receiver, uid } = found;

    // Same block rule as sending a message: no reactions while either
    // person has blocked the other.
    const other = uid === sender ? receiver : sender;
    const [me, them] = await Promise.all([
      User.findById(uid).select("blockedUsers").lean(),
      User.findById(other).select("blockedUsers").lean(),
    ]);
    const blocked =
      (me?.blockedUsers || []).some((b) => String(b) === other) ||
      (them?.blockedUsers || []).some((b) => String(b) === uid);
    if (blocked) {
      return res.status(403).json({
        success: false,
        message: "You can't react in this chat",
      });
    }

    // Atomic: drop my old reaction, then add the new one (if any). Two
    // updates so concurrent reactions by the other person are never lost.
    const userOid = new mongoose.Types.ObjectId(uid);
    await Message.updateOne(
      { _id: msg._id },
      { $pull: { reactions: { user: userOid } } },
    );
    if (emoji) {
      // only if I have none now: two quick requests from the same phone
      // can never leave two reactions of mine
      await Message.updateOne(
        { _id: msg._id, "reactions.user": { $ne: userOid } },
        {
          $push: {
            reactions: { user: userOid, emoji, createdAt: new Date() },
          },
        },
      );
    }
    const fresh = await Message.findById(msg._id).select("reactions").lean();
    const reactions = (fresh?.reactions || []).map((r) => ({
      user: String(r.user),
      emoji: r.emoji,
      createdAt: r.createdAt,
    }));

    try {
      getIo()
        .to(sender)
        .to(receiver)
        .emit("messageReaction", { messageId: String(msg._id), reactions });
    } catch (e) {
      // socket not ready (tests / cold start): the HTTP answer still has it
    }

    return res.status(200).json({
      success: true,
      message: emoji ? "Reaction saved" : "Reaction removed",
      data: { messageId: String(msg._id), reactions },
    });
  } catch (error) {
    console.error("reactToMessage error:", error);
    return res
      .status(500)
      .json({ success: false, message: "Could not save the reaction" });
  }
};

exports.reportMessage = async (req, res) => {
  try {
    const { messageId } = req.params;
    const reason = String(req.body?.reason || "").trim();
    const details = String(req.body?.details || "").trim().slice(0, 500);
    if (!MESSAGE_REPORT_REASONS.includes(reason)) {
      return res
        .status(400)
        .json({ success: false, message: "Choose a reason" });
    }

    const found = await loadForParticipant(messageId, req.user._id);
    if (!found.msg) {
      return res
        .status(found.code)
        .json({ success: false, message: found.message });
    }
    const { msg, sender, uid } = found;
    if (sender === uid) {
      return res.status(400).json({
        success: false,
        message: "You can't report your own message",
      });
    }

    const already = await MessageReport.findOne({
      message: msg._id,
      reportedBy: uid,
    }).lean();
    if (already) {
      return res.status(409).json({
        success: false,
        alreadyReported: true,
        message: "You have already reported this message",
      });
    }

    // findById runs the "findOne" hook, so msg.message is plain text here;
    // store it encrypted again, like the chat.
    const text = msg.message || "";
    let storedText = "";
    try {
      storedText = text ? encrypt(text) : "";
    } catch (e) {
      storedText = "";
    }

    let report;
    try {
      report = await MessageReport.create({
        message: msg._id,
        reportedBy: uid,
        reportedUser: sender,
        reason,
        details,
        messageText: storedText,
        attachmentUrl: msg.attachments?.[0]?.url || null,
        messageCreatedAt: msg.createdAt || null,
      });
    } catch (e) {
      if (e && e.code === 11000) {
        return res.status(409).json({
          success: false,
          alreadyReported: true,
          message: "You have already reported this message",
        });
      }
      throw e;
    }

    return res.status(201).json({
      success: true,
      message: "Report submitted",
      data: { reportId: String(report._id) },
    });
  } catch (error) {
    console.error("reportMessage error:", error);
    return res
      .status(500)
      .json({ success: false, message: "Could not send the report" });
  }
};

exports.CHAT_REACTIONS = CHAT_REACTIONS;
