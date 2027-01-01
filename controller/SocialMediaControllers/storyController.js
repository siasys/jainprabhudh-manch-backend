const Story = require("../../model/SocialMediaModels/storyModel");
const User = require("../../model/UserRegistrationModels/userModel");
const asyncHandler = require("express-async-handler");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
const StoryReport = require("../../model/SocialMediaModels/StoryReport");
const HierarchicalSangh = require("../../model/SanghModels/hierarchicalSanghModel");
const Friendship = require("../../model/SocialMediaModels/friendshipModel");
const { containsBadWords } = require("../../utils/filterBadWords");
const Notification = require("../../model/SocialMediaModels/notificationModel");
const Block = require("../../model/Block User/Block");

const { moderateImage, moderateVideo } = require("../../utils/moderation");
const { default: mongoose } = require("mongoose");
const {
  parseVisibility,
  loadViewerContext,
  loadPrivateOwnerIds,
  canViewStoryItem,
} = require("../../utils/visibility");
const { mergeStoriesByOwner } = require("../../utils/storyGroups");

// Privacy: a story item shared with chosen people (or followers / close
// friends), or any story of a private account (2.2.8 item 17), can only be
// viewed, liked, commented or listed by its audience and its owner. Anyone
// else gets the same 404 as for a missing item.
const viewerMayUseItem = async (story, media, viewerId) => {
  const owner = story.userId?._id || story.userId;
  if (String(owner) === String(viewerId)) return true;
  const [ctx, privateOwners] = await Promise.all([
    loadViewerContext(viewerId),
    loadPrivateOwnerIds([owner]),
  ]);
  return canViewStoryItem(media, story, ctx, privateOwners);
};

const createStory = asyncHandler(async (req, res) => {
  try {
    const userId = req.user._id;
    const userType = req.user.type;

    let { type, sanghId, isSanghStory, mentionUsers, text, textStyle } =
      req.body;

    // Safely parse arrays
    const safeParse = (data) => {
      if (typeof data === "string") {
        try {
          return JSON.parse(data);
        } catch {
          return [];
        }
      }
      return data || [];
    };

    mentionUsers = safeParse(mentionUsers);
    text = safeParse(text);
    textStyle = safeParse(textStyle);

    // ✅ NEW: caption + privacy for every media item of this upload
    const { visibility, allowedUsers } = parseVisibility(req.body);
    const rawCaption = req.body.caption;
    let captionList = safeParse(rawCaption);
    if (!Array.isArray(captionList)) captionList = [String(rawCaption || "")];
    const captionAt = (i) =>
      String(captionList[i] ?? captionList[0] ?? "").slice(0, 500);
    const sharedPostId =
      req.body.sharedPostId && mongoose.Types.ObjectId.isValid(req.body.sharedPostId)
        ? new mongoose.Types.ObjectId(req.body.sharedPostId)
        : null;
    const extraFields = (i) => ({
      caption: captionAt(i),
      visibility,
      allowedUsers,
      ...(sharedPostId ? { sharedPost: sharedPostId } : {}),
    });

    // Convert uploaded files
    const mediaFiles = req.files
      ? req.files.map((file) => ({
          location: file.location,
          type: type || "image",
          variants: file.variants || null, // ✅ NEW (2.2.0) photo copies
          // ✅ NEW (2.2.6): video first frame, uploaded by uploadToS3.
          // It was made but never saved, so video stories had no thumbnail.
          thumbnailUrl: file.thumbnailUrl || null,
        }))
      : [];

    if (mediaFiles.length === 0 && !text?.length) {
      return res
        .status(400)
        .json({ success: false, message: "Media or text required" });
    }

    const mediaArray = [];

    // ✅ Handle media files
    for (const [index, file] of mediaFiles.entries()) {
      const cdnUrl = convertS3UrlToCDN(file.location);
      const mediaText = Array.isArray(text) ? text[index] || "" : text || "";
      const mediaMentions = Array.isArray(mentionUsers[index])
        ? mentionUsers[index]
            .filter((id) => mongoose.Types.ObjectId.isValid(id))
            .map((id) => new mongoose.Types.ObjectId(id))
        : [];

      const sizes = {};
      ["small", "medium", "large"].forEach((k) => {
        if (file.variants?.[k]) sizes[k] = convertS3UrlToCDN(file.variants[k]);
      });
      mediaArray.push({
        url: cdnUrl,
        ...sizes,
        ...(file.thumbnailUrl
          ? { thumbnail: convertS3UrlToCDN(file.thumbnailUrl) }
          : {}),
        type: file.type,
        text: mediaText,
        textStyle: Array.isArray(textStyle)
          ? textStyle[index] || {}
          : textStyle || {},
        mentionUsers: mediaMentions,
        ...extraFields(index),
        createdAt: new Date(),
      });
    }

    // ✅ Handle text-only story
    if (mediaArray.length === 0 && text?.length > 0) {
      mediaArray.push({
        url: "",
        type: "text",
        text: Array.isArray(text) ? text[0] : text || "",
        textStyle: Array.isArray(textStyle)
          ? textStyle[0] || {}
          : textStyle || {},
        mentionUsers: Array.isArray(mentionUsers[0])
          ? mentionUsers[0]
              .filter((id) => mongoose.Types.ObjectId.isValid(id))
              .map((id) => new mongoose.Types.ObjectId(id))
          : [],
        ...extraFields(0),
        createdAt: new Date(),
      });
    }

    // 🔎 Check if existing story in last 24h
    // One story ring per person: new media goes into the person's NEWEST
    // record that is still open (made in the last 24 h, not in a highlight),
    // and for a Sangh story only into that same Sangh's record. The 24 h
    // window stays: getAllStories / getStoriesByUser read records of the
    // last 48 h only, and it keeps one record from growing for ever. Two
    // live records can still exist (after a highlight, or across the 24 h
    // line); the feed merges them into one entry (mergeStoriesByOwner).
    const existingStory = await Story.findOne({
      userId,
      isSanghStory: isSanghStory === "true",
      ...(isSanghStory === "true" && sanghId && mongoose.Types.ObjectId.isValid(sanghId)
        ? { sanghId }
        : {}),
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      // ✅ NEW (2.2.0): new media never goes into a story that is already in a highlight
      isHighlighted: { $ne: true },
    }).sort({ createdAt: -1 });

    let savedStory;

    if (existingStory) {
      existingStory.media.push(...mediaArray);
      savedStory = await existingStory.save();
    } else {
      const newStory = new Story({
        userId,
        sanghId: isSanghStory === "true" ? sanghId : null,
        isSanghStory: isSanghStory === "true",
        media: mediaArray,
      });
      savedStory = await newStory.save();
    }

    // 🔄 Update references
    if (userType === "user") {
      await User.findByIdAndUpdate(userId, { story: savedStory._id });
    } else if (userType === "sangh" && sanghId) {
      await HierarchicalSangh.findByIdAndUpdate(sanghId, {
        $addToSet: { stories: savedStory._id },
      });
    }

    // 2.2.5: the mention text no longer carries the sender's name (it went
    // stale after a rename); the app and the push title use the live name.

    const allMentionedUserIds = new Set();
    // mediaItem ka index track karo taaki mediaId mil sake
    const mentionMediaMap = new Map(); // userId -> mediaId

    for (const [index, mediaItem] of mediaArray.entries()) {
      if (Array.isArray(mediaItem.mentionUsers)) {
        for (const mentionedId of mediaItem.mentionUsers) {
          const mentionedIdStr = mentionedId.toString();
          if (mentionedIdStr !== userId.toString()) {
            allMentionedUserIds.add(mentionedIdStr);
            // Saved story ke media ka _id lo
            const savedMedia =
              savedStory.media[
                existingStory
                  ? savedStory.media.length - mediaArray.length + index
                  : index
              ];
            mentionMediaMap.set(mentionedIdStr, savedMedia?._id || null);
          }
        }
      }
    }

    // 2.2.7 story mentions: Notification.insertMany() does NOT run the
    // schema's post("save") hook, so mentioned people got a row in the
    // Notifications list but never a push. Notification.create() saves each
    // one through save(), which sends the push (with storyId + mediaId, so
    // tapping it opens exactly this story item).
    // Also: the story is already saved here, so a notification error must
    // not turn the upload into a 500 (the app would say "failed" and the
    // user would post the same story twice).
    if (allMentionedUserIds.size > 0) {
      try {
        const mediaById = new Map(
          savedStory.media.map((m) => [String(m._id), m]),
        );
        // People who blocked the poster (or were blocked) are never notified.
        const blockRels = await Block.find({
          $or: [
            { blocker: userId, blocked: { $in: [...allMentionedUserIds] } },
            { blocked: userId, blocker: { $in: [...allMentionedUserIds] } },
          ],
        })
          .select("blocker blocked")
          .lean();
        const blockedIds = new Set(
          blockRels.map((r) =>
            String(r.blocker) === String(userId)
              ? String(r.blocked)
              : String(r.blocker),
          ),
        );
        const receivers = [];
        const privateOwners = await loadPrivateOwnerIds([userId]);
        for (const mentionedId of allMentionedUserIds) {
          if (blockedIds.has(mentionedId)) continue;
          const mediaId = mentionMediaMap.get(mentionedId) || null;
          const item = mediaId ? mediaById.get(String(mediaId)) : null;
          // Privacy: don't notify (and so don't show the story to) someone
          // the story's audience setting, or a private account (item 17),
          // does not include.
          if (item) {
            const ctx = await loadViewerContext(mentionedId);
            if (!canViewStoryItem(item, savedStory, ctx, privateOwners)) continue;
          }
          receivers.push({ mentionedId, mediaId });
        }
        await Promise.allSettled(
          receivers.map(({ mentionedId, mediaId }) =>
            Notification.create({
              senderId: userId,
              receiverId: new mongoose.Types.ObjectId(mentionedId),
              type: "mention",
              // 2.2.5: no name in the text, the app shows the sender's current
              // name next to it (a stored name went stale after a rename)
              message: "mentioned you in a story",
              isRead: false,
              storyId: savedStory._id, // ✅ Story ID
              mediaId, // ✅ Media ID
            }),
          ),
        );
      } catch (notifyErr) {
        console.error("Story mention notification error:", notifyErr.message);
      }
    }
    // 📌 Populate mentionUsers properly
    const populatedStory = await Story.findById(savedStory._id)
      .populate("userId", "fullName profilePicture username jainAadharStatus")
      .populate(
        "media.mentionUsers",
        "fullName profilePicture accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      );

    res.status(201).json({
      success: true,
      message: existingStory
        ? "New media added to existing story"
        : "New story created successfully",
      data: populatedStory,
    });
  } catch (error) {
    console.error("❌ Error creating/updating story:", error);
    res.status(500).json({
      success: false,
      message: "Error creating or updating story",
      error: error.message,
    });
  }
});
// Get All Stories
const getAllStories = asyncHandler(async (req, res) => {
  try {
    const userId = req.query.userId || req.user.id;
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // Reported stories
    const reportedStories = await StoryReport.find({
      reportedBy: userId,
    }).select("storyId");

    const hideStoryIds = reportedStories.map((r) => r.storyId.toString());

    // ✅ Current user muted list
    const currentUser = await User.findById(userId).select("mutedStoryUsers");

    const mutedUserIds =
      currentUser?.mutedStoryUsers?.map((id) => id.toString()) || [];

    // ✅ Users who hid me
    const usersWhoHiddenMe = await User.find({
      hiddenStoriesFrom: userId,
    }).select("_id");

    const hiddenByUserIds = usersWhoHiddenMe.map((u) => u._id.toString());

    // ✅ Following
    const followingList = await Friendship.find({
      follower: userId,
      followStatus: "following",
    }).select("following");

    // ✅ Followers
    const followerList = await Friendship.find({
      following: userId,
      followStatus: "following",
    }).select("follower");

    const followingIds = followingList.map((f) => f.following.toString());

    const followerIds = followerList.map((f) => f.follower.toString());

    const storyUserIds = new Set([...followingIds, ...followerIds, userId]);

    // ✅ (2.2.0) Only story docs from the last 48 h can still hold media from
    // the last 24 h (media is added to a doc for at most 24 h after it is made).
    // Older docs are kept for highlights / archive, so they are skipped here.
    const stories = await Story.find({
      userId: {
        $in: Array.from(storyUserIds),
        $nin: hiddenByUserIds,
      },
      _id: { $nin: hideStoryIds },
      createdAt: { $gte: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    })
      .populate(
        "userId",
        "profilePicture firstName lastName fullName accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      )
      .populate("sanghId", "name sanghImage")
      .populate("media.mentionUsers", "fullName profilePicture _id username jainAadharStatus")
      // 2.2.8 item 15: "Reshared from @username" on reshared items
      .populate("media.resharedFrom.user", "fullName firstName lastName profilePicture accountType businessName sadhuName tirthName username");

    // ✅ NEW: privacy — the logged-in viewer only gets media they may see.
    // 2.2.8 item 17: a private account's story only for accepted followers
    // (this list also holds people who follow the viewer).
    const [viewerCtx, privateOwners] = await Promise.all([
      loadViewerContext(req.user._id),
      loadPrivateOwnerIds(stories.map((st) => st.userId)),
    ]);

    // ✅ MEDIA LEVEL 24h FILTER
    const filteredStories = stories
      .map((story) => {
        const storyObj = story.toObject(); // ✅ pehle convert karo

        const filteredMedia = storyObj.media.filter(
          (mediaItem) =>
            mediaItem.createdAt &&
            new Date(mediaItem.createdAt) >= twentyFourHoursAgo &&
            canViewStoryItem(mediaItem, story, viewerCtx, privateOwners),
        );

        if (filteredMedia.length === 0) return null;

        return {
          ...storyObj,
          media: filteredMedia,
          isMuted: mutedUserIds.includes(story.userId?._id?.toString()),
        };
      })
      .filter(Boolean);

    // One entry per person: a person's records are merged (each media item
    // keeps its record id in _storyId). See utils/storyGroups.js.
    const mergedStories = mergeStoriesByOwner(filteredStories);

    res.status(200).json({
      success: true,
      count: mergedStories.length,
      data: mergedStories,
    });
  } catch (error) {
    console.error("Error fetching stories:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching stories",
      error: error.message,
    });
  }
});
const getStoriesByUser = asyncHandler(async (req, res) => {
  try {
    const userId = req.user.id;
    const { userId: targetUserId } = req.params;
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // Reported stories
    const reportedStories = await StoryReport.find({
      reportedBy: userId,
    }).select("storyId");

    const hideStoryIds = reportedStories.map((r) => r.storyId.toString());

    // ✅ Check muted
    const currentUser = await User.findById(userId).select("mutedStoryUsers");

    const isMuted = currentUser?.mutedStoryUsers?.some(
      (id) => id.toString() === targetUserId.toString(),
    );

    if (isMuted) {
      return res.status(200).json({
        success: true,
        count: 0,
        data: [],
        isMuted: true,
        message: "Is user ki stories muted hain",
      });
    }

    // ✅ (2.2.0) last 48 h of story docs only (see getAllStories)
    const stories = await Story.find({
      userId: targetUserId,
      _id: { $nin: hideStoryIds },
      createdAt: { $gte: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    })
      .populate(
        "userId",
        "profilePicture firstName lastName fullName accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      )
      .populate("sanghId", "name sanghImage")
      .populate("media.mentionUsers", "fullName profilePicture _id username jainAadharStatus")
      // 2.2.8 item 15: "Reshared from @username" on reshared items
      .populate("media.resharedFrom.user", "fullName firstName lastName profilePicture accountType businessName sadhuName tirthName username");

    // ✅ NEW: privacy — the logged-in viewer only gets media they may see
    // (2.2.8 item 17: also a private account's rule)
    const [viewerCtx, privateOwners] = await Promise.all([
      loadViewerContext(req.user._id),
      loadPrivateOwnerIds([targetUserId]),
    ]);

    // ✅ MEDIA LEVEL FILTER
    const filteredStories = stories
      .map((story) => {
        const filteredMedia = story.media.filter(
          (mediaItem) =>
            mediaItem.createdAt &&
            new Date(mediaItem.createdAt) >= twentyFourHoursAgo &&
            canViewStoryItem(mediaItem, story, viewerCtx, privateOwners),
        );

        if (filteredMedia.length === 0) return null;

        return {
          ...story.toObject(),
          media: filteredMedia.map((mediaItem) => ({
            ...(mediaItem.toObject ? mediaItem.toObject() : mediaItem),
            url: convertS3UrlToCDN(mediaItem.url),
          })),
        };
      })
      .filter(Boolean);

    if (!filteredStories.length) {
      return errorResponse(res, "No active stories found for this user", 404);
    }

    return successResponse(
      res,
      filteredStories,
      "Stories fetched successfully",
      200,
    );
  } catch (error) {
    console.error("Error fetching user stories:", error);
    return errorResponse(
      res,
      "Error fetching user stories",
      500,
      error.message,
    );
  }
});
// Delete Story
const deleteStory = asyncHandler(async (req, res) => {
  try {
    const { userId, storyId } = req.params;
    // Verify story ownership
    const story = await Story.findOne({
      _id: storyId,
      userId: req.user._id, // Ensure the authenticated user owns the story
    });

    if (!story) {
      return res.status(404).json({
        success: false,
        message: "Story not found or unauthorized",
      });
    }

    // Delete the story
    await Story.findByIdAndDelete(storyId);

    // Remove story reference from User
    await User.findByIdAndUpdate(userId, {
      $pull: { story: storyId },
    });

    res.json({
      success: true,
      message: "Story deleted successfully",
    });
  } catch (error) {
    console.error("Error deleting story:", error);
    res.status(500).json({
      success: false,
      message: "Error deleting story",
      error: error.message,
    });
  }
});
// delete story media by mediaId
const deleteStoryMedia = asyncHandler(async (req, res) => {
  try {
    const { storyId, mediaId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    let story = await Story.findById(storyId);
    // The feed merges a person's records into one entry whose _id is the
    // newest record. An app build that sends that id for an item of an
    // older record is pointed to the record that really holds the item.
    if (
      (!story || !story.media.id(mediaId)) &&
      mongoose.Types.ObjectId.isValid(mediaId)
    ) {
      const holder = await Story.findOne({ "media._id": mediaId });
      if (holder) story = holder;
    }
    if (!story) {
      return res.status(404).json({
        success: false,
        message: "Story not found",
      });
    }

    if (!story.userId.equals(userId) && userRole !== "superadmin") {
      return res.status(403).json({
        success: false,
        message: "Not authorized to delete this story",
      });
    }

    // ✅ Find media by _id
    const mediaExists = story.media.id(mediaId);
    if (!mediaExists) {
      return res.status(404).json({
        success: false,
        message: "Media not found in this story",
      });
    }

    // ✅ Remove specific media by _id
    story.media.pull(mediaId);

    // If no media left, delete entire story
    if (story.media.length === 0) {
      // story._id: the record that held the item (may differ from the
      // :storyId in the URL, see above)
      await Story.findByIdAndDelete(story._id);

      // Remove story reference from User
      await User.findByIdAndUpdate(story.userId, {
        $pull: { story: story._id },
      });

      // Delete related story reports
      await StoryReport.deleteMany({ storyId: story._id });

      return res.json({
        success: true,
        message: "Story and related reports deleted successfully",
        storyDeleted: true,
      });
    }

    // Save updated story
    await story.save();

    res.json({
      success: true,
      message: "Media deleted successfully",
      data: story,
      storyDeleted: false,
    });
  } catch (error) {
    console.error("Error deleting story media:", error);
    res.status(500).json({
      success: false,
      message: "Error deleting story media",
      error: error.message,
    });
  }
});
const adminDeleteStory = asyncHandler(async (req, res) => {
  try {
    const { storyId } = req.params;
    const userRole = req.user.role;

    if (userRole !== "superadmin") {
      return res.status(403).json({
        success: false,
        message: "Only superadmin can delete stories.",
      });
    }

    const story = await Story.findById(storyId);
    if (!story) {
      return res.status(404).json({
        success: false,
        message: "Story not found",
      });
    }

    // Delete story
    await Story.findByIdAndDelete(storyId);

    // Remove from user
    await User.findByIdAndUpdate(story.userId, {
      $pull: { story: storyId },
    });

    // Delete reports
    await StoryReport.deleteMany({ storyId });

    return res.json({
      success: true,
      message: "Story deleted by superadmin",
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Error deleting story",
      error: error.message,
    });
  }
});

// ✅ View specific media in a story
const viewStory = asyncHandler(async (req, res) => {
  const { storyId } = req.params;
  const { mediaId } = req.body; // 👈 mediaId body se aayegi
  const viewerId = req.user._id;

  const story = await Story.findById(storyId);
  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  // ❌ apni khud ki story view count me mat jodo
  if (story.userId.toString() === viewerId.toString()) {
    return res.json({ success: true });
  }

  // 🔍 Find the specific media
  const media = story.media.id(mediaId);
  if (!media || !(await viewerMayUseItem(story, media, viewerId))) {
    return res.status(404).json({
      success: false,
      message: "Media not found in story",
    });
  }

  // ❌ already viewed hai to dubara mat add karo
  const alreadyViewed = media.views?.some(
    (v) => v.userId.toString() === viewerId.toString(),
  );

  if (!alreadyViewed) {
    media.views.push({
      userId: viewerId,
      viewedAt: new Date(),
    });
    await story.save();
  }

  res.json({
    success: true,
    totalViews: media.views.length,
  });
});

// ✅ Get views for specific media
const getStoryViews = asyncHandler(async (req, res) => {
  const { storyId, mediaId } = req.params; // 👈 mediaId param se aayegi
  const userId = req.user._id;

  const story = await Story.findById(storyId);

  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  // 🔒 sirf story owner hi viewers dekh sakta hai
  if (story.userId.toString() !== userId.toString()) {
    return res.status(403).json({
      success: false,
      message: "Not authorized to view story insights",
    });
  }

  // 🔍 Find the specific media
  const media = story.media.id(mediaId);
  if (!media) {
    return res.status(404).json({
      success: false,
      message: "Media not found in story",
    });
  }

  // Populate user details
  await story.populate({
    path: "media.views.userId",
    select:
      "fullName profilePicture accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
  });

  // Get the populated media again
  const populatedMedia = story.media.id(mediaId);

  res.json({
    success: true,
    totalViews: populatedMedia.views.length,
    viewers: populatedMedia.views.map((v) => {
      let displayName = "User";

      if (v.userId.accountType === "business" && v.userId.businessName) {
        displayName = v.userId.businessName;
      } else if (v.userId.accountType === "sadhu" && v.userId.sadhuName) {
        displayName = v.userId.sadhuName;
      } else if (v.userId.accountType === "tirth" && v.userId.tirthName) {
        displayName = v.userId.tirthName;
      } else if (v.userId.fullName) {
        displayName = v.userId.fullName;
      }

      return {
        _id: v.userId._id,
        name: displayName,
        accountType: v.userId.accountType,
        profilePicture: v.userId.profilePicture,
        username: v.userId.username,
        jainAadharStatus: v.userId.jainAadharStatus,
        viewedAt: v.viewedAt,
      };
    }),
  });
});
// Like / Unlike specific story media
const toggleStoryMediaLike = asyncHandler(async (req, res) => {
  const { storyId, mediaId } = req.params;
  const userId = req.user._id;

  const story = await Story.findById(storyId);
  if (!story) {
    return res.status(404).json({ success: false, message: "Story not found" });
  }

  const media = story.media.id(mediaId);
  if (!media || !(await viewerMayUseItem(story, media, userId))) {
    return res
      .status(404)
      .json({ success: false, message: "Media not found in story" });
  }

  const alreadyLikedIndex = media.likes.findIndex(
    (like) => like.userId.toString() === userId.toString(),
  );

  let isLiked;

  if (alreadyLikedIndex !== -1) {
    // ❌ UNLIKE
    media.likes.splice(alreadyLikedIndex, 1);
    isLiked = false;
  } else {
    // ❤️ LIKE
    media.likes.push({ userId });
    isLiked = true;

    if (userId.toString() !== story.userId.toString()) {
      try {
        const notification = new Notification({
          senderId: userId,
          receiverId: story.userId,
          type: "like",
          message: "liked your story", // 2.2.5: name comes from senderId
          storyId: storyId, // ✅ storyId field
          mediaId: mediaId, // ✅ mediaId field
        });

        await notification.save();

        const io = getIo();
        io.to(story.userId.toString()).emit("newNotification", {
          ...notification.toObject(),
          mediaId,
          mediaUrl: media.url,
          mediaType: media.type,
        });
      } catch (notifError) {
        console.error("Notification error:", notifError);
      }
    }
  }

  await story.save();

  res.json({
    success: true,
    isLiked,
    totalLikes: media.likes.length,
  });
});
const getStoryMediaLikes = asyncHandler(async (req, res) => {
  const { storyId, mediaId } = req.params;

  const story = await Story.findById(storyId).populate({
    path: "media.likes.userId",
    select:
      "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
  });

  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  const media = story.media.id(mediaId);
  if (!media || !(await viewerMayUseItem(story, media, req.user._id))) {
    return res.status(404).json({
      success: false,
      message: "Media not found",
    });
  }

  res.json({
    success: true,
    totalLikes: media.likes.length,
    likes: media.likes.map((like) => {
      const u = like.userId;
      return {
        _id: u._id,
        name:
          u.accountType === "business"
            ? u.businessName
            : u.accountType === "sadhu"
              ? u.sadhuName
              : u.accountType === "tirth"
                ? u.tirthName
                : u.fullName,
        profilePicture: u.profilePicture,
        likedAt: like.likedAt,
      };
    }),
  });
});
// Add Comment on specific story media
const addStoryMediaComment = asyncHandler(async (req, res) => {
  const { storyId, mediaId } = req.params;
  const { text } = req.body;
  const userId = req.user._id;

  if (!text || !text.trim()) {
    return res.status(400).json({
      success: false,
      message: "Comment text is required",
    });
  }

  const story = await Story.findById(storyId);
  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  const media = story.media.id(mediaId);
  if (!media || !(await viewerMayUseItem(story, media, userId))) {
    return res.status(404).json({
      success: false,
      message: "Media not found",
    });
  }

  // ORIGINAL SAME
  media.comments.push({
    userId,
    text: text.trim(),
  });

  await story.save();

  // ✅ Notification - apne aap ko mat bhejo
  if (userId.toString() !== story.userId.toString()) {
    try {
      const notification = new Notification({
        senderId: userId,
        receiverId: story.userId,
        type: "comment",
        message: "commented on your story", // 2.2.5: name comes from senderId
        storyId: storyId, // ✅ storyId field
        mediaId: mediaId, // ✅ mediaId field
      });

      await notification.save();

      const io = getIo();
      io.to(story.userId.toString()).emit("newNotification", {
        ...notification.toObject(),
        mediaId, // specific media identify karne ke liye
        mediaUrl: media.url,
        mediaType: media.type,
        commentText: text.trim(), // comment text bhi bhej rahe hain
      });
    } catch (notifError) {
      console.error("Notification error:", notifError);
    }
  }

  // ORIGINAL SAME
  res.status(201).json({
    success: true,
    message: "Comment added successfully",
    totalComments: media.comments.length,
  });
});
// Delete comment from story media
const deleteStoryMediaComment = asyncHandler(async (req, res) => {
  const { storyId, mediaId, commentId } = req.params;
  const userId = req.user._id;

  const story = await Story.findById(storyId);
  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  const media = story.media.id(mediaId);
  if (!media) {
    return res.status(404).json({
      success: false,
      message: "Media not found",
    });
  }

  const comment = media.comments.id(commentId);
  if (!comment) {
    return res.status(404).json({
      success: false,
      message: "Comment not found",
    });
  }

  // 🔒 Only comment owner or story owner can delete
  if (
    comment.userId.toString() !== userId.toString() &&
    story.userId.toString() !== userId.toString()
  ) {
    return res.status(403).json({
      success: false,
      message: "Not authorized to delete this comment",
    });
  }

  comment.remove();

  await story.save();

  res.json({
    success: true,
    message: "Comment deleted successfully",
    totalComments: media.comments.length,
  });
});

const getStoryMediaComments = asyncHandler(async (req, res) => {
  const { storyId, mediaId } = req.params;

  const story = await Story.findById(storyId).populate({
    path: "media.comments.userId",
    select:
      "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
  });

  if (!story) {
    return res.status(404).json({
      success: false,
      message: "Story not found",
    });
  }

  const media = story.media.id(mediaId);
  if (!media || !(await viewerMayUseItem(story, media, req.user._id))) {
    return res.status(404).json({
      success: false,
      message: "Media not found",
    });
  }

  res.json({
    success: true,
    totalComments: media.comments.length,
    comments: media.comments.map((c) => {
      const u = c.userId;
      return {
        _id: c._id,
        userId: u._id,
        name:
          u.accountType === "business"
            ? u.businessName
            : u.accountType === "sadhu"
              ? u.sadhuName
              : u.accountType === "tirth"
                ? u.tirthName
                : u.fullName,
        profilePicture: u.profilePicture,
        text: c.text,
        createdAt: c.createdAt,
      };
    }),
  });
});
// ✅ Mute a user's stories
const muteStoryUser = asyncHandler(async (req, res) => {
  const { userId } = req.params; // jis user ko mute karna hai
  const currentUserId = req.user._id;

  if (String(userId) === String(currentUserId)) {
    return res.status(400).json({
      success: false,
      message: "Aap apni khud ki story mute nahi kar sakte",
    });
  }

  const user = await User.findById(currentUserId);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  // Check karo already muted hai ya nahi
  const alreadyMuted = user.mutedStoryUsers.some(
    (id) => String(id) === String(userId),
  );

  if (alreadyMuted) {
    return res.status(400).json({
      success: false,
      message: "Ye user already muted hai",
    });
  }

  user.mutedStoryUsers.push(userId);
  await user.save();

  res.status(200).json({
    success: true,
    message: "User ki stories mute kar di gayi hain",
    mutedUserId: userId,
  });
});

// ✅ Unmute a user's stories
const unmuteStoryUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const currentUserId = req.user._id;

  const user = await User.findById(currentUserId);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  // ✅ isMuted check hatao, directly filter karo
  user.mutedStoryUsers = user.mutedStoryUsers.filter(
    (id) => String(id) !== String(userId),
  );
  await user.save();

  res.status(200).json({
    success: true,
    message: "User stories unmuted successfully",
    unmutedUserId: userId,
  });
});

// ✅ Get all muted users list
const getMutedStoryUsers = asyncHandler(async (req, res) => {
  const currentUserId = req.user._id;

  const user = await User.findById(currentUserId).populate({
    path: "mutedStoryUsers",
    select:
      "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
  });

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  const mutedList = user.mutedStoryUsers.map((u) => ({
    _id: u._id,
    name:
      u.accountType === "business"
        ? u.businessName
        : u.accountType === "sadhu"
          ? u.sadhuName
          : u.accountType === "tirth"
            ? u.tirthName
            : u.fullName,
    profilePicture: u.profilePicture,
  }));

  res.status(200).json({
    success: true,
    totalMuted: mutedList.length,
    mutedUsers: mutedList,
  });
});

// ✅ Check karo koi specific user muted hai ya nahi
const checkMuteStatus = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const currentUserId = req.user._id;

  const user = await User.findById(currentUserId);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  const isMuted = user.mutedStoryUsers.some(
    (id) => String(id) === String(userId),
  );

  res.status(200).json({
    success: true,
    isMuted,
    userId,
  });
});
const toggleHideStory = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const { targetUserId } = req.body;

    if (!targetUserId) {
      return res.status(400).json({
        success: false,
        message: "Target user ID is required",
      });
    }

    const user = await User.findById(currentUserId);

    const alreadyHidden = user.hiddenStoriesFrom.includes(targetUserId);

    let updatedUser;

    if (alreadyHidden) {
      // ✅ Unhide
      updatedUser = await User.findByIdAndUpdate(
        currentUserId,
        { $pull: { hiddenStoriesFrom: targetUserId } },
        { new: true },
      );
    } else {
      // ✅ Hide
      updatedUser = await User.findByIdAndUpdate(
        currentUserId,
        { $addToSet: { hiddenStoriesFrom: targetUserId } },
        { new: true },
      );
    }

    res.status(200).json({
      success: true,
      isHidden: !alreadyHidden, // 👈 IMPORTANT
      message: alreadyHidden
        ? "Stories unhidden successfully"
        : "Stories hidden successfully",
    });
  } catch (error) {
    console.error("Toggle Hide Story Error:", error);
    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};
// 2.2.8 item 15: "Add to your story". A person mentioned in a story item
// adds that item to their own story, shown as "Reshared from @owner".
// Checks: the item exists and is not deleted, is under 24 h old, mentions
// this person, nobody blocked anybody, and this person may see it. The
// reshare gets the resharer's audience AND keeps the original audience
// (canViewStoryItem checks both). The owner is notified once.
const RESHARE_WINDOW_MS = 24 * 60 * 60 * 1000;
const reshareStoryItem = asyncHandler(async (req, res) => {
  const me = req.user?._id;
  const { storyId, mediaId } = req.params;
  const gone = (msg = "This story is no longer available") =>
    res.status(404).json({ success: false, message: msg });
  if (!me) return res.status(401).json({ success: false, message: "Not authorized" });
  if (!mongoose.Types.ObjectId.isValid(storyId) || !mongoose.Types.ObjectId.isValid(mediaId)) {
    return gone();
  }

  const story = await Story.findById(storyId);
  const item = story ? story.media.id(mediaId) : null;
  if (!story || !item || item.isDeleted) return gone();

  const ownerId = String(story.userId);
  if (ownerId === String(me)) {
    return res.status(400).json({ success: false, message: "This is your own story" });
  }
  const mentioned = (item.mentionUsers || []).some((id) => String(id) === String(me));
  if (!mentioned) {
    return res.status(403).json({
      success: false,
      message: "Only people mentioned in this story can add it to their story",
    });
  }
  const at = new Date(item.createdAt || story.createdAt).getTime();
  if (!at || Date.now() - at > RESHARE_WINDOW_MS) {
    return res.status(410).json({ success: false, message: "This story has expired" });
  }
  const blocked = await Block.findOne({
    $or: [
      { blocker: me, blocked: story.userId },
      { blocker: story.userId, blocked: me },
    ],
  })
    .select("_id")
    .lean();
  if (blocked) return gone();
  if (!(await viewerMayUseItem(story, item, me))) return gone();

  // already reshared (and still on my story): nothing new, no 2nd notice
  const since = new Date(Date.now() - RESHARE_WINDOW_MS);
  const existing = await Story.findOne({
    userId: me,
    createdAt: { $gte: since },
    media: { $elemMatch: { "resharedFrom.media": item._id, isDeleted: { $ne: true } } },
  })
    .select("media._id media.resharedFrom media.isDeleted")
    .lean();
  if (existing) {
    const prev = existing.media.find(
      (m) => !m.isDeleted && m.resharedFrom && String(m.resharedFrom.media) === String(item._id),
    );
    return res.status(200).json({
      success: true,
      already: true,
      message: "Already on your story",
      data: { storyId: existing._id, mediaId: prev?._id || null },
    });
  }

  const { visibility, allowedUsers } = parseVisibility(req.body || {});
  const ownerPrivate = (await loadPrivateOwnerIds([story.userId])).has(ownerId);
  const origVisibility = item.visibility || "public";
  const newItem = {
    url: item.url || "",
    type: item.type,
    ...(item.small ? { small: item.small } : {}),
    ...(item.medium ? { medium: item.medium } : {}),
    ...(item.large ? { large: item.large } : {}),
    ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
    text: item.text || "",
    textStyle: item.textStyle ? item.textStyle.toObject?.() || item.textStyle : {},
    caption: item.caption || "",
    ...(item.sharedPost ? { sharedPost: item.sharedPost } : {}),
    mentionUsers: [], // the original mentions are not sent out again
    visibility,
    allowedUsers,
    resharedFrom: {
      user: story.userId,
      story: story._id,
      media: item._id,
      visibility: origVisibility,
      allowedUsers: origVisibility === "only" ? item.allowedUsers || [] : [],
      ownerPrivate,
    },
    createdAt: new Date(),
  };

  // same "one ring per person" rule as createStory
  const open = await Story.findOne({
    userId: me,
    isSanghStory: false,
    createdAt: { $gte: since },
    isHighlighted: { $ne: true },
  }).sort({ createdAt: -1 });
  let saved;
  if (open) {
    open.media.push(newItem);
    saved = await open.save();
  } else {
    saved = await new Story({ userId: me, isSanghStory: false, media: [newItem] }).save();
  }
  const added = saved.media[saved.media.length - 1];
  await User.findByIdAndUpdate(me, { story: saved._id });

  // tell the owner (push via the model hook + live)
  try {
    const n = await Notification.create({
      senderId: me,
      receiverId: story.userId,
      type: "story_reshare",
      message: "added your story to their story",
      storyId: saved._id,
      mediaId: added._id,
    });
    try {
      const { getIo } = require("../../websocket/socket");
      getIo().to(ownerId).emit("newNotification", n.toObject());
    } catch (e) {}
  } catch (e) {
    console.error("Story reshare notification error:", e.message);
  }

  return res.status(201).json({
    success: true,
    message: "Added to your story",
    data: {
      storyId: saved._id,
      mediaId: added._id,
      // the original audience narrows who sees it: the app says so
      audienceLimited: ownerPrivate || origVisibility !== "public",
    },
  });
});

module.exports = {
  createStory,
  getAllStories,
  getStoriesByUser,
  deleteStory,
  deleteStoryMedia,
  adminDeleteStory,
  viewStory,
  getStoryViews,
  toggleStoryMediaLike,
  getStoryMediaLikes,
  addStoryMediaComment,
  deleteStoryMediaComment,
  getStoryMediaComments,
  muteStoryUser,
  unmuteStoryUser,
  getMutedStoryUsers,
  checkMuteStatus,
  toggleHideStory,
  reshareStoryItem,
};

// exports.createStory = async (req, res) => {
//     try {
//         console.log("Request Body:", req.body);
//         console.log("Uploaded File(s):", req.files);
//         const { userId, type } = req.body;
//         const mediaFiles = req.files ? req.files.map(file => file.filename) : [];
//         if (!userId || !type) {
//             return res.status(400).json({ message: "User ID and Type are required" });
//         }
//         if (mediaFiles.length === 0) {
//             return res.status(400).json({ message: "At least one file is required" });
//         }
//         const newStory = new Story({ userId, media: mediaFiles, type });
//         await newStory.save();
//         res.status(201).json({ message: "Story uploaded successfully", story: newStory });
//     } catch (error) {
//         console.error("Error creating story:", error); // Log the error
//         res.status(500).json({ message: "Internal Server Error", error: error.message });
//     }
// };
// exports.getAllStories = async (req, res) => {
//     try {
//         const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
//         // Fetch only stories from the last 24 hours
//         const stories = await Story.find({ createdAt: { $gte: twentyFourHoursAgo } })
//             .populate("userId", "profilePicture firstName lastName");
//         res.status(200).json(stories);
//     } catch (error) {
//         console.error("Error fetching stories:", error);
//         res.status(500).json({ message: "Internal Server Error" });
//     }
// };

// exports.getStoriesByUser = async (req, res) => {
//     try {
//         const { userId } = req.params;
//         const stories = await Story.find({ userId });
//         if (!stories.length) {
//             return res.status(404).json({ message: 'No stories found for this user' });
//         }
//         res.json(stories);
//     } catch (error) {
//         console.error('Error fetching user stories:', error);
//         res.status(500).json({ message: 'Internal Server Error' });
//     }
// };

// exports.deleteStory = async (req, res) => {
//     try {
//         const { userId, storyId } = req.params;
//         // console.log("Attempting to delete story...");
//         // console.log(" Story ID:", storyId);
//         // console.log(" User ID:", userId);
//     const story = await Story.findOne({ _id: storyId, userId });
//         if (!story) {
//             console.log("Story not found or unauthorized!");
//             return res.status(404).json({ message: "Story not found or unauthorized" });
//         }
//         //  Delete the story
//         await Story.findByIdAndDelete(storyId);
//         console.log(" Story deleted successfully from DB");
//         //  Remove story reference from User
//         await User.findByIdAndUpdate(userId, { $pull: { story: storyId } });
//         console.log("Story removed from user's list");
//         return res.json({ message: "Story deleted successfully" });
//     } catch (error) {
//         console.error(" Error deleting story:", error);
//         return res.status(500).json({ message: "Internal Server Error", error: error.message });
//     }
// };
