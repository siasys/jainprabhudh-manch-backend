const jwt = require("jsonwebtoken");
const AdminUser = require("../model/adminUserModel");
const { ROLES, ALL_PERMISSION_KEYS } = require("../config/permissions");
const { errorResponse } = require("../../utils/apiResponse");

/**
 * Verifies the admin token and loads the admin record with its app user.
 *
 * The admin token is issued only by the "switch" route, which checks the
 * person's normal app login first. It is signed with ADMIN_JWT_SECRET so a
 * plain app token can never reach an admin route, and vice versa.
 */
const protectAdmin = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      return errorResponse(res, "No authentication token provided", 401);
    }

    const token = header.split(" ")[1];
    const decoded = jwt.verify(token, process.env.ADMIN_JWT_SECRET);

    const admin = await AdminUser.findById(decoded.id).populate(
      "user",
      AdminUser.USER_FIELDS,
    );

    if (!admin) return errorResponse(res, "Admin access not found", 401);
    if (!admin.isActive)
      return errorResponse(res, "Your admin access has been turned off", 403);

    // The app account behind this access must still be usable
    if (!admin.user)
      return errorResponse(res, "The linked app account no longer exists", 401);
    if (admin.user.accountStatus === "deactivated")
      return errorResponse(res, "Your app account has been suspended", 403);

    req.admin = admin;

    /* ── Compatibility bridge ──────────────────────────────────
       Some existing controllers check req.user.role === 'superadmin'.
       We set a compatible shape so those routes work from the admin
       panel without being modified.
    ---------------------------------------------------------- */
    req.user = {
      _id: admin.user._id,
      role: "superadmin",
      adminPermissions: ALL_PERMISSION_KEYS,
      fullName: admin.user.fullName,
      email: admin.user.email,
    };
    req.userId = admin.user._id;

    next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return errorResponse(res, "Your session has expired. Please switch again.", 401);
    }
    return errorResponse(res, "Invalid authentication token", 401);
  }
};

/**
 * Permission guard.
 * Usage: router.get("/posts", can("post.view"), ctrl.list)
 */
const can = (permission) => (req, res, next) => {
  if (!req.admin) return errorResponse(res, "Not authenticated", 401);
  if (!req.admin.can(permission)) {
    return errorResponse(res, "You don't have permission to do this", 403);
  }
  next();
};

/**
 * Role guard — for Trustee / CEO only actions.
 */
const roleOnly = (...roles) => (req, res, next) => {
  if (!req.admin) return errorResponse(res, "Not authenticated", 401);
  if (!roles.includes(req.admin.role)) {
    return errorResponse(res, "Only senior admins can do this", 403);
  }
  next();
};

module.exports = { protectAdmin, can, roleOnly, ROLES };