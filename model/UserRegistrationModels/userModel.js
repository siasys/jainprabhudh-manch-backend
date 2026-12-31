const mongoose = require("mongoose");
const validator = require("validator");
const {
  hashPassword,
  isPasswordMatched,
} = require("../../helpers/userHelpers");

// ---------------------------------------------------------------------------
// USER LOCATION SUB-SCHEMA
// strict:false -> Aadhar form jaise country-wise field names bhi save honge
//   India:  state, district, city
//   USA:    state, county, city
//   Canada: province, region, city
//   Japan:  prefecture, city
// address aur postal (pinCode/zip_code) yahan store NAHI hote.
// state/district/city declared rakhe hain -- purani India queries chalti rahein.
// ---------------------------------------------------------------------------
const userLocationSchema = new mongoose.Schema(
  {
    country: { type: String },
    state: { type: String },
    district: { type: String },
    city: { type: String },
  },
  { _id: false, strict: false, minimize: false },
);

const userSchema = new mongoose.Schema(
  {
    firstName: {
      type: String,
      // required: [true, 'First name is required'],
      // trim: true,
    },
    lastName: {
      type: String,
      // required: [true, 'Last name is required'],
    },
    fullName: {
      type: String,
      //required: false,
    },
    businessName: {
      type: String,
    },
    // ✅ NEW (2.2.0, item 35): job role / designation shown on the profile
    jobRole: {
      type: String,
      trim: true,
      maxlength: 60,
    },
    // ✅ NEW (2.2.0, item 38): unique @username. No default on purpose: the
    // unique index is sparse, so users without a username are simply skipped
    // (a null value would count as a duplicate).
    username: {
      type: String,
      lowercase: true,
      trim: true,
    },
    usernameChangedAt: {
      type: Date,
    },
    businessDate: {
      type: Date,
    },
    shravakId: {
      type: String,
    },
    sadhuName: {
      type: String,
    },
    tirthName: {
      type: String,
    },
    email: {
      type: String,
      // unique: true,
      // trim: true,
      // sparse: true,
      lowercase: true,
      validate: {
        validator: function (v) {
          if (!v) return true;
          return validator.isEmail(v);
        },
        message: (props) => `${props.value} is not a valid email address!`,
      },
    },
    isPhoneVerified: {
      type: Boolean,
      default: false,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    tempPhoneChange: {
      phoneNumber: String,
      code: String,
      expiresAt: Date,
    },
    tempEmailChange: {
      email: { type: String },
      code: { type: String },
      expiresAt: { type: Date },
    },
    verificationCode: {
      code: String,
      expiresAt: Date,
    },
    resetPasswordCode: {
      code: String,
      expiresAt: Date,
      attempts: Number, // galat OTP count (5 ke baad code band)
    },
    birthDate: {
      type: Date,
      // required: [true, 'Birth date is required'],
    },
    gender: {
      type: String,
      enum: ["Male", "Female"],
    },
    phoneNumber: {
      type: String,
      //  unique: true,
      //  sparse: true,
      // validate: {
      //   validator: function (v) {
      //     return /\d{10}/.test(v);
      //   },
      //   message: props => `${props.value} is not a valid phone number!`
      // },
      // required: [true, 'Phone number is required'],
    },
    password: {
      type: String,
      // required: [true, 'Password is required'],
    },
    accountType: {
      type: String,
      enum: ["user", "business", "sadhu", "tirth"],
      default: "user",
    },
    location: {
      type: userLocationSchema,
      default: () => ({}),
    },
    profilePicture: {
      type: String,
      default: null,
    },
    coverPicture: {
      type: String,
      default: null,
    },
    bio: {
      type: String,
    },
    privacy: {
      type: String,
      default: "public",
    },
    token: {
      type: String,
      default: null,
    },
    lastLogin: {
      type: Date,
      default: null,
    },
    jainAadharNumber: {
      type: String,
    },
    jainAadharStatus: {
      type: String,
      enum: ["none", "pending", "verified", "rejected"],
      default: "none",
    },
    jainAadharApplication: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "JainAadhar",
    },
    accountTitle: {
      type: String,
    },
    trialPeriodStart: {
      type: Date,
      default: Date.now,
    },
    trialPeriodEnd: {
      type: Date,
      default: function () {
        const date = new Date();
        date.setDate(date.getDate() + 7);
        return date;
      },
    },
    isTrialExpired: {
      type: Boolean,
      default: false,
    },
    role: {
      type: String,
      enum: ["user", "admin", "superadmin"],
      default: "user",
    },
    adminVerifiedAt: {
      type: Date,
    },
    adminPermissions: [
      {
        type: String,
        enum: [
          "manage_users",
          "verify_jain_aadhar",
          "manage_content",
          "manage_reports",
          "manage_sanghs",
          "manage_admins",
        ],
      },
    ],
    posts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Post",
        default: 0,
      },
    ],
    postCount: {
      type: Number,
      default: 0,
    },
    activeBoosts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "BoostPlan",
      },
    ],
    isBoostActive: {
      type: Boolean,
      default: false,
    },
    boosts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "BoostPlan",
      },
    ],

    likedPosts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Post",
      },
    ],
    friends: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    followedSanghs: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "HierarchicalSangh",
      },
    ],
    story: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Story",
      },
    ],
    mutedStoryUsers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    hiddenStoriesFrom: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    // ✅ NEW: Posts the user marked "Not interested" (Minis) — hidden from them
    notInterestedPosts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Post",
      },
    ],
    // ✅ NEW: Close friends list — posts/stories with visibility "close_friends"
    // are shown only to these users (utils/visibility.js)
    closeFriends: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    activity: {
      likes: [
        {
          postId: { type: mongoose.Schema.Types.ObjectId, ref: "Post" },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      comments: [
        {
          postId: { type: mongoose.Schema.Types.ObjectId, ref: "Post" },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      shares: [
        {
          postId: { type: mongoose.Schema.Types.ObjectId, ref: "Post" },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      saved: [
        {
          postId: { type: mongoose.Schema.Types.ObjectId, ref: "Post" },
          createdAt: { type: Date, default: Date.now },
        },
      ],
    },

    deletedAt: { type: Date },
    loginAttempts: {
      type: Number,
      default: 0,
    },
    lockUntil: {
      type: Date,
      default: null,
    },
    accountStatus: {
      type: String,
      enum: ["active", "deactivated", "inactive", "merged"],
      default: "active",
    },
    mergedInto: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    status: {
      type: String,
      enum: ["online", "offline"],
      default: "offline",
    },
    lastSeen: {
      type: Date,
      default: null,
    },
    blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

    // ── Saved delivery addresses (marketplace checkout) ──────
    // These used to live in browser localStorage, which meant every user
    // on the same device saw the same address book. Keeping them on the
    // user keeps them private and available on any device.
    addresses: [
      {
        fullName: { type: String, trim: true },
        phone: { type: String, trim: true },
        altPhone: { type: String, trim: true, default: "" },
        pincode: { type: String, trim: true },
        house: { type: String, trim: true },
        area: { type: String, trim: true },
        landmark: { type: String, trim: true, default: "" },
        city: { type: String, trim: true },
        state: { type: String, trim: true },
        type: {
          type: String,
          enum: ["Home", "Work", "Other"],
          default: "Home",
        },
        // Preselected at checkout. Only one may be true — enforced in the
        // controller, since Mongoose cannot express it on a subdocument.
        isDefault: { type: Boolean, default: false },
        createdAt: { type: Date, default: Date.now },
        updatedAt: { type: Date, default: Date.now },
      },
    ],
    fcmTokens: {
      type: [String],
      default: [],
    },

    activityJudge: [
      {
        activityId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Activity",
        },
        role: {
          type: String,
          enum: ["judge", "judge1", "judge2", "judge3"],
          default: "judge",
        },
      },
    ],

    sanghRoles: [
      {
        sanghId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "HierarchicalSangh",
        },
        role: {
          type: String,
          enum: [
            "president",
            "secretary",
            "treasurer",
            "member",
            "honoraryMember",
            "panchMember",
            "sanghSarakshak",
            "sanghMargdarshak",
            "sanghUpadhyaksh",
            "sanghSanghthanSachive",
            "sanghSahsachive",
            "sanghKoshadhyksha",
            "sanghPracharak",
            "sanghKarykarmPramukh",
            "sanghKaryakariniSadasya",
          ],
        },
        level: {
          type: String,
          enum: ["foundation", "country", "state", "district", "city", "area"],
        },
        sanghType: {
          type: String,
          enum: ["main", "women", "youth", "veerSena"],
          default: "main",
        },
      },
    ],
    // **Panch Roles (With Default Role 'panchMember')**
    panchRoles: [
      {
        panchId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Panch",
        },
        sanghId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "HierarchicalSangh",
        },
        role: {
          type: String,
          default: "panchMember",
        },
        level: {
          type: String,
          enum: ["city", "district", "state", "country"],
        },
      },
    ],
    tirthRoles: [
      {
        tirthId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Tirth",
        },
        role: {
          type: String,
          enum: ["manager", "assistant"],
        },
        approvedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    vyaparRoles: [
      {
        vyaparId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Vyapar",
        },
        role: {
          type: String,
          enum: ["owner", "manager"],
        },
        approvedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    sadhuRoles: [
      {
        sadhuId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Sadhu",
        },
        role: {
          type: String,
          enum: ["owner", "manager", "admin"],
        },
        approvedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
  },
  {
    timestamps: true,
  },
);

userSchema.pre("save", hashPassword);

// ✅ NEW (2.2.0, item 38): every new user gets a username made from the name
// (rajjain, rajjain2, ...) when signup did not send one. Covers every signup
// path that creates users with User.create / new User().save().
userSchema.pre("save", async function () {
  if (!this.isNew || this.username) return;
  try {
    const { baseForUser, generateUniqueUsername } = require("../../utils/username");
    const Model = this.constructor;
    this.username = await generateUniqueUsername(baseForUser(this), async (name) =>
      Boolean(await Model.exists({ username: name })),
    );
  } catch (err) {
    // Never block a signup because of the username; backfill script fixes it later.
    console.warn("⚠️ username auto-create skipped:", err.message);
  }
});
userSchema.methods.isPasswordMatched = isPasswordMatched;

// Update indexes to match schema changes
// userSchema.index({ phoneNumber: 1 }, { unique: true, sparse: true });
// userSchema.index({ email: 1 }, { unique: true, sparse: true });
// userSchema.index({ jainAadharNumber: 1 }, { sparse: true });
// userSchema.index({ jainAadharStatus: 1 });
userSchema.index({ role: 1 });
userSchema.index({ createdAt: -1 });

// Add compound indexes for common query patterns
userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ jainAadharStatus: 1, createdAt: -1 });

// ✅ PERF (added): login / send-otp / register / password-reset sab
// phoneNumber ya email se dhoondhte hai -- index na hone se poori collection scan hoti thi.
// Non-unique hai, isliye koi data/duplicate rule nahi badalta.
userSchema.index({ phoneNumber: 1 }, { name: "perf_phoneNumber" });
userSchema.index({ email: 1 }, { name: "perf_email" });
// GET /api/user search-mode filter (accountType + jainAadharStatus) + createdAt sort
userSchema.index(
  { accountType: 1, jainAadharStatus: 1, createdAt: -1 },
  { name: "perf_type_aadhar_created" },
);

// ✅ NEW (2.2.0, item 38): unique usernames. Sparse = users without one are
// not in the index. Name fixed so scripts/backfillUsernames.js creates the same one.
userSchema.index(
  { username: 1 },
  { unique: true, sparse: true, name: "username_1" },
);
// 2.2.5 indexes (31 Dec): these two ran over every user on each feed / story load.
userSchema.index({ closeFriends: 1 }, { name: "closeFriends_1" }); // who has me as a close friend
userSchema.index({ hiddenStoriesFrom: 1 }, { name: "hiddenStoriesFrom_1" }); // who hid stories from me

userSchema.methods.incrementLoginAttempts = async function () {
  this.loginAttempts += 1;
  if (this.loginAttempts >= 5) {
    this.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
  }
  await this.save();
};

module.exports = mongoose.model("User", userSchema);
