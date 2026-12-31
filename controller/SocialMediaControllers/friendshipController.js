const Friendship = require('../../model/SocialMediaModels/friendshipModel');
const asyncHandler = require('express-async-handler');
const Notification = require('../../model/SocialMediaModels/notificationModel');
const User = require('../../model/UserRegistrationModels/userModel');
const expressAsyncHandler = require('express-async-handler');
const Block = require('../../model/Block User/Block');
const { recordSignal, WEIGHTS: SIGNAL } = require('../../utils/interest');

// 2.2.8 item 16: the server makes the follow / follow-request notification
// itself (the app's separate call could be lost). Installed apps still send
// their own copy to /notification/send; that one is dropped there when this
// one exists (see notificationController.sendNotification).
const FOLLOW_TEXT = {
    pending: 'requested to follow you!',
    following: 'started following you!',
};

const emitNotification = (receiverId, notification) => {
    try {
        const { getIo } = require('../../websocket/socket');
        getIo().to(String(receiverId)).emit('newNotification', notification);
    } catch (e) {
        // no socket server (tests, scripts): the push and the list still have it
    }
};

/** One follow notification per follow: older copies from this person go. */
const notifyFollow = async (followerId, followingId, followStatus) => {
    try {
        await Notification.deleteMany({
            senderId: followerId,
            receiverId: followingId,
            type: 'follow',
        });
        const notification = await Notification.create({
            senderId: followerId,
            receiverId: followingId,
            type: 'follow',
            message: FOLLOW_TEXT[followStatus] || FOLLOW_TEXT.following,
        });
        emitNotification(followingId, notification.toObject());
        return notification;
    } catch (e) {
        // the follow itself is saved; a notification error must not undo it
        console.error('follow notification error:', e.message);
        return null;
    }
};

/** Removes the follow / request notification(s) of this follow. */
const removeFollowNotifications = (followerId, followingId) =>
    Notification.deleteMany({
        senderId: followerId,
        receiverId: followingId,
        type: 'follow',
    });


const getBlockedUsersList = async (userId) => {
  const blockRelations = await Block.find({
    $or: [{ blocker: userId }, { blocked: userId }]
  }).lean();

  return blockRelations.map(rel =>
    rel.blocker.toString() === userId.toString()
      ? rel.blocked.toString()
      : rel.blocker.toString()
  );
};

// Follow a user (Modified with User Model Friends Array)
const followUser = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body;
    if (!followingId || String(followerId) === String(followingId)) {
        return res.status(400).json({ message: 'You cannot follow this account' });
    }
    // Check if the friendship already exists
    const existingFriendship = await Friendship.findOne({ follower: followerId, following: followingId });
    if (existingFriendship) {
        // 2.2.8: the app shows the real state (Followed / Requested)
        return res.status(400).json({
            message: 'Already following this user',
            friendship: existingFriendship,
        });
    }
    // 2.2.8: the server decides, not the app: a private account always gets a
    // request ('pending'), a public one a follow. Before, the status came from
    // the request body, so a follow from a post or a list (which sent none)
    // skipped the request on private accounts.
    const target = await User.findById(followingId).select('privacy').lean();
    if (!target) {
        return res.status(404).json({ message: 'User not found' });
    }
    const followStatus = target.privacy === 'private' ? 'pending' : 'following';
    // Create new friendship
    const newFriendship = await Friendship.create({
        follower: followerId,
        following: followingId,
        followStatus,
    });
    // Add following user to follower's friends list
    await User.findByIdAndUpdate(followerId, {
        $addToSet: { friends: followingId } // Prevents duplicate entries
    });
    await User.findByIdAndUpdate(followingId, {
        $addToSet: { friends: followerId }
    });

    // Recommendation interest: following a creator is a strong signal for their posts.
    recordSignal(followerId, { creatorId: followingId, weight: SIGNAL.follow });

    await notifyFollow(followerId, followingId, followStatus);

    res.status(201).json({ message: 'User followed successfully', friendship: newFriendship });
});

const getFollowRequests = asyncHandler(async (req, res) => {
    const { userId } = req.params;
    // 2.2.8: requests are the pending ones (it returned accepted follows)
    const requests = await Friendship.find({ following: userId, followStatus: 'pending' })
        .populate('follower', 'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus');
    res.json({ success: true, requests });
});

// Get Follow Status Between Two Users
const getFollowStatus = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.params;
    const friendship = await Friendship.findOne({ follower: followerId, following: followingId });
    if (!friendship) {
        return res.json({ followStatus: 'none' });
    }
    res.json({ followStatus: friendship.followStatus });
});

// Unfollow a user
const unfollowUser = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body;
    console.log("Unfollow Request Received:", followerId, followingId);
    const friendship = await Friendship.findOneAndDelete({ follower: followerId, following: followingId });
    if (!friendship) {
        return res.status(404).json({ message: "Follow relationship not found" });
    }
    recordSignal(followerId, { creatorId: followingId, weight: SIGNAL.unfollow });
    try {
        // Remove from follower's friends list
        await User.findByIdAndUpdate(followerId, {
            $pull: { friends: followingId }
        });
        // Optionally, remove from following user's friends list
        await User.findByIdAndUpdate(followingId, {
            $pull: { friends: followerId }
        });
        // Follow notification delete (2.2.8: every copy, so a cancelled
        // request leaves no notification behind)
        const removed = await removeFollowNotifications(followerId, followingId);
        if (removed.deletedCount > 0) {
            return res.status(200).json({
                message: "User unfollowed successfully, follow notification removed",
                followStatus: "unfollow",
                notificationDeleted: true,
            });
        } else {
            return res.status(200).json({
                message: "User unfollowed successfully, but no follow notification found",
                followStatus: "unfollow",
            });
        }
    } catch (error) {
        console.error("Error deleting notification or updating friends list:", error);
        return res.status(500).json({ message: "Error deleting notification or updating friends list" });
    }
});

const getFollowers = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  try {
    // ⭐ Blocked users list (both directions)
    const blockedUsers = await getBlockedUsersList(userId);

    // 31 Dec (faster lists): only the fields the list needs, as plain
    // objects (lean) instead of full Mongoose documents
    const followers = await Friendship.find({ following: userId })
      .select('follower followStatus')
      .populate(
        'follower',
        'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus'
      )
      .lean();

    // ⭐ Filter users who are blocked OR who blocked you
    const filteredFollowers = followers.filter(f => {
      const followerId = f.follower?._id?.toString();
      return followerId && !blockedUsers.includes(followerId);
    });

    res.status(200).json({
      success: true,
      count: filteredFollowers.length,
      followers: filteredFollowers.map(f => {
        const follower = f.follower;
        return {
          id: follower._id,
          firstName: follower.firstName,
          lastName: follower.lastName,
          fullName: follower.fullName,
          profilePicture: follower.profilePicture,
          username: follower.username,
          jainAadharStatus: follower.jainAadharStatus,
          followStatus: f.followStatus,
          accountType: follower.accountType,
          businessName: follower.businessName,
          sadhuName: follower.sadhuName,
          tirthName: follower.tirthName,

          // ⭐ Updated Display Name Logic including tirthName
          displayName:
            follower.accountType === "business"
              ? follower.businessName
              : follower.accountType === "sadhu"
              ? follower.sadhuName
              : follower.accountType === "tirth"
              ? follower.tirthName
              : follower.fullName,
        };
      })
    });

  } catch (error) {
    console.error("Error fetching followers:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
});


const getFollowing = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  try {
    const blockedUsers = await getBlockedUsersList(userId);

    // 31 Dec (faster lists): only the fields the list needs, as plain
    // objects (lean) instead of full Mongoose documents
    const following = await Friendship.find({ follower: userId })
      .select('following followStatus')
      .populate(
        'following',
        'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus'
      )
      .lean();

    const validFollowing = following.filter(f => f.following);

    const filtered = validFollowing.filter(f => {
      const uid = f.following._id.toString();
      return !blockedUsers.includes(uid);
    });

    res.status(200).json({
      success: true,
      count: filtered.length,
      following: filtered.map(f => {
        const user = f.following;
        return {
          id: user._id,
          firstName: user.firstName,
          lastName: user.lastName,
          fullName: user.fullName,
          profilePicture: user.profilePicture,
          username: user.username,
          jainAadharStatus: user.jainAadharStatus,
          followStatus: f.followStatus,
          accountType: user.accountType,
          businessName: user.businessName,
          sadhuName: user.sadhuName,
          tirthName: user.tirthName,

          // 👉 Display name logic updated
          displayName:
            user.accountType === "business"
              ? user.businessName
              : user.accountType === "sadhu"
              ? user.sadhuName
              : user.accountType === "tirth"
              ? user.tirthName
              : user.fullName,
        };
      })
    });

  } catch (error) {
    console.error("Error fetching following:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
});

// Check if a user is following another user
const checkFollowStatus = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body;
    const existingFriendship = await Friendship.findOne({ follower: followerId, following: followingId });
    if (existingFriendship) {
        return res.status(200).json({ status: existingFriendship.status });
    }
    return res.status(200).json({ status: 'not-following' });
});

// Accept a follow request
const acceptFollowRequest = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body;

    const updatedFriendship = await Friendship.findOneAndUpdate(
        { follower: followerId, following: followingId, followStatus: 'pending' },
        { followStatus: 'following' },
        { new: true }
    );
    if (!updatedFriendship) {
        return res.status(404).json({ message: 'Follow request not found or already accepted' });
    }
    await User.findByIdAndUpdate(followerId, {
        $addToSet: { friends: followingId }
    });
    await User.findByIdAndUpdate(followingId, {
        $addToSet: { friends: followerId }
    });
    res.status(200).json({ message: 'Follow request accepted', friendship: updatedFriendship });
});
const rejectFollowRequest = expressAsyncHandler(async (req, res) => {
  const { followerId, followingId } = req.body;

  // Find the existing request with 'pending' status
  const existingRequest = await Friendship.findOne({
    follower: followerId,
    following: followingId,
    followStatus: 'pending',
  });

  if (!existingRequest) {
    return res.status(404).json({
      success: false,
      message: 'No pending follow request found.',
    });
  }

  // 2.2.8 item 16: a rejected request is removed. Before, it was turned
  // into 'following', which made the rejected person a follower.
  await Friendship.deleteOne({ _id: existingRequest._id });
  await User.findByIdAndUpdate(followerId, { $pull: { friends: followingId } });
  await User.findByIdAndUpdate(followingId, { $pull: { friends: followerId } });
  await removeFollowNotifications(followerId, followingId);

  res.status(200).json({
    success: true,
    message: 'Follow request rejected.',
    followStatus: 'none',
  });
});
module.exports = {
    followUser,
    getFollowRequests,
    unfollowUser,
    getFollowers,
    getFollowing,
    checkFollowStatus,
    acceptFollowRequest,
    getFollowStatus,
    rejectFollowRequest
};
