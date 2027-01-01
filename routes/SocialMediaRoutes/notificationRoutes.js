const express = require('express');
const {sendNotification, getNotifications, getUnreadNotificationCount, markAllNotificationsRead, deleteNotification, respondToCollaboratorInvite} = require('../../controller/SocialMediaControllers/notificationController');
const router = express.Router();

router.post('/send', sendNotification);
// 2.2.7 build 80: an account's notifications can be read only by that account
const { requireSelf } = require('../../utils/ownership');
const selfParam = requireSelf((req) => req.params.userId, 'notifications');
router.get('/user/:userId', selfParam, getNotifications);
router.get('/unread-count/:userId', selfParam, getUnreadNotificationCount);
router.put('/read/:userId', selfParam, markAllNotificationsRead);
router.delete('/delete/:notificationId', deleteNotification);
router.post("/collaborator/respond", respondToCollaboratorInvite);
module.exports = router;
