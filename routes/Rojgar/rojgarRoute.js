// routes/rojgarRoute.js
const express = require("express");
const router = express.Router();
const upload = require("../../middlewares/upload");
const { authMiddleware } = require("../../middlewares/authMiddlewares");
const {
  createJob,
  getAllJobs,
  getJobById,
  updateJob,
  deleteJob,
  createRecruitee,
  getAllRecruitees,
  deleteRecruitee,
} = require("../../controller/Rojgar/rojgarController");
const {
  applyToJob,
  getApplicationsForJob,
  getMyApplications,
  updateApplicationStatus,
  getSuggestedJobs,
} = require("../../controller/Rojgar/jobApplicationController");
const {
  createFreelancer,
  getAllFreelancers,
  showInterest,
  getInterestedUsers,
  getMyInterests,
  deleteFreelancer,
  addPortfolioItem,
  deletePortfolioItem,
  updatePortfolioItem,
  updateFreelancer,
  getReviews,
  addReview,
  deleteReview,
  replyToReview,
} = require("../../controller/Rojgar/freelancerController");
const {
  getProfile,
  updateProfile,
  uploadCover,
  uploadPhoto,
  removePhoto,
  removeCover,
  getProfileBySlug,
  checkSlug,
  updateSlug,
} = require("../../controller/Rojgar/profileController");
// NEW: Consultant module
const consultant = require("../../controller/Rojgar/consultantController");
// NEW: Report (job / freelancer / seeker / consultant)
const report = require("../../controller/Rojgar/reportController");

// Routes for job operations
router.post("/create", upload.jobPostUpload, createJob);
router.post("/candidate", upload.candidateResumeUpload, createRecruitee);
router.get("/", getAllJobs);
router.get("/recruitee", getAllRecruitees);
// NEW: job profile delete (sirf owner / admin) — resume S3 se bhi hatta hai
router.delete("/recruitee/:id", authMiddleware, deleteRecruitee);

// ===== Job Application (Apply flow) — additive, keep ABOVE "/:id" =====
router.post("/apply", upload.candidateResumeUpload, applyToJob);
router.get("/applications/job/:jobId", getApplicationsForJob);
router.get("/applications/my/:userId", getMyApplications);
router.patch("/applications/:appId/status", updateApplicationStatus);
router.get("/suggested/:userId", getSuggestedJobs);

// ===== Freelancer (additive, keep ABOVE "/:id") =====
router.post("/freelancer/create", upload.jobPostUpload, createFreelancer);
router.get("/freelancer/all", getAllFreelancers);
router.post("/freelancer/interest", showInterest);
router.get("/freelancer/interested/:freelancerId", getInterestedUsers);
router.get("/freelancer/my-interests/:userId", getMyInterests);
router.post(
  "/freelancer/portfolio/:id",
  upload.jobPostUpload,
  addPortfolioItem,
);
router.delete("/freelancer/portfolio/:id/:itemId", deletePortfolioItem);
// NEW: portfolio project edit
router.put(
  "/freelancer/portfolio/:id/:itemId",
  upload.jobPostUpload,
  updatePortfolioItem,
);
// NEW: reviews / rating — keep ABOVE "/freelancer/:id"
router.get("/freelancer/:id/reviews", getReviews);
router.post("/freelancer/:id/reviews", authMiddleware, addReview);
router.delete(
  "/freelancer/:id/reviews/:reviewId",
  authMiddleware,
  deleteReview,
);
router.patch(
  "/freelancer/:id/reviews/:reviewId/reply",
  authMiddleware,
  replyToReview,
);
router.put("/freelancer/:id", upload.jobPostUpload, updateFreelancer);
router.delete("/freelancer/:id", deleteFreelancer);

// ===== Employment Profile (LinkedIn style) — keep ABOVE "/:id" =====
// NEW: public profile URL (slug) — keep ABOVE "/profile/:userId"
router.get("/profile/by-slug/:slug", getProfileBySlug);
router.get("/profile/slug-check/:slug", checkSlug);
router.put("/profile/:userId/slug", authMiddleware, updateSlug);
router.get("/profile/:userId", getProfile);
router.put("/profile/:userId", authMiddleware, updateProfile);
router.post(
  "/profile/:userId/cover",
  authMiddleware,
  upload.profileCoverUpload,
  uploadCover,
);
// NEW: Employment profile ki apni photo
router.post(
  "/profile/:userId/photo",
  authMiddleware,
  upload.employmentPhotoUpload,
  uploadPhoto,
);
// NEW: Employment profile se photo / cover hatao
router.delete("/profile/:userId/photo", authMiddleware, removePhoto);
router.delete("/profile/:userId/cover", authMiddleware, removeCover);

// ===== NEW: Consultant (Employment) — keep ABOVE "/:id" =====
// "/consultants/me..." wale routes "/consultants/:id..." se upar rakhne hai
router.get("/consultants", consultant.listConsultants);
router.get("/consultants/me", authMiddleware, consultant.getMyConsultant);
router.put("/consultants/me", authMiddleware, consultant.saveMyConsultant);
router.delete("/consultants/me", authMiddleware, consultant.deleteMyConsultant);
router.get(
  "/consultants/me/activity",
  authMiddleware,
  consultant.getMyActivity,
);
router.get(
  "/consultants/me/calls",
  authMiddleware,
  consultant.getIncomingCalls,
);
router.patch(
  "/consultants/bookings/:bookingId",
  authMiddleware,
  consultant.updateBooking,
);
// NEW (25 Dec, refund by request): user asks -> admin accepts / rejects -> refund to the
// original payment mode. No wallet. "/consultants/:id..." se upar.
router.get("/consultants/refunds", authMiddleware, consultant.getRefunds);
router.post(
  "/consultants/refunds",
  authMiddleware,
  consultant.createRefundRequest,
);
// OPTIONAL: refund screen for admins inside the app (own files; delete this line + the 2 files to remove)
router.use(
  "/consultants/admin/refunds",
  require("./consultantRefundAdminRoute"),
);
// NEW: Razorpay payment — "/consultants/pay/..." ko "/consultants/:id..." se upar rakhna
router.post(
  "/consultants/pay/extension-order",
  authMiddleware,
  consultant.createExtensionOrder,
);
router.post(
  "/consultants/pay/verify",
  authMiddleware,
  consultant.verifyPayment,
);
router.post(
  "/consultants/pay/:paymentId/release",
  authMiddleware,
  consultant.releasePayment,
);
// NEW (31 Dec): missed / failed call — keep the payment (call again free after 10 min),
// reschedule it (already paid), or a free call for the rest of a call that got cut off
router.post(
  "/consultants/pay/:paymentId/hold",
  authMiddleware,
  consultant.holdPayment,
);
router.post(
  "/consultants/pay/:paymentId/reschedule",
  authMiddleware,
  consultant.reschedulePayment,
);
router.post(
  "/consultants/pay/:paymentId/makeup",
  authMiddleware,
  consultant.makeupCall,
);
router.post(
  "/consultants/:id/pay/order",
  authMiddleware,
  consultant.createCallOrder,
);
router.patch(
  "/consultants/call-requests/:reqId",
  authMiddleware,
  consultant.updateCallRequest,
);
router.post(
  "/consultants/:id/favourite",
  authMiddleware,
  consultant.toggleFavourite,
);
router.post(
  "/consultants/:id/bookings",
  authMiddleware,
  consultant.createBooking,
);
router.post(
  "/consultants/:id/sessions",
  authMiddleware,
  consultant.recordSession,
);
router.get("/consultants/:id/reviews", consultant.getReviews);
router.post("/consultants/:id/reviews", authMiddleware, consultant.addReview);
router.post(
  "/consultants/:id/call-request",
  authMiddleware,
  consultant.createCallRequest,
);

// ===== NEW: Report — keep ABOVE "/:id" =====
router.post("/report", authMiddleware, report.reportEntity);
router.get("/reports", authMiddleware, report.listReports); // admin
router.patch("/reports/:reportId", authMiddleware, report.updateReportStatus); // admin
router.post("/:id/report", authMiddleware, report.reportJob);

router.get("/:id", getJobById);
router.put("/:id", updateJob);
router.delete("/:id", deleteJob);

module.exports = router;
