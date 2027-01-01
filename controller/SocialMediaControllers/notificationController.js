const expressAsyncHandler = require("express-async-handler");
const Notification = require("../../model/SocialMediaModels/notificationModel");
const { getIo } = require("../../websocket/socket");
const Block = require("../../model/Block User/Block");
const Friendship = require("../../model/SocialMediaModels/friendshipModel");
const Story = require("../../model/SocialMediaModels/storyModel");
const Post = require("../../model/SocialMediaModels/postModel");
const mongoose = require("mongoose");
const {
  loadViewerContext,
  loadPrivateOwnerIds,
  canViewStoryItem,
} = require("../../utils/visibility");
// 2.2.8 item 12: collaboration answers say "post" or "mini" and arrive live
const { sendCollabAnswer } = require("../../utils/collabNotify");
// Notification Send Karna
exports.sendNotification = async (req, res) => {
  try {
    const { senderId, receiverId, type, message, postId } = req.body;

    if (!senderId || !receiverId || !type || !message) {
      return res
        .status(400)
        .json({ success: false, message: "Missing required fields" });
    }
    // 2.2.8 item 16: the server now makes the follow / request notification
    // when the follow is saved. Installed apps still send their own copy
    // right after; while that follow notification exists, the copy is not
    // saved again (no second row, no second push).
    if (type === "follow") {
      const existing = await Notification.findOne({
        senderId,
        receiverId,
        type: "follow",
      }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          message: "Notification already sent",
          notification: existing,
          duplicate: true,
        });
      }
    }

    const notification = new Notification({
      senderId,
      receiverId,
      type,
      message,
      postId: postId || null, // optional, only for like/comment
    });

    await notification.save();

    const io = getIo();
    io.to(receiverId.toString()).emit("newNotification", notification);

    res.status(201).json({
      success: true,
      message: "Notification sent successfully",
      notification,
    });
  } catch (error) {
    console.error("Error sending notification:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to send notification" });
  }
};

// ⚡ DATA: badge ke liye sirf unread COUNT (poori list download karne ki zaroorat nahi)
exports.getUnreadNotificationCount = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(String(userId))) {
      return res.status(400).json({ success: false, message: "Invalid userId" });
    }

    const blockRelations = await Block.find({
      $or: [{ blocker: userId }, { blocked: userId }],
    })
      .select("blocker blocked")
      .lean();

    const blockedUsers = blockRelations.map((rel) =>
      rel.blocker.toString() === userId.toString() ? rel.blocked : rel.blocker,
    );

    const unreadCount = await Notification.countDocuments({
      receiverId: userId,
      isRead: false,
      senderId: { $nin: blockedUsers },
    });

    res.status(200).json({ success: true, unreadCount });
  } catch (error) {
    console.error("Error counting notifications:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to count notifications" });
  }
};

exports.getNotifications = async (req, res) => {
  try {
    const { userId } = req.params;

    const blockRelations = await Block.find({
      $or: [{ blocker: userId }, { blocked: userId }],
    }).lean();

    const blockedUsers = blockRelations.map((rel) =>
      rel.blocker.toString() === userId.toString()
        ? rel.blocked.toString()
        : rel.blocker.toString(),
    );

    // ⚡ DATA: pehle saari notifications (poori history) har call me jaati thi.
    // Ab newest-first pages: ?limit= (default/max 100) & ?skip=
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 100);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);

    let notifications = await Notification.find({
      receiverId: userId,
      senderId: { $nin: blockedUsers },
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate({
        path: "senderId",
        select:
          "firstName lastName fullName profilePicture privacy accountType businessName sadhuName tirthName username jainAadharStatus",
      })
      .lean();

    notifications = notifications.filter((n) => {
      if (!n.senderId) return false;
      const senderId = n.senderId._id.toString();
      return !blockedUsers.includes(senderId);
    });

    // ⚡ PERF: pehle har notification ke liye alag DB query chalti thi (N+1).
    // Ab saari story/post IDs ikattha karke sirf 3 query (parallel) — response bilkul same.
    const isValidId = (id) => id && mongoose.Types.ObjectId.isValid(String(id));

    const storyIds = new Set();
    const mediaPostIds = new Set();
    const collabPostIds = new Set();

    notifications.forEach((notif) => {
      if (notif.storyId) {
        if (isValidId(notif.storyId)) storyIds.add(String(notif.storyId));
      } else if (notif.postId) {
        if (isValidId(notif.postId)) mediaPostIds.add(String(notif.postId));
      }
      if (notif.type === "collaborator_invite" && notif.postId) {
        if (isValidId(notif.postId)) collabPostIds.add(String(notif.postId));
      }
    });

    // 2.2.6: follow status of each follow item in the same answer (the app
    // asked once per person before: /friendship/status/:sender/:me).
    const followSenderIds = [
      ...new Set(
        notifications
          .filter((n) => n.type === "follow" && n.senderId && n.senderId._id)
          .map((n) => String(n.senderId._id)),
      ),
    ];

    const [storyDocs, mediaPostDocs, collabPostDocs, followDocs] = await Promise.all([
      storyIds.size
        ? Story.find({ _id: { $in: [...storyIds] } })
            .select("media userId isSanghStory")
            .lean()
            .catch((e) => {
              console.error("Story fetch error:", e);
              return [];
            })
        : [],
      mediaPostIds.size
        ? Post.find({ _id: { $in: [...mediaPostIds] } })
            .select("media")
            .lean()
            .catch((e) => {
              console.error("Post fetch error:", e);
              return [];
            })
        : [],
      collabPostIds.size
        ? Post.find({ _id: { $in: [...collabPostIds] } })
            .select("collaborators")
            // 2.2.8 item 12: only the invite status is read; a followers-
            // only post hid it and the invite showed as "removed"
            .setOptions({ includeAllVisibility: true })
            .lean()
            .catch((e) => {
              console.error("Collab status fetch error:", e);
              return [];
            })
        : [],
      followSenderIds.length
        ? Friendship.find({
            follower: { $in: followSenderIds },
            following: userId,
          })
            .select("follower followStatus")
            .lean()
            .catch((e) => {
              console.error("Follow status fetch error:", e);
              return null; // app then asks per person, as before
            })
        : [],
    ]);
    const followMap = followDocs
      ? new Map(followDocs.map((f) => [String(f.follower), f.followStatus]))
      : null;

    const storyMap = new Map(storyDocs.map((s) => [String(s._id), s]));
    // 2.2.8 item 17: a story the receiver may no longer see (private
    // account, close friends, chosen people) is not sent with the
    // notification. Their own stories (likes, comments) always are.
    const othersStories = storyDocs.filter(
      (s) => String(s.userId) !== String(userId),
    );
    const [storyViewerCtx, storyPrivateOwners] = othersStories.length
      ? await Promise.all([
          loadViewerContext(userId),
          loadPrivateOwnerIds(othersStories.map((s) => s.userId)),
        ])
      : [null, new Set()];
    const mayShowStoryItem = (story, item) =>
      String(story.userId) === String(userId) ||
      canViewStoryItem(item, story, storyViewerCtx, storyPrivateOwners);
    const mediaPostMap = new Map(mediaPostDocs.map((p) => [String(p._id), p]));
    const collabPostMap = new Map(
      collabPostDocs.map((p) => [String(p._id), p]),
    );

    // ✅ like/comment/mention ke liye storyId ya postId se data (same logic, map se)
    notifications = notifications.map((notif) => {
      // ✅ STORY notification (like, comment, mention) - storyId field use karo
      if (notif.storyId) {
        try {
          const story = storyMap.get(String(notif.storyId));

          if (story) {
            // ✅ Agar mediaId hai to sirf wahi media bhejo
            const visible = (story.media || []).filter((m) =>
              mayShowStoryItem(story, m),
            );
            if (notif.mediaId) {
              const specificMedia = visible.find(
                (m) => m._id.toString() === notif.mediaId.toString(),
              );
              const media = specificMedia ? [specificMedia] : visible;
              if (media.length) {
                notif.storyData = { _id: story._id, media };
              }
            } else if (visible.length) {
              const { userId: _owner, isSanghStory: _sangh, ...rest } = story;
              notif.storyData = { ...rest, media: visible };
            }
          }
        } catch (e) {
          console.error("Story fetch error:", e);
        }
      }

      // ✅ POST notification (like, comment) - postId field use karo
      else if (notif.postId) {
        const post = mediaPostMap.get(String(notif.postId));
        if (post) {
          notif.postData = post;
        }
      }

      // ✅ NEW: Collaborator invite ke liye current user ka status resolve karo
      // (frontend ko pata chale ki pehle se accept/reject ho chuka hai ya nahi)
      if (notif.type === "collaborator_invite" && notif.postId) {
        try {
          const collabPost = collabPostMap.get(String(notif.postId));
          if (collabPost && Array.isArray(collabPost.collaborators)) {
            const myEntry = collabPost.collaborators.find(
              (c) =>
                c.user && c.user.toString() === notif.receiverId.toString(),
            );
            if (myEntry) {
              // "pending" | "accepted" | "rejected"
              notif._collabStatus = myEntry.status;
            } else {
              // Post exists but user removed from collab list
              notif._collabStatus = "removed";
            }
          }
        } catch (e) {
          console.error("Collab status fetch error:", e);
        }
      }

      if (followMap && notif.type === "follow" && notif.senderId?._id) {
        // same values /friendship/status gives ("none" when no record)
        notif.senderFollowStatus =
          followMap.get(String(notif.senderId._id)) || "none";
      }

      return notif;
    });

    res.status(200).json({
      success: true,
      count: notifications.length,
      hasMore: notifications.length === limit,
      notifications,
    });
  } catch (error) {
    console.error("Error fetching notifications:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch notifications",
    });
  }
};
//  Notification Read Mark Karna
exports.markAllNotificationsRead = async (req, res) => {
  try {
    const { userId } = req.params;

    const result = await Notification.updateMany(
      { receiverId: userId, isRead: false },
      { $set: { isRead: true } },
    );

    res.status(200).json({
      success: true,
      message: `${result.modifiedCount} notifications marked as read`,
    });
  } catch (error) {
    console.error("Error marking all notifications as read:", error);
    res.status(500).json({
      success: false,
      message: "Failed to mark notifications as read",
    });
  }
};
// Notification Delete Karna (By Notification ID)
exports.deleteNotification = async (req, res) => {
  try {
    const { notificationId } = req.params;

    if (!notificationId) {
      return res
        .status(400)
        .json({ success: false, message: "Notification ID is required" });
    }

    const deletedNotification =
      await Notification.findByIdAndDelete(notificationId);

    if (!deletedNotification) {
      return res
        .status(404)
        .json({ success: false, message: "Notification not found" });
    }

    res.status(200).json({
      success: true,
      message: "Notification deleted successfully",
      deletedNotification,
    });
  } catch (error) {
    console.error("Error deleting notification:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to delete notification" });
  }
};
// ✅ NEW: Collaborator invite ka Accept / Reject handler
// Frontend se { notificationId, action: "accept" | "reject" } POST hoga
exports.respondToCollaboratorInvite = async (req, res) => {
  try {
    const { notificationId, action } = req.body;
    const currentUserId = req.user?.id || req.user?._id || req.body.userId;

    if (!notificationId || !action) {
      return res.status(400).json({
        success: false,
        message: "notificationId aur action required hai",
      });
    }
    if (!["accept", "reject"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "action sirf 'accept' ya 'reject' ho sakti hai",
      });
    }

    const notif = await Notification.findById(notificationId);
    if (!notif) {
      return res
        .status(404)
        .json({ success: false, message: "Notification not found" });
    }
    if (notif.type !== "collaborator_invite") {
      return res.status(400).json({
        success: false,
        message: "Ye notification collaborator invite nahi hai",
      });
    }

    // Sirf receiver hi accept/reject kar sakta hai
    if (
      currentUserId &&
      notif.receiverId.toString() !== currentUserId.toString()
    ) {
      return res.status(403).json({
        success: false,
        message: "Aap ye invite respond nahi kar sakte",
      });
    }

    // Post me collaborator entry update karo
    // 2.2.8 item 12: an invited person may answer even when the post is for
    // followers / chosen people only (the privacy filter hid it: "not found")
    const post = await Post.findById(notif.postId).setOptions({
      includeAllVisibility: true,
      includeScheduled: true,
    });
    if (!post) {
      return res
        .status(404)
        .json({ success: false, message: "Post not found (deleted?)" });
    }

    const collabEntry = post.collaborators.find(
      (c) => c.user && c.user.toString() === notif.receiverId.toString(),
    );
    if (!collabEntry) {
      return res
        .status(404)
        .json({ success: false, message: "Collab entry not found on post" });
    }

    if (collabEntry.status !== "pending") {
      return res.status(400).json({
        success: false,
        message: `Aapne already ${collabEntry.status} kiya hai`,
      });
    }

    // 2.2.8 item 12: only a pending invite can be answered, in one step
    // (two quick taps or two phones gave the owner two answers before)
    const newStatus = action === "accept" ? "accepted" : "rejected";
    const upd = await Post.updateOne(
      {
        _id: post._id,
        collaborators: {
          $elemMatch: { user: notif.receiverId, status: "pending" },
        },
      },
      {
        $set: {
          "collaborators.$.status": newStatus,
          "collaborators.$.respondedAt": new Date(),
        },
      },
    ).setOptions({ includeScheduled: true, includeAllVisibility: true });
    if (!upd.modifiedCount) {
      return res.status(400).json({
        success: false,
        message: "This invite was already answered",
      });
    }
    collabEntry.status = newStatus;

    // Original poster ko reply notification bhejo (FCM auto via hook)
    // 2.2.8 item 12: says "post" or "mini", and arrives live too
    await sendCollabAnswer(
      post,
      notif.receiverId, // jisne response diya
      post.user || notif.senderId, // original poster
      action === "accept",
    );

    // Ye invite notification ab actionable nahi rahi — read mark kar do
    notif.isRead = true;
    await notif.save();

    return res.status(200).json({
      success: true,
      message: `Invite ${action}ed successfully`,
      status: collabEntry.status,
    });
  } catch (error) {
    console.error("respondToCollaboratorInvite error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to respond to collaborator invite",
    });
  }
};
