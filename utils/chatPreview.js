// 31 Dec 2026: what the chat list row says when the last message is not
// plain text. Before, a shared post or Mini had an empty text and the app
// showed "[Attachment]". The list (GET /messages/conversation/:userId) now
// also sends previewKind (+ storyText); older apps ignore the new fields.
// Same rules as the app's Utils/chatListUpdate.js previewKindOf.
//
// previewKind: "mini" (a shared Mini = a post with a video), "post",
// "story_reply", "story_comment", "photo", or null (plain text).

const previewKindOf = (msg) => {
  const m = msg || {};
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (m.post) {
    return atts.some((a) => a && a.type === "video") ? "mini" : "post";
  }
  if (m.storyReply && m.storyReply.story) {
    return m.storyReply.kind === "comment" ? "story_comment" : "story_reply";
  }
  if (atts.some((a) => a && a.type === "image")) return "photo";
  return null;
};

module.exports = { previewKindOf };
