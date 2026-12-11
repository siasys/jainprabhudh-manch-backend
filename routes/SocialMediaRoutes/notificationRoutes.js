const express = require('express');
const {sendNotification, getNotifications, getUnreadNotificationCount, markAllNotificationsRead, deleteNotification, respondToCollaboratorInvite} = require('../../controller/SocialMediaControllers/notificationController');
const router = express.Router();

router.post('/send', sendNotification);
router.get('/user/:userId', getNotifications);
router.get('/unread-count/:userId', getUnreadNotificationCount);
router.put('/read/:userId', markAllNotificationsRead);
router.delete('/delete/:notificationId', deleteNotification);
router.post("/collaborator/respond", respondToCollaboratorInvite);
module.exports = router;
