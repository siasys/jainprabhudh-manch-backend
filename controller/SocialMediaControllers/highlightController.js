// Story highlights + own story archive (Jaintva 2.2.0, plan item 37).
//
// POST   /api/stories/highlights               { title, cover?, storyIds: [] }
// GET    /api/stories/highlights/user/:userId
// PUT    /api/stories/highlights/:id           { title?, cover?, addStoryIds?, removeStoryIds? }
// DELETE /api/stories/highlights/:id
// GET    /api/stories/archive/me               own stories of the last 30 days
//
// storyIds are Story document ids. A story *media* id is also accepted and is
// turned into the Story that holds it.

const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Highlight = require("../../model/SocialMediaModels/highlightModel");
const Story = require("../../model/SocialMediaModels/storyModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
const { loadViewerContext, canViewItem } = require("../../utils/visibility");

const ARCHIVE_DAYS = 30;
const MAX_STORIES_PER_HIGHLIGHT = 100;
const MAX_HIGHLIGHTS_PER_USER = 50;

const OWNER_FIELDS =
  "profilePicture firstName lastName fullName accountType accountStatus sadhuName tirthName businessName username jainAadharStatus";

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));

const toIdList = (raw) => {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = list.split(",");
    }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((v) => String(v?._id || v || "").trim()).filter(isId))];
};

const cleanTitle = (t) => {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  return s.slice(0, 30);
};

/** Turns story ids and/or media ids into Story ids that belong to `ownerId`. */
const resolveOwnStoryIds = async (ids, ownerId) => {
  if (!ids.length) return [];
  const objIds = ids.map((id) => new mongoose.Types.ObjectId(id));
  const stories = await Story.find({
    userId: ownerId,
    $or: [{ _id: { $in: objIds } }, { "media._id": { $in: objIds } }],
  })
    .select("_id")
    .lean();
  return stories.map((s) => s._id);
};

/** Marks stories highlighted or not, based on whether any highlight holds them. */
const syncHighlightFlags = async (storyIds) => {
  if (!storyIds.length) return;
  const ids = storyIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  const stillUsed = await Highlight.distinct("stories", { stories: { $in: ids } });
  const used = new Set(stillUsed.map(String));
  const on = ids.filter((id) => used.has(String(id)));
  const off = ids.filter((id) => !used.has(String(id)));
  await Promise.all([
    on.length && Story.updateMany({ _id: { $in: on } }, { $set: { isHighlighted: true } }),
    off.length && Story.updateMany({ _id: { $in: off } }, { $set: { isHighlighted: false } }),
  ]);
};

/** Same story shape the story viewer uses (see getStoriesByUser). */
const shapeStory = (story, viewerCtx, isOwner) => {
  const media = (story.media || [])
    .filter((m) => !m.isDeleted)
    .filter((m) => isOwner || canViewItem(m, story.userId, viewerCtx))
    .map((m) => ({ ...m, url: m.url ? convertS3UrlToCDN(m.url) : m.url }));
  if (!media.length) return null;
  return { ...story, media };
};

const loadStories = (filter) =>
  Story.find(filter)
    .populate("userId", OWNER_FIELDS)
    .populate("sanghId", "name sanghImage")
    .populate("media.mentionUsers", "fullName profilePicture _id username jainAadharStatus")
    .lean();

const firstMediaUrl = (story) => {
  const m = (story?.media || []).find((x) => !x.isDeleted && x.url);
  if (!m) return null;
  return convertS3UrlToCDN(m.type === "video" && m.thumbnail ? m.thumbnail : m.url);
};

// POST /api/stories/highlights
const createHighlight = asyncHandler(async (req, res) => {
  const me = req.user._id;
  const title = cleanTitle(req.body.title) || "Highlights";
  const storyIds = await resolveOwnStoryIds(toIdList(req.body.storyIds), me);
  if (!storyIds.length) {
    return res
      .status(400)
      .json({ success: false, message: "Choose at least one of your stories" });
  }
  if (storyIds.length > MAX_STORIES_PER_HIGHLIGHT) {
    return res.status(400).json({
      success: false,
      message: `A highlight can have at most ${MAX_STORIES_PER_HIGHLIGHT} stories`,
    });
  }
  const count = await Highlight.countDocuments({ user: me });
  if (count >= MAX_HIGHLIGHTS_PER_USER) {
    return res.status(400).json({
      success: false,
      message: `You can have at most ${MAX_HIGHLIGHTS_PER_USER} highlights`,
    });
  }
  let cover = req.body.cover ? String(req.body.cover).trim() : null;
  if (!cover) {
    const first = await Story.findById(storyIds[0]).select("media").lean();
    cover = firstMediaUrl(first);
  }
  const highlight = await Highlight.create({ user: me, title, cover, stories: storyIds });
  await syncHighlightFlags(storyIds);
  return res.status(201).json({ success: true, highlight });
});

// GET /api/stories/highlights/user/:userId
const getUserHighlights = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isId(userId)) {
    return res.status(400).json({ success: false, message: "Invalid user id" });
  }
  const highlights = await Highlight.find({ user: userId })
    .sort({ createdAt: -1 })
    .limit(MAX_HIGHLIGHTS_PER_USER)
    .lean();
  if (!highlights.length) return res.json({ success: true, highlights: [] });

  const isOwner = String(req.user._id) === String(userId);
  const viewerCtx = isOwner ? null : await loadViewerContext(req.user._id);
  const allIds = [...new Set(highlights.flatMap((h) => (h.stories || []).map(String)))];
  const stories = await loadStories({ _id: { $in: allIds }, userId });
  const byId = new Map(stories.map((s) => [String(s._id), s]));

  const out = highlights
    .map((h) => {
      const list = (h.stories || [])
        .map((id) => byId.get(String(id)))
        .filter(Boolean)
        .map((s) => shapeStory(s, viewerCtx, isOwner))
        .filter(Boolean);
      return {
        _id: h._id,
        title: h.title,
        cover: h.cover || firstMediaUrl(list[0]) || null,
        createdAt: h.createdAt,
        stories: list,
      };
    })
    // other people do not see empty highlights
    .filter((h) => isOwner || h.stories.length > 0);

  return res.json({ success: true, highlights: out });
});

// PUT /api/stories/highlights/:id
const updateHighlight = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) {
    return res.status(400).json({ success: false, message: "Invalid highlight id" });
  }
  const highlight = await Highlight.findById(id);
  if (!highlight) {
    return res.status(404).json({ success: false, message: "Highlight not found" });
  }
  if (String(highlight.user) !== String(req.user._id)) {
    return res.status(403).json({ success: false, message: "Not your highlight" });
  }

  if (req.body.title !== undefined) {
    const t = cleanTitle(req.body.title);
    if (t) highlight.title = t;
  }
  if (req.body.cover !== undefined) {
    highlight.cover = req.body.cover ? String(req.body.cover).trim() : null;
  }

  const addIds = await resolveOwnStoryIds(toIdList(req.body.addStoryIds), req.user._id);
  const removeRaw = toIdList(req.body.removeStoryIds);
  // remove: story ids, or media ids that belong to a story in this highlight
  const removeIds = removeRaw.length
    ? await resolveOwnStoryIds(removeRaw, req.user._id)
    : [];
  const removeSet = new Set(removeIds.map(String));

  const current = (highlight.stories || []).map(String);
  const next = current.filter((s) => !removeSet.has(s));
  addIds.map(String).forEach((s) => {
    if (!next.includes(s)) next.push(s);
  });
  if (next.length > MAX_STORIES_PER_HIGHLIGHT) {
    return res.status(400).json({
      success: false,
      message: `A highlight can have at most ${MAX_STORIES_PER_HIGHLIGHT} stories`,
    });
  }
  highlight.stories = next.map((s) => new mongoose.Types.ObjectId(s));
  await highlight.save();

  const touched = [...new Set([...current, ...next])];
  await syncHighlightFlags(touched);
  return res.json({ success: true, highlight });
});

// DELETE /api/stories/highlights/:id
const deleteHighlight = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) {
    return res.status(400).json({ success: false, message: "Invalid highlight id" });
  }
  const highlight = await Highlight.findById(id).lean();
  if (!highlight) {
    return res.status(404).json({ success: false, message: "Highlight not found" });
  }
  if (String(highlight.user) !== String(req.user._id)) {
    return res.status(403).json({ success: false, message: "Not your highlight" });
  }
  await Highlight.deleteOne({ _id: id });
  // Stories become normal again (the cleanup job removes them when they are old).
  await syncHighlightFlags((highlight.stories || []).map(String));
  return res.json({ success: true });
});

// GET /api/stories/archive/me
const getMyStoryArchive = asyncHandler(async (req, res) => {
  const since = new Date(Date.now() - ARCHIVE_DAYS * 24 * 60 * 60 * 1000);
  const stories = await loadStories({
    userId: req.user._id,
    $or: [{ createdAt: { $gte: since } }, { "media.createdAt": { $gte: since } }],
  });
  const list = stories
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((s) => shapeStory(s, null, true))
    .filter(Boolean);
  return res.json({ success: true, stories: list });
});

module.exports = {
  createHighlight,
  getUserHighlights,
  updateHighlight,
  deleteHighlight,
  getMyStoryArchive,
};
