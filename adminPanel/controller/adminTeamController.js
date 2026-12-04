const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const AdminUser = require("../model/adminUserModel");
const User = require("../../model/UserRegistrationModels/userModel");
const { ALL_PERMISSION_KEYS, ROLES } = require("../config/permissions");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { logAction } = require("../utils/audit");

/* Helper — returns any permission keys that don't exist */
const findInvalidPermissions = (perms = []) =>
  perms.filter((p) => !ALL_PERMISSION_KEYS.includes(p));

/** Display name for an app user */
const nameOf = (u) =>
  u?.fullName ||
  `${u?.firstName || ""} ${u?.lastName || ""}`.trim() ||
  u?.businessName ||
  u?.sadhuName ||
  u?.tirthName ||
  "User";

/**
 * Can `actor` manage `target`?
 *
 *  - The Trustee sits at the top — nobody can manage them
 *  - The Trustee can manage everyone else
 *  - A CEO can only manage members they created themselves
 *  - One CEO cannot manage another CEO
 *  - Nobody can manage their own access through these routes
 */
const canManage = (actor, target) => {
  if (target.role === ROLES.TRUSTEE) return false;
  if (String(actor._id) === String(target._id)) return false;

  if (actor.role === ROLES.TRUSTEE) return true;

  if (actor.role === ROLES.CEO) {
    if (target.role === ROLES.CEO) return false;
    return String(target.createdBy) === String(actor._id);
  }

  return false;
};

const NO_ACCESS_MSG = "You don't have permission to manage this member";

/**
 * Tells the person they have been given, changed or removed access.
 * Never throws — a failed notification shouldn't block the main action.
 */
const notifyUser = async (userId, type, message) => {
  try {
    const Notification = mongoose.model("Notification");
    await Notification.create({
      senderId: userId,
      receiverId: userId,
      type,
      message,
    });
  } catch (e) {
    console.error("[adminPanel] admin access notification failed:", e.message);
  }
};

/* ═══════════════════════════════════════════════
   GET /api/admin-panel/team/search-users
   CEO picks a team member from the app's own users
   ═══════════════════════════════════════════════ */
const searchUsers = asyncHandler(async (req, res) => {
  const { q = "" } = req.query;

  if (q.trim().length < 2) {
    return successResponse(res, { users: [] }, "Type at least 2 characters");
  }

  const rx = new RegExp(q.trim(), "i");

  const users = await User.find({
    accountStatus: { $ne: "deactivated" },
    $or: [
      { fullName: rx },
      { firstName: rx },
      { lastName: rx },
      { email: rx },
      { phoneNumber: rx },
      { jainAadharNumber: rx },
    ],
  })
    .select(AdminUser.USER_FIELDS + " location city state")
    .limit(15)
    .lean();

  // Flag the ones who already have admin access
  const ids = users.map((u) => u._id);
  const existing = await AdminUser.find({ user: { $in: ids } })
    .select("user role")
    .lean();

  const map = {};
  existing.forEach((a) => (map[String(a.user)] = a.role));

  const data = users.map((u) => ({
    _id: u._id,
    name: nameOf(u),
    email: u.email || "",
    phone: u.phoneNumber || "",
    profilePicture: u.profilePicture || "",
    accountType: u.accountType,
    jainAadharStatus: u.jainAadharStatus,
    jainAadharNumber: u.jainAadharNumber || "",
    city: u.location?.city || u.city || "",
    state: u.location?.state || u.state || "",
    alreadyAdmin: !!map[String(u._id)],
    existingRole: map[String(u._id)] || null,
  }));

  return successResponse(res, { users: data }, "OK");
});

/* ═══════════════════════════════════════════════
   GET /api/admin-panel/team
   ═══════════════════════════════════════════════ */
const listMembers = asyncHandler(async (req, res) => {
  const { search = "", role, status } = req.query;

  const query = {};
  if (role) query.role = role;
  if (status === "active") query.isActive = true;
  if (status === "inactive") query.isActive = false;

  let members = await AdminUser.find(query)
    .populate("user", AdminUser.USER_FIELDS)
    .populate({ path: "createdBy", populate: { path: "user", select: "fullName firstName lastName" } })
    .sort({ createdAt: -1 });

  // Search runs on the linked user's details, so it happens after populate
  if (search.trim()) {
    const rx = new RegExp(search.trim(), "i");
    members = members.filter((m) => {
      const s = m.toSafeJSON();
      return (
        rx.test(s.name) ||
        rx.test(s.email || "") ||
        rx.test(s.phone || "") ||
        rx.test(m.designation || "")
      );
    });
  }

  return successResponse(
    res,
    members.map((m) => ({
      ...m.toSafeJSON(),
      // raw permissions too — needed by the edit screen's checkboxes
      rawPermissions: m.permissions,
      createdBy: m.createdBy
        ? { _id: m.createdBy._id, name: nameOf(m.createdBy.user), role: m.createdBy.role }
        : null,
    })),
    "OK",
  );
});

/* ═══════════════════════════════════════════════
   GET /api/admin-panel/team/:id
   ═══════════════════════════════════════════════ */
const getMember = asyncHandler(async (req, res) => {
  const member = await AdminUser.findById(req.params.id).populate(
    "user",
    AdminUser.USER_FIELDS,
  );
  if (!member) return errorResponse(res, "Member not found", 404);

  return successResponse(
    res,
    { ...member.toSafeJSON(), rawPermissions: member.permissions },
    "OK",
  );
});

/* ═══════════════════════════════════════════════
   POST /api/admin-panel/team
   Body: { userId, role, permissions, designation }

   No password is created. The person signs in to the app
   as usual and switches across.
   ═══════════════════════════════════════════════ */
const createMember = asyncHandler(async (req, res) => {
  const {
    userId,
    designation = "",
    role = ROLES.MEMBER,
    permissions = [],
  } = req.body;

  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    return errorResponse(res, "Please pick an app user", 400);
  }

  const user = await User.findById(userId).select(AdminUser.USER_FIELDS);
  if (!user) return errorResponse(res, "That app user no longer exists", 404);
  if (user.accountStatus === "deactivated") {
    return errorResponse(res, "That app account is suspended", 400);
  }

  const exists = await AdminUser.findOne({ user: userId });
  if (exists) {
    return errorResponse(res, "This person already has admin access", 400);
  }

  // Role rules:
  //  - A Trustee is never created here (seed script only)
  //  - Only the Trustee can create a CEO
  //  - Everyone else becomes a member
  let finalRole = ROLES.MEMBER;
  if (role === ROLES.CEO && req.admin.role === ROLES.TRUSTEE) {
    finalRole = ROLES.CEO;
  }

  let finalPermissions = [];
  if (finalRole === ROLES.MEMBER) {
    const invalid = findInvalidPermissions(permissions);
    if (invalid.length) {
      return errorResponse(res, `Invalid permissions: ${invalid.join(", ")}`, 400);
    }
    finalPermissions = permissions;
  }

  const member = await AdminUser.create({
    user: userId,
    designation: designation.trim(),
    role: finalRole,
    permissions: finalPermissions,
    createdBy: req.admin._id,
  });

  await member.populate("user", AdminUser.USER_FIELDS);

  await notifyUser(
    userId,
    "admin_access_granted",
    finalRole === ROLES.CEO
      ? "Aapko Jain Prabuddh Manch ka admin panel access mila hai (CEO). Laptop se jaintva.com kholein aur sidebar me 'Switch to Admin Panel' dabayein."
      : `Aapko admin panel ka access mila hai${designation ? ` — ${designation}` : ""}. Laptop se jaintva.com kholein aur sidebar me 'Switch to Admin Panel' dabayein.`,
  );

  await logAction(req, {
    action: "team.create",
    targetType: "AdminUser",
    targetId: member._id,
    description: `Gave ${nameOf(user)} ${finalRole} access`,
    meta: { permissions: finalPermissions, userId: String(userId) },
  });

  return successResponse(res, member.toSafeJSON(), "Access granted", 201);
});

/* ═══════════════════════════════════════════════
   PUT /api/admin-panel/team/:id
   Only the designation can be changed here — name, email
   and phone belong to the person's app account.
   ═══════════════════════════════════════════════ */
const updateMember = asyncHandler(async (req, res) => {
  const { designation } = req.body;

  const member = await AdminUser.findById(req.params.id).populate(
    "user",
    AdminUser.USER_FIELDS,
  );
  if (!member) return errorResponse(res, "Member not found", 404);

  if (!canManage(req.admin, member)) {
    return errorResponse(res, NO_ACCESS_MSG, 403);
  }

  if (designation !== undefined) member.designation = designation.trim();
  await member.save();

  await logAction(req, {
    action: "team.update",
    targetType: "AdminUser",
    targetId: member._id,
    description: `Updated the designation for ${member.toSafeJSON().name}`,
  });

  return successResponse(res, member.toSafeJSON(), "Member updated");
});

/* ═══════════════════════════════════════════════
   PUT /api/admin-panel/team/:id/permissions
   ═══════════════════════════════════════════════ */
const updatePermissions = asyncHandler(async (req, res) => {
  const { permissions = [] } = req.body;

  const member = await AdminUser.findById(req.params.id).populate(
    "user",
    AdminUser.USER_FIELDS,
  );
  if (!member) return errorResponse(res, "Member not found", 404);

  if (!canManage(req.admin, member)) {
    return errorResponse(res, NO_ACCESS_MSG, 403);
  }

  if (member.role !== ROLES.MEMBER) {
    return errorResponse(
      res,
      "Trustees and CEOs already have full access, so permissions cannot be set for them",
      400,
    );
  }

  const invalid = findInvalidPermissions(permissions);
  if (invalid.length) {
    return errorResponse(res, `Invalid permissions: ${invalid.join(", ")}`, 400);
  }

  const before = [...member.permissions];
  member.permissions = permissions;
  await member.save();

  await notifyUser(
    member.user._id,
    "admin_access_changed",
    "Aapke admin panel access me badlav hua hai. Panel kholkar dekh lein ki ab kya-kya available hai.",
  );

  await logAction(req, {
    action: "team.permissions_update",
    targetType: "AdminUser",
    targetId: member._id,
    description: `Updated permissions for ${member.toSafeJSON().name} (${permissions.length} granted)`,
    meta: { before, after: permissions },
  });

  return successResponse(res, member.toSafeJSON(), "Permissions updated");
});

/* ═══════════════════════════════════════════════
   PATCH /api/admin-panel/team/:id/toggle
   ═══════════════════════════════════════════════ */
const toggleActive = asyncHandler(async (req, res) => {
  const member = await AdminUser.findById(req.params.id).populate(
    "user",
    AdminUser.USER_FIELDS,
  );
  if (!member) return errorResponse(res, "Member not found", 404);

  if (!canManage(req.admin, member)) {
    return errorResponse(res, NO_ACCESS_MSG, 403);
  }

  member.isActive = !member.isActive;
  await member.save();

  await notifyUser(
    member.user._id,
    member.isActive ? "admin_access_granted" : "admin_access_revoked",
    member.isActive
      ? "Aapka admin panel access dobara chaalu kar diya gaya hai."
      : "Aapka admin panel access band kar diya gaya hai. App normal chalti rahegi.",
  );

  await logAction(req, {
    action: member.isActive ? "team.activate" : "team.deactivate",
    targetType: "AdminUser",
    targetId: member._id,
    description: `${member.isActive ? "Restored" : "Turned off"} admin access for ${member.toSafeJSON().name}`,
  });

  return successResponse(
    res,
    { isActive: member.isActive },
    member.isActive ? "Access restored" : "Access turned off",
  );
});

/* ═══════════════════════════════════════════════
   DELETE /api/admin-panel/team/:id
   Removes admin access. The app account is untouched.
   ═══════════════════════════════════════════════ */
const removeMember = asyncHandler(async (req, res) => {
  const member = await AdminUser.findById(req.params.id).populate(
    "user",
    AdminUser.USER_FIELDS,
  );
  if (!member) return errorResponse(res, "Member not found", 404);

  if (!canManage(req.admin, member)) {
    return errorResponse(res, NO_ACCESS_MSG, 403);
  }

  const name = member.toSafeJSON().name;
  const userId = member.user?._id;

  await member.deleteOne();

  if (userId) {
    await notifyUser(
      userId,
      "admin_access_revoked",
      "Aapka admin panel access hata diya gaya hai. Aapka Jaintva account normal chalta rahega.",
    );
  }

  await logAction(req, {
    action: "team.remove",
    targetType: "AdminUser",
    targetId: req.params.id,
    description: `Removed admin access for ${name}`,
  });

  return successResponse(res, null, "Admin access removed");
});

module.exports = {
  searchUsers,
  listMembers,
  getMember,
  createMember,
  updateMember,
  updatePermissions,
  toggleActive,
  removeMember,
};