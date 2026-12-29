// 2.2.8 item 18: a reply / comment on a story shows that story in the chat
// (a small card), and tapping it opens the story in the app.
//
// When the message is sent, a snapshot of the story item is kept on the
// message (storyReply). When messages are read, each card is told whether
// the reader can still open it: the item must exist, not be deleted, be
// under 24 hours old, and the reader must be allowed to see it (same rules
// as the story row, item 17).
const mongoose = require("mongoose");
const { canViewStoryItem, loadViewerContext, loadPrivateOwnerIds } = require("./visibility");

const STORY_LIFE_MS = 24 * 60 * 60 * 1000;
const isId = (v) => !!v && mongoose.Types.ObjectId.isValid(String(v));
const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : "");

const previewOf = (item) => {
  const type = item.type || "image";
  const thumbnail =
    type === "video"
      ? item.thumbnail || null
      : type === "text"
        ? null
        : item.small || item.medium || item.url || null;
  const style = item.textStyle || {};
  return {
    mediaType: type,
    thumbnail,
    textPreview: type === "text" ? String(item.text || "").slice(0, 120) : "",
    background:
      (Array.isArray(style.gradientColors) && style.gradientColors[0]) ||
      style.backgroundColor ||
      "",
  };
};

/**
 * The storyReply to keep on a new message, or null when the message is not
 * about a story the sender may see, or the receiver is not its owner.
 */
const buildStoryReply = async ({ storyId, mediaId, kind, text, senderId, receiverId, thumbnailHint }) => {
  if (!isId(storyId)) return null;
  const Story = require("../model/SocialMediaModels/storyModel");
  const story = await Story.findById(storyId).select("userId isSanghStory media").lean();
  if (!story) return null;
  if (idOf(story.userId) !== String(receiverId)) return null;
  const live = (story.media || []).filter((m) => m && !m.isDeleted);
  let item = isId(mediaId) ? live.find((m) => String(m._id) === String(mediaId)) : null;
  // older app versions send no item id: find it by the picture they sent,
  // else take the newest item
  if (!item && !isId(mediaId)) {
    item =
      (thumbnailHint && live.find((m) => [m.url, m.small, m.medium, m.large].includes(thumbnailHint))) ||
      live[live.length - 1] ||
      null;
  }
  if (!item) return null;
  const [ctx, privateOwners] = await Promise.all([
    loadViewerContext(senderId),
    loadPrivateOwnerIds([story.userId]),
  ]);
  if (!canViewStoryItem(item, story, ctx, privateOwners)) return null;
  return {
    story: story._id,
    media: item._id,
    owner: story.userId,
    kind: kind === "comment" ? "comment" : "reply",
    text: String(text || "").slice(0, 1000),
    ...previewOf(item),
  };
};

/**
 * Adds storyReply.available (and reason when not) to the messages the
 * reader gets. reason: deleted | expired | hidden.
 */
const attachStoryState = async (messages, viewerId, now = Date.now()) => {
  const withStory = (messages || []).filter((m) => m && m.storyReply && m.storyReply.story);
  if (!withStory.length) return messages;
  const Story = require("../model/SocialMediaModels/storyModel");
  const ids = [...new Set(withStory.map((m) => idOf(m.storyReply.story)))].filter(isId);
  const stories = await Story.find({ _id: { $in: ids } })
    .select("userId isSanghStory media")
    .lean();
  const byId = new Map(stories.map((s) => [String(s._id), s]));
  const owners = [...new Set(stories.map((s) => idOf(s.userId)))];
  const [ctx, privateOwners] = await Promise.all([
    loadViewerContext(viewerId),
    loadPrivateOwnerIds(owners),
  ]);
  withStory.forEach((m) => {
    const r = { ...m.storyReply };
    const story = byId.get(idOf(r.story));
    const item = story && (story.media || []).find((x) => String(x._id) === idOf(r.media));
    let reason = null;
    if (!story || !item || item.isDeleted) reason = "deleted";
    else if (now - new Date(item.createdAt || 0).getTime() > STORY_LIFE_MS) reason = "expired";
    else if (!canViewStoryItem(item, story, ctx, privateOwners)) reason = "hidden";
    r.available = !reason;
    if (reason) {
      r.reason = reason;
      // the picture of a removed / hidden story is not handed out any more
      if (reason !== "expired") r.thumbnail = null;
      if (reason !== "expired") r.textPreview = "";
    }
    m.storyReply = r;
  });
  return messages;
};

module.exports = { buildStoryReply, attachStoryState, STORY_LIFE_MS };
