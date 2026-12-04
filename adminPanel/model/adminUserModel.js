/**
 * ADMIN PANEL — AdminUser
 *
 * This record no longer holds a person's details. It only says WHICH app
 * user has admin access and WHAT that access is. Name, email, phone and
 * photo all come from the linked User, so they stay in one place.
 *
 * Collection: adminusers
 */

const mongoose = require("mongoose");
const { ROLES, FULL_ACCESS_ROLES } = require("../config/permissions");

const adminUserSchema = new mongoose.Schema(
  {
    // The app account this access belongs to
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "An app user must be linked"],
      unique: true, // one admin record per user
    },

    role: {
      type: String,
      enum: [ROLES.TRUSTEE, ROLES.CEO, ROLES.MEMBER],
      default: ROLES.MEMBER,
    },

    // Only relevant when role = "member".
    // Trustees and CEOs get full access automatically.
    permissions: {
      type: [String],
      default: [],
    },

    designation: {
      type: String,
      trim: true, // e.g. "Post Moderator", "Tirth Head"
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AdminUser",
      default: null,
    },

    lastLoginAt: { type: Date, default: null },
    lastLoginIp: { type: String, default: "" },
  },
  { timestamps: true },
);

adminUserSchema.index({ role: 1, isActive: 1 });

/* ───────────── Methods ───────────── */

// Permission check — always true for Trustee and CEO
adminUserSchema.methods.can = function (permission) {
  if (FULL_ACCESS_ROLES.includes(this.role)) return true;
  return this.permissions.includes(permission);
};

/**
 * Safe object for the frontend.
 * Call .populate("user") first, otherwise name and email come back empty.
 */
adminUserSchema.methods.toSafeJSON = function () {
  const { ALL_PERMISSION_KEYS } = require("../config/permissions");
  const u = this.user && this.user.firstName !== undefined ? this.user : null;

  const name = u
    ? u.fullName ||
      `${u.firstName || ""} ${u.lastName || ""}`.trim() ||
      u.businessName ||
      u.sadhuName ||
      u.tirthName ||
      "User"
    : "";

  return {
    _id: this._id,
    userId: u ? u._id : this.user,
    name,
    email: u ? u.email : "",
    phone: u ? u.phoneNumber : "",
    profilePicture: u ? u.profilePicture : "",
    accountType: u ? u.accountType : "",
    jainAadharNumber: u ? u.jainAadharNumber : "",
    jainAadharStatus: u ? u.jainAadharStatus : "",
    role: this.role,
    designation: this.designation,
    isActive: this.isActive,
    // Full-access roles receive the complete list so the frontend's
    // can() check stays consistent with the backend's
    permissions: FULL_ACCESS_ROLES.includes(this.role)
      ? ALL_PERMISSION_KEYS
      : this.permissions,
    lastLoginAt: this.lastLoginAt,
    createdAt: this.createdAt,
  };
};

/** Fields a populate("user") needs for toSafeJSON to work */
adminUserSchema.statics.USER_FIELDS =
  "firstName lastName fullName businessName sadhuName tirthName email " +
  "phoneNumber profilePicture accountType jainAadharNumber jainAadharStatus accountStatus";

module.exports = mongoose.model("AdminUser", adminUserSchema);