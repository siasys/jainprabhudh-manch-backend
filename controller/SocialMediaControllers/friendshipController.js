const Friendship = require('../../model/SocialMediaModels/friendshipModel');
const asyncHandler = require('express-async-handler');
const { isObjectIdOrHexString } = require('mongoose');
const Notification = require('../../model/SocialMediaModels/notificationModel');
const User = require('../../model/UserRegistrationModels/userModel');
const Block = require('../../model/Block User/Block');
const { recordSignal, WEIGHTS: SIGNAL } = require('../../utils/interest');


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

const actingAccountId = req => String(req.sangh?._id || req.user._id);

const matchesAccount = (id, owner) =>
    isObjectIdOrHexString(id) && String(id).toLowerCase() === owner;

const isOtherAccount = (id, owner) =>
    isObjectIdOrHexString(id) && !matchesAccount(id, owner);

const addFriends = (follower, following) => Promise.all([
    User.updateOne({ _id: follower }, { $addToSet: { friends: following } }),
    User.updateOne({ _id: following }, { $addToSet: { friends: follower } }),
]);

const followUser = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body || {};
    const owner = actingAccountId(req);
    if (followerId != null && !matchesAccount(followerId, owner)) {
        return res.status(403).json({ message: 'You can only follow from your own account' });
    }
    if (!isOtherAccount(followingId, owner)) {
        return res.status(400).json({ message: 'Invalid user to follow' });
    }

    const target = await User.findById(followingId).select('privacy').lean();
    if (!target) {
        return res.status(404).json({ message: 'User not found' });
    }
    const direction = { follower: owner, following: followingId };
    if (await Friendship.exists(direction)) {
        return res.status(400).json({ message: 'Already following this user' });
    }

    const followStatus = target.privacy === 'private' ? 'pending' : 'following';
    const friendship = await Friendship.create({ ...direction, followStatus });
    if (followStatus === 'following') {
        await addFriends(owner, followingId);
        recordSignal(owner, { creatorId: followingId, weight: SIGNAL.follow });
    }
    res.status(201).json({ message: 'User followed successfully', friendship });
});

const getFollowRequests = asyncHandler(async (req, res) => {
    if (!matchesAccount(req.params.userId, actingAccountId(req))) {
        return res.status(403).json({ message: 'You can only view your own follow requests' });
    }
    const userId = actingAccountId(req);
    const requests = await Friendship.find({ following: userId, followStatus: 'following' })
        .populate('follower', 'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName');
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

const deleteFollow = async (follower, following, followStatus) => {
    const direction = { follower, following };
    const { deletedCount } = await Friendship.deleteMany(
        followStatus ? { ...direction, followStatus } : direction
    );

    // Keep shared friend entries and the reciprocal follow if the other edge remains.
    const [remaining, reverse] = await Promise.all([
        Friendship.exists({ ...direction, followStatus: { $ne: 'unfollow' } }),
        Friendship.exists({
            follower: following,
            following: follower,
            followStatus: { $ne: 'unfollow' },
        }),
    ]);
    if (!remaining && !reverse) {
        await Promise.all([
            User.updateOne({ _id: follower }, { $pull: { friends: following } }),
            User.updateOne({ _id: following }, { $pull: { friends: follower } }),
        ]);
    }
    if (!remaining) {
        const result = await Notification.deleteMany({
            senderId: follower,
            receiverId: following,
            type: 'follow',
        });
        return { removed: deletedCount > 0, notificationDeleted: result.deletedCount > 0 };
    }
    return { removed: deletedCount > 0, notificationDeleted: false };
};

const unfollowUser = asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body || {};
    const owner = actingAccountId(req);
    if (followerId != null && !matchesAccount(followerId, owner)) {
        return res.status(403).json({ message: 'You can only unfollow from your own account' });
    }
    if (!isOtherAccount(followingId, owner)) {
        return res.status(400).json({ message: 'Invalid user to unfollow' });
    }

    const { removed, notificationDeleted } = await deleteFollow(owner, followingId);
    if (!removed) {
        return res.status(404).json({ message: 'Follow relationship not found' });
    }
    recordSignal(owner, { creatorId: followingId, weight: SIGNAL.unfollow });
    res.json({
        message: 'User unfollowed successfully',
        followStatus: 'unfollow',
        notificationDeleted,
    });
});

const removeFollower = asyncHandler(async (req, res) => {
    const { followerId } = req.body || {};
    const owner = actingAccountId(req);
    if (!isOtherAccount(followerId, owner)) {
        return res.status(400).json({ message: 'Invalid follower' });
    }

    const { removed } = await deleteFollow(followerId, owner, 'following');
    if (!removed) {
        return res.status(404).json({ message: 'Follow relationship not found' });
    }
    res.json({ success: true, message: 'Follower removed' });
});

const getFollowers = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  try {
    // ⭐ Blocked users list (both directions)
    const blockedUsers = await getBlockedUsersList(userId);

    const followers = await Friendship.find({ following: userId })
      .populate(
        'follower',
        'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName'
      );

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

    const following = await Friendship.find({ follower: userId })
      .populate(
        'following',
        'firstName lastName fullName profilePicture accountType businessName sadhuName tirthName'
      );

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

const respondToFollowRequest = accept => asyncHandler(async (req, res) => {
    const { followerId, followingId } = req.body || {};
    const owner = actingAccountId(req);
    if (followingId != null && !matchesAccount(followingId, owner)) {
        return res.status(403).json({ message: 'You can only respond to your own follow requests' });
    }
    if (!isOtherAccount(followerId, owner)) {
        return res.status(400).json({ message: 'Invalid follower' });
    }

    if (!accept) {
        const { removed } = await deleteFollow(followerId, owner, 'pending');
        if (!removed) {
            return res.status(404).json({ message: 'No pending follow request found' });
        }
        return res.json({ success: true, message: 'Follow request rejected' });
    }

    const friendship = await Friendship.findOneAndUpdate(
        { follower: followerId, following: owner, followStatus: 'pending' },
        { followStatus: 'following' },
        { new: true },
    );
    if (!friendship) {
        return res.status(404).json({ message: 'Follow request not found or already accepted' });
    }
    await addFriends(followerId, owner);
    recordSignal(followerId, { creatorId: owner, weight: SIGNAL.follow });
    res.json({ success: true, message: 'Follow request accepted', friendship });
});

const acceptFollowRequest = respondToFollowRequest(true);
const rejectFollowRequest = respondToFollowRequest(false);

module.exports = {
    followUser,
    getFollowRequests,
    unfollowUser,
    removeFollower,
    getFollowers,
    getFollowing,
    checkFollowStatus,
    acceptFollowRequest,
    getFollowStatus,
    rejectFollowRequest
};
