const asyncHandler = require("express-async-handler");
const jwt = require("jsonwebtoken");
const AdminUser = require("../model/adminUserModel");
const { PERMISSIONS, PRESETS } = require("../config/permissions");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { logAction } = require("../utils/audit");

const signAdminToken = (adminId, userId) =>
  jwt.sign({ id: adminId, user: userId }, process.env.ADMIN_JWT_SECRET, {
    expiresIn: process.env.ADMIN_JWT_EXPIRY || "7d",
  });

/* ═══════════════════════════════════════════════════════════
   GET /api/admin-panel/auth/check
   Runs on the APP's token. Tells the web app whether to show
   the "Switch to Admin Panel" button in the sidebar.
   ═══════════════════════════════════════════════════════════ */
const checkAdminAccess = asyncHandler(async (req, res) => {
  const admin = await AdminUser.findOne({ user: req.user._id }).lean();

  if (!admin || !admin.isActive) {
    return successResponse(res, { hasAccess: false }, "OK");
  }

  return successResponse(
    res,
    {
      hasAccess: true,
      role: admin.role,
      designation: admin.designation || "",
    },
    "OK",
  );
});

/* ═══════════════════════════════════════════════════════════
   POST /api/admin-panel/auth/switch
   Runs on the APP's token. Hands back an admin token.

   This is the only way into the panel — there is no separate
   admin password. Whoever is signed in to the app is who the
   panel sees.
   ═══════════════════════════════════════════════════════════ */
const switchToAdmin = asyncHandler(async (req, res) => {
  const admin = await AdminUser.findOne({ user: req.user._id }).populate(
    "user",
    AdminUser.USER_FIELDS,
  );

  if (!admin) {
    return errorResponse(res, "You don't have admin access", 403);
  }
  if (!admin.isActive) {
    return errorResponse(res, "Your admin access has been turned off", 403);
  }
  if (admin.user?.accountStatus === "deactivated") {
    return errorResponse(res, "Your app account has been suspended", 403);
  }

  admin.lastLoginAt = new Date();
  admin.lastLoginIp = req.ip || "";
  await admin.save({ validateBeforeSave: false });

  req.admin = admin;
  await logAction(req, {
    action: "auth.switch",
    targetType: "AdminUser",
    targetId: admin._id,
    description: `${admin.toSafeJSON().name} opened the admin panel`,
  });

  return successResponse(
    res,
    {
      token: signAdminToken(admin._id, admin.user._id),
      admin: admin.toSafeJSON(),
    },
    "Welcome to the admin panel",
  );
});

/* ───────────── GET /api/admin-panel/auth/me ───────────── */
const getMe = asyncHandler(async (req, res) => {
  return successResponse(res, { admin: req.admin.toSafeJSON() }, "OK");
});

/* ───────────── GET /api/admin-panel/permissions ─────────────
   Powers the "Assign Permissions" screen on the frontend */
const getPermissionList = asyncHandler(async (req, res) => {
  return successResponse(res, { modules: PERMISSIONS, presets: PRESETS }, "OK");
});

module.exports = {
  checkAdminAccess,
  switchToAdmin,
  getMe,
  getPermissionList,
};