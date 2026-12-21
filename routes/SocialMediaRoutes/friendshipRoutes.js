const express = require('express');
const { 
    followUser, 
    unfollowUser, 
    getFollowers, 
    getFollowing, 
    checkFollowStatus, 
    acceptFollowRequest, 
    getFollowRequests,
    getFollowStatus,
    rejectFollowRequest
} = require('../../controller/SocialMediaControllers/friendshipController');
const { authMiddleware } = require('../../middlewares/authMiddlewares')
const {
    getCloseFriends,
    setCloseFriends,
    addCloseFriend,
    removeCloseFriend,
} = require('../../controller/SocialMediaControllers/closeFriendsController');
const rateLimit = require('express-rate-limit');
const router = express.Router();

router.use(authMiddleware);

// Rate limiting for follow/unfollow actions to prevent abuse
const followActionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 30, // limit each user to 30 follow/unfollow actions per 15 minutes
    message: {
        success: false,
        message: 'Too many follow/unfollow actions. Please try again later.'
    },
    standardHeaders: true,
    keyGenerator: (req) => req.user ? req.user.id : req.ip
});

// 2.2.7 build 80: follow only as yourself; accept / reject only requests sent
// to you; unfollow or remove a follower only in a follow you are part of.
const { requireSelf, requireSelfAmong } = require('../../utils/ownership');
const asFollower = requireSelf((req) => req.body && req.body.followerId, 'follows');
const asFollowed = requireSelf((req) => req.body && req.body.followingId, 'follow requests');
const inFollow = requireSelfAmong((req) => [req.body && req.body.followerId, req.body && req.body.followingId], 'follows');

// Follow a user
router.post('/follow', asFollower, followActionLimiter, followUser);
// Unfollow a user
router.post('/unfollow', inFollow, followActionLimiter, unfollowUser);
router.post('/reject', asFollowed, rejectFollowRequest);

// ✅ NEW: Close friends list (post/story privacy)
router.get('/close-friends', getCloseFriends);
router.put('/close-friends', setCloseFriends);
router.post('/close-friends/:userId', addCloseFriend);
router.delete('/close-friends/:userId', removeCloseFriend);

// Get all followers of a user
router.get('/followers/:userId', getFollowers);
// Get all users a user is following
router.get('/following/:userId', getFollowing);
//get follow request
router.get('/follow-requests/:userId', requireSelf((req) => req.params.userId, 'follow requests'), getFollowRequests);
router.get('/status/:followerId/:followingId', getFollowStatus);

// Check follow status
router.post('/follow-status', checkFollowStatus);
// Accept a follow request
router.patch('/accept', asFollowed, acceptFollowRequest);

module.exports = router;
