const express = require("express");
const {
  registerUser,
  getAllUsers,
  getUserById,
  updateUserById,
  loginUser,
  updatePrivacy,
  uploadProfilePicture,
  skipProfilePicture,
  logoutUser,
  searchUsers,
  verifyEmail,
  resendVerificationCode,
  requestPasswordReset,
  resetPassword,
  sendVerificationCode,
  getAllCities,
  sendChangeEmailOtp,
  verifyChangeEmail,
  changePassword,
  getCitiesByState,
  getUserByJainAadharNumber,
  verifyEmails,
  verifyOtp,
  verifyResetPassword,
  requestPasswordResetMobile,
  sendChangePhoneOtp,
  verifyChangePhone,
  verifyRegisterOtp,
  verifyOtpMobileEmail,
  sendOtp,
  registerFinalUser,
  resendOtp,
  getUserActivityByType,
  getCitiesByMultipleStates,
  trackScreenTime,
  getWeeklyScreenTime,
  getScreenTimeSummary,
  checkUsernameAvailable,
} = require("../../controller/UserRegistrationControllers/userController");
const { optionalAuth } = require("../../middlewares/optionalAuth");
const {
  authMiddleware,
  checkAccess,
  authenticate,
} = require("../../middlewares/authMiddlewares");
const upload = require("../../middlewares/upload");
const { check, param, body } = require("express-validator");
const rateLimit = require("express-rate-limit");
const {
  switchToUserToken,
} = require("../../controller/SanghControllers/hierarchicalSanghController");

const router = express.Router();

// Rate limiters
// 2.2.7 build 80: this limiter existed but was never attached to /login.
// Counts only FAILED attempts (a correct password never uses up the quota),
// per phone number / email + IP, so one person guessing can't lock out others.
const loginKey = (req) => {
  const b = req.body || {};
  const who = String(b.phoneNumber || b.email || "").replace(/\D/g, "").slice(-10) || String(b.email || "").toLowerCase();
  return `${req.ip}|${who}`;
};
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 failed attempts per number + IP per 15 minutes
  skipSuccessfulRequests: true,
  keyGenerator: loginKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Please try again later.",
  },
});
// Reset codes are 6 digits: limit guesses per number + IP the same way
const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: loginKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please try again later." },
});

// H1 (security.md): OTP and reset codes. Keyed on the phone number or email
// only (not the IP), so people sharing one mobile-network IP never block each
// other, and a changing IP does not give an attacker more guesses.
const whoKey = (req) => {
  const b = req.body || {};
  const digits = String(b.phoneNumber || "").replace(/\D/g, "").slice(-10);
  const email = String(b.email || "").trim().toLowerCase();
  return digits || email || `ip:${req.ip}`;
};
// Sending a code: at most 5 per number or email per 15 minutes (stops SMS/email bombing)
const otpSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: whoKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many codes requested. Please wait 15 minutes and try again." },
});
// Checking a code: at most 10 wrong tries per number or email per 15 minutes
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: whoKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many wrong codes. Please wait 15 minutes and try again." },
});
// Reset codes: on top of the number + IP limit, at most 30 wrong tries per
// number per hour from all IPs together (a 6-digit code lives 30 minutes)
const resetNumberLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true,
  keyGenerator: whoKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please try again later." },
});

// const registerLimiter = rateLimit({
//     windowMs: 60 * 60 * 1000, // 1 hour
//     max: 3, // 3 registration attempts per hour
//     message: {
//         success: false,
//         message: 'Too many registration attempts. Please try again later.'
//     }
// });

// Auth routes
router.post(
  "/register",
  [
    body("firstName")
      .trim()
      .isLength({ min: 2, max: 30 })
      .withMessage("First name must be between 2 and 30 characters"),
    body("lastName")
      .trim()
      .isLength({ min: 2, max: 30 })
      .withMessage("Last name must be between 2 and 30 characters"),
    body("password")
      .isLength({ min: 8 })
      .withMessage("Password must be at least 8 characters"),
    body("gender")
      .isIn(["Male", "Female", "Other"])
      .withMessage("Gender must be Male, Female, or Other"),
  ],
  registerUser,
);
router.post("/register-user", registerFinalUser);
router.post("/send-otp", otpSendLimiter, sendOtp);
router.post("/resend-otp", otpSendLimiter, resendOtp);
router.post("/verify-email-mobile-otp", otpVerifyLimiter, verifyOtpMobileEmail);
router.post("/verification-email", otpSendLimiter, sendVerificationCode);
router.post("/verify-email", otpVerifyLimiter, verifyEmail);
router.post("/verify-emails", otpVerifyLimiter, verifyEmails);
router.post("/resend-code", otpSendLimiter, resendVerificationCode);
router.post("/register-verify", otpVerifyLimiter, verifyRegisterOtp);
router.post("/verify-otp", otpVerifyLimiter, verifyOtp);
//router.get('/cities', getAllCities);
router.get("/location", getCitiesByState);
router.get("/location/multiple", getCitiesByMultipleStates);

// Password reset
router.post("/password-reset", otpSendLimiter, requestPasswordResetMobile);
router.post("/verify-reset-password", resetLimiter, resetNumberLimiter, verifyResetPassword);
router.post("/request-password-reset", otpSendLimiter, requestPasswordReset);
router.post("/reset-password", resetLimiter, resetNumberLimiter, resetPassword);
router.post("/login", loginLimiter, loginUser);

// ✅ NEW (2.2.0, item 38): username check — works with or without a token
// (signup screens have no token yet). Must stay above "/:id".
const usernameCheckLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { success: false, message: "Too many checks. Please wait a moment." },
});
router.get(
  "/username-available",
  usernameCheckLimiter,
  optionalAuth,
  checkUsernameAvailable,
);

// backend route

router.use(authMiddleware);
// 2.2.7 build 80: a malformed user id is a 400, not a server error (500)
router.param("id", (req, res, next, value) => {
  if (!require("mongoose").Types.ObjectId.isValid(String(value))) {
    return res.status(400).json({ success: false, message: "Invalid user id" });
  }
  return next();
});
router.post("/logout", logoutUser);
router.post("/switch-to-user", switchToUserToken); // authMiddleware upar router.use me already hai
// router.use(checkAccess);
router.post("/send-change-number-otp", sendChangePhoneOtp);
router.post("/verify-change-number", verifyChangePhone);
router.post("/send-change-email-otp", sendChangeEmailOtp);
router.post("/verify-change-email", verifyChangeEmail);
// Search users endpoint for suggestion/complaint recipient selection
router.get("/search", searchUsers);
router.get("/", getAllUsers);
router.get("/:id/activity/:type", getUserActivityByType);
router.post("/screentime/track", trackScreenTime);
router.get("/:id/screentime/weekly", getWeeklyScreenTime);
router.get("/:id/screentime/summary", getScreenTimeSummary);
router.get("/by-jain-aadhar/:number", getUserByJainAadharNumber);

router.post("/change-password", changePassword);
router.post(
  "/upload-profile-picture",
  upload.single("profilePicture"),
  upload.compressFiles,
  upload.uploadToS3,
  uploadProfilePicture,
);
router.post("/skip-profile-picture", skipProfilePicture);
router.put(
  "/update-privacy/:id",
  require("../../utils/ownership").requireSelf((req) => req.params.id, "privacy settings"),
  updatePrivacy,
);
router.put(
  "/:id",
  upload.fields([
    { name: "profilePicture", maxCount: 1 },
    { name: "coverPicture", maxCount: 1 },
  ]),
  upload.compressFiles,
  upload.uploadToS3,
  updateUserById,
);
router.get("/:id", getUserById);
module.exports = router;
