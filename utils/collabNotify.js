// 2.2.8 item 12: collaboration notifications for posts and Minis.
//
// One place for the invite (create, edit, scheduled post going live) and
// for the owner's "accepted / declined" notice:
//  - the text says "mini" for a video post and "post" otherwise,
//  - exactly one invite per person per post (an older copy is replaced, so
//    re-inviting after an edit does not leave two Accept buttons),
//  - it arrives live (socket "newNotification") as well as the push that
//    the Notification model sends when it is saved.
const Notification = require("../model/SocialMediaModels/notificationModel");

const idStr = (v) => (v && v._id ? String(v._id) : v ? String(v) : "");

/** A post with a video is shown in Minis, so it is a "mini". */
const isMini = (post) =>
  !!post &&
  (post.contentType === "reel" ||
    (Array.isArray(post.media) && post.media.some((m) => m && m.type === "video")));

const postWord = (post) => (isMini(post) ? "mini" : "post");

const inviteText = (post) => `invited you to collaborate on a ${postWord(post)}`;

const answerText = (post, accepted) =>
  accepted
    ? `accepted your invite to collaborate on your ${postWord(post)}`
    : `declined your invite to collaborate on your ${postWord(post)}`;

const emitNotification = (receiverId, notification) => {
  try {
    const { getIo } = require("../websocket/socket");
    getIo().to(String(receiverId)).emit("newNotification", notification);
  } catch (e) {
    // no socket server (scripts, tests): the push and the list still have it
  }
};

/**
 * Invites these people to collaborate on the post (one notification each).
 * The owner and repeated ids are skipped. Errors are logged, never thrown:
 * the post itself is already saved.
 */
const sendCollabInvites = async (post, senderId, receiverIds) => {
  const me = idStr(senderId);
  const ids = [...new Set((receiverIds || []).map(idStr))].filter(
    (id) => id && id !== me,
  );
  const sent = [];
  for (const rid of ids) {
    try {
      await Notification.deleteMany({
        type: "collaborator_invite",
        senderId: me,
        receiverId: rid,
        postId: post._id,
      });
      const n = await Notification.create({
        senderId: me,
        receiverId: rid,
        type: "collaborator_invite",
        postId: post._id,
        message: inviteText(post),
      });
      emitNotification(rid, n.toObject());
      sent.push(n);
    } catch (e) {
      console.log("⚠️ collab invite notif failed:", rid, e.message);
    }
  }
  return sent;
};

/** Tells the owner that a collaborator accepted or declined. */
const sendCollabAnswer = async (post, collaboratorId, ownerId, accepted) => {
  try {
    const n = await Notification.create({
      senderId: collaboratorId,
      receiverId: ownerId,
      type: accepted ? "collaborator_accepted" : "collaborator_rejected",
      postId: post._id,
      message: answerText(post, accepted),
    });
    emitNotification(ownerId, n.toObject());
    return n;
  } catch (e) {
    console.log("⚠️ collab answer notif failed:", e.message);
    return null;
  }
};

module.exports = {
  isMini,
  postWord,
  inviteText,
  answerText,
  sendCollabInvites,
  sendCollabAnswer,
};
