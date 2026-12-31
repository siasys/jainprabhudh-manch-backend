// controller/Rojgar/consultantController.js
// NEW: Consultant module ki APIs (card, list, booking, session, review, saved, call request).
// UPDATED: Video call + extension ab Razorpay se pehle pay hoti hai (utils/consultantPayments.js).
// Booking / chat pehle jaisa. Purane free records "free_test" hi rehte hai.
const crypto = require("crypto");
const mongoose = require("mongoose");
const {
  Consultant,
  ConsultantBooking,
  ConsultantSession,
  ConsultantReview,
  ConsultantFavourite,
  ConsultantCallRequest,
  ConsultantPayment, // NEW
} = require("../../model/Rojgar Modal/ConsultantModel");
const ConsultantCall = require("../../model/Rojgar Modal/ConsultantCallModel");
const Notification = require("../../model/SocialMediaModels/notificationModel");
const User = require("../../model/UserRegistrationModels/userModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
// NEW: Razorpay payment helpers
const {
  razorpay,
  paymentRequired,
  refundPayment,
  refundIfCallNotStarted,
  sweepStalePayments,
  startSweeper,
  requestsEnabled, // NEW (25 Dec): refund by request
  REFUND_WINDOW_DAYS, // NEW
  REFUND_WAIT_HOURS, // NEW
  REVIEW_WINDOW_DAYS, // NEW
  // NEW (31 Dec): missed / failed call — payment kept (call again free, reschedule, refund)
  returnPayment,
  holdForRetry,
  pushEvent,
  notifyUser,
  indiaTime,
  RETRY_WAIT_MINUTES,
  RETRY_HOLD_HOURS,
} = require("../../utils/consultantPayments");
// NEW (25 Dec): refund requests — user asks, admin accepts / rejects, refund to original mode
const refunds = require("../../utils/consultantRefunds");
const {
  ConsultantRefundRequest,
} = require("../../model/Rojgar Modal/ConsultantRefundModel");
startSweeper(); // atke hue payments ka auto refund (har 10 min)
// NEW (25 Dec): booked call reminders (1 hour + 10 min before) — every minute
const reminders = require("../../utils/consultantReminders");
reminders.startReminderTimer();

// NEW: real-time (socket) — har user apne userId wale room me hota hai (websocket/socket.js).
// Naya socket nahi banta; socket band ho ya fail ho to API phir bhi chalti hai.
const emitTo = (userId, event, data) => {
  try {
    const { getIo } = require("../../websocket/socket");
    getIo().to(String(userId)).emit(event, data);
  } catch (e) {
    console.error("consultant socket emit error:", e.message);
  }
};

// ---------- Frontend consultantData.js jaisa hi (dono jagah same rakhna) ----------
const CALL_PACKAGES = [
  { id: "quick", label: "Quick call", price: 50, minutes: 5 },
  { id: "focus", label: "Focused call", price: 100, minutes: 10 },
  { id: "deep", label: "Deep dive", price: 200, minutes: 20 },
  // NEW: lambi calls (frontend consultantData.js jaisa)
  { id: "extended", label: "Extended call", price: 300, minutes: 30 },
  { id: "strategy", label: "Strategy call", price: 450, minutes: 45 },
  { id: "full-session", label: "Full session", price: 600, minutes: 60 },
];
const CHAT_PACKAGES = [
  { id: "chat-1", label: "Quick chat", price: 50, days: 1 },
  { id: "chat-3", label: "Guided chat", price: 100, days: 3 },
  { id: "chat-7", label: "Full support", price: 200, days: 7 },
];
const TIME_SLOTS = ["09:00", "10:30", "12:00", "14:00", "16:00", "18:00"];
const CATEGORIES = [
  "Career",
  "Legal",
  "Finance",
  "Wellness",
  "Education",
  "Technology",
];
// UPDATED: naye options (frontend ConsultantProfileForm jaisa)
const RESPONSE_TIMES = [
  "5 min",
  "10 min",
  "15 min",
  "20 min",
  "30 min",
  "45 min",
  "60 min",
  "90 min",
  "120 min",
];
const RATES = [1, 1.2, 1.4];
const TONES = ["rose", "indigo", "emerald", "amber", "violet", "sky"];
const CALL_REQUEST_MINUTES = 10; // room bhi 10 min me expire hota hai
const PLATFORM_FEE_PERCENT = 25; // NEW: frontend consultantData.js jaisa
// UPDATED: customer sirf consultant ka price deta hai — 25% usi me se Jaintva rakhta hai, baaki consultant ko
const MAX_CALL_PRICE = 10000; // NEW: ₹ per minute ki upar ki limit

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));
const same = (a, b) => !!a && !!b && String(a) === String(b);
const txt = (v, max) =>
  String(v ?? "")
    .trim()
    .slice(0, max);
const list = (v, maxItems, maxLen) => {
  const arr = Array.isArray(v) ? v : String(v || "").split(",");
  return [...new Set(arr.map((x) => txt(x, maxLen)).filter(Boolean))].slice(
    0,
    maxItems,
  );
};
const priceFor = (base, multiplier) =>
  Math.round((base * (Number(multiplier) || 1)) / 10) * 10;
// NEW: har call time ka consultant ka apna price (packagePrices)
const MAX_PACKAGE_PRICE = 100000;
const packagePriceOf = (c, pkgId) => {
  const row = (c?.packagePrices || []).find((p) => p.packageId === pkgId);
  return row ? Number(row.price) || 0 : 0;
};
const hasPackagePrices = (c) =>
  Array.isArray(c?.packagePrices) && c.packagePrices.length > 0;
// packagePrices bhare ho to sirf wahi call time milte hai
const offers = (c, pkg) =>
  !!pkg && (!hasPackagePrices(c) || packagePriceOf(c, pkg.id) > 0);
// Price: 1) package ka apna price  2) ₹/min rate  3) purana multiplier
const callPriceOf = (c, pkg) =>
  packagePriceOf(c, pkg.id) ||
  (Number(c?.callPrice) > 0
    ? Math.round(Number(c.callPrice) * pkg.minutes)
    : priceFor(pkg.price, c?.rateMultiplier));
// body.packagePrices: { quick: 50 } ya [{ packageId, price }] -> saaf list (undefined = nahi bheja)
const cleanPackagePrices = (raw) => {
  if (raw === undefined || raw === null) return undefined;
  const entries = Array.isArray(raw)
    ? raw.map((p) => [p?.packageId, p?.price])
    : typeof raw === "object"
      ? Object.entries(raw)
      : [];
  const out = [];
  for (const [id, value] of entries) {
    if (value === "" || value === null || value === undefined) continue;
    if (!CALL_PACKAGES.some((p) => p.id === id)) continue;
    const price = Math.round(Number(value));
    if (!Number.isFinite(price) || price < 1 || price > MAX_PACKAGE_PRICE)
      return null; // galat price
    if (!out.some((p) => p.packageId === id))
      out.push({ packageId: id, price });
  }
  return out;
};
const feeOf = (price) =>
  Math.round(((Number(price) || 0) * PLATFORM_FEE_PERCENT) / 100);
// NEW: consultant ko kitna milega (price - 25%)
const shareOf = (price) => Math.max(0, (Number(price) || 0) - feeOf(price));

// ---------- NEW: Bank details (payout) ----------
// Account number AES-256-GCM se encrypt hota hai. Key: .env me BANK_DETAILS_SECRET (lambi random string).
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const bankKey = () => {
  const secret = String(process.env.BANK_DETAILS_SECRET || "").trim();
  return secret ? crypto.createHash("sha256").update(secret).digest() : null;
};
const encryptAccount = (plain) => {
  const key = bankKey();
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([
    cipher.update(String(plain), "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), enc]
    .map((b) => b.toString("base64"))
    .join(".");
};
// Owner ko sirf masked — pura account number kabhi response me nahi
const maskedBank = (b) =>
  b && b.accountLast4
    ? {
        holderName: b.holderName || "",
        bankName: b.bankName || "",
        ifsc: b.ifsc || "",
        accountMasked: `XXXX${b.accountLast4}`,
        updatedAt: b.updatedAt || null,
      }
    : null;
// body.bankDetails -> { value } | { error } | null (nahi bheja)
const cleanBank = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const holderName = txt(raw.holderName, 80);
  const bankName = txt(raw.bankName, 80);
  const accountNumber = String(raw.accountNumber || "").replace(/\s+/g, "");
  const ifsc = String(raw.ifsc || "")
    .replace(/\s+/g, "")
    .toUpperCase();
  if (holderName.length < 2) return { error: "Enter the account holder name." };
  if (bankName.length < 2) return { error: "Enter your bank name." };
  if (!/^\d{9,18}$/.test(accountNumber))
    return { error: "Enter a valid account number (9 to 18 digits)." };
  if (!IFSC_RE.test(ifsc))
    return { error: "Enter a valid IFSC code (e.g. SBIN0001234)." };
  const accountEnc = encryptAccount(accountNumber);
  if (!accountEnc)
    return {
      error: "Bank details cannot be saved right now. Please try again later.",
    };
  return {
    value: {
      holderName,
      bankName,
      ifsc,
      accountLast4: accountNumber.slice(-4),
      accountEnc,
      updatedAt: new Date(),
    },
  };
};

const cdn = (url) => (url ? convertS3UrlToCDN(url) : "");
const fail = (res, status, message) =>
  res.status(status).json({ success: false, message });
const serverError = (res, label, error) => {
  console.error(`${label}:`, error);
  return res.status(500).json({ success: false, message: error.message });
};

// Notification fail ho to request nahi rukti (FCM post-save hook se jata hai)
const notify = async (data) => {
  try {
    await Notification.create(data);
  } catch (e) {
    console.error("consultant notification error:", e.message);
  }
};

// Login user ka naam + photo (incoming call popup ke liye)
const meOf = async (req) => {
  try {
    const u = await User.findById(req.userId)
      .select("fullName profilePicture")
      .lean();
    return {
      name: txt(u?.fullName || req.user?.fullName, 80),
      picture: cdn(u?.profilePicture),
    };
  } catch {
    return { name: txt(req.user?.fullName, 80), picture: "" };
  }
};

// Login user ka naam (notification / booking me dikhane ke liye)
const nameOf = async (req) => {
  if (req.user?.fullName) return txt(req.user.fullName, 80);
  try {
    const u = await User.findById(req.userId).select("fullName").lean();
    return txt(u?.fullName, 80);
  } catch {
    return "";
  }
};

const userView = (u) =>
  u && u._id
    ? {
        _id: u._id,
        fullName: u.fullName || "",
        profilePicture: cdn(u.profilePicture),
      }
    : null;

// UPDATED: bankDetails kabhi public data me nahi (owner ko alag se masked milta hai)
const consultantView = ({ bankDetails, ...c }) => ({
  ...c,
  user: userView(c.user) || (c.user ? { _id: c.user } : null),
});

const findActiveConsultant = (id) =>
  isId(id) ? Consultant.findOne({ _id: id, active: true }).lean() : null;

// Rating dobara nikal kar card par save
const recalcRating = async (consultantId) => {
  const [stats] = await ConsultantReview.aggregate([
    {
      $match: { consultant: new mongoose.Types.ObjectId(String(consultantId)) },
    },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  const ratingAvg = stats ? Math.round(stats.avg * 10) / 10 : 0;
  const ratingCount = stats ? stats.count : 0;
  await Consultant.findByIdAndUpdate(consultantId, { ratingAvg, ratingCount });
  return { ratingAvg, ratingCount };
};

// "2026-11-28" -> din ka farak aaj se (UTC)
const dayDiff = (dateKey) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return NaN;
  const [y, m, d] = dateKey.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d);
  const now = new Date();
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return Math.round((target - today) / 86400000);
};

// ================= LIST (public) =================
// GET /consultants
exports.listConsultants = async (req, res) => {
  try {
    const docs = await Consultant.find({ active: true })
      .populate("user", "fullName profilePicture")
      .sort({ online: -1, ratingAvg: -1, createdAt: -1 })
      .limit(300)
      .lean();
    // jis user ka account delete ho gaya uska card mat dikhao
    const data = docs.filter((c) => c.user && c.user._id).map(consultantView);
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    serverError(res, "List Consultants Error", error);
  }
};

// ================= MY CARD =================
// GET /consultants/me
exports.getMyConsultant = async (req, res) => {
  try {
    const doc = await Consultant.findOne({ user: req.userId })
      .select("+bankDetails") // NEW: owner ko masked bank details
      .populate("user", "fullName profilePicture")
      .lean();
    res.status(200).json({
      success: true,
      data: doc
        ? { ...consultantView(doc), bankDetails: maskedBank(doc.bankDetails) }
        : null,
    });
  } catch (error) {
    serverError(res, "Get My Consultant Error", error);
  }
};

// PUT /consultants/me  — card banao ya edit karo
exports.saveMyConsultant = async (req, res) => {
  try {
    const b = req.body || {};
    const name = txt(b.name, 80);
    const role = txt(b.role, 80);
    const bio = txt(b.bio, 1000);
    const experience = Number(b.experience);
    const languages = list(b.languages, 8, 30);
    const tags = list(b.tags, 10, 40);

    if (!name || !role) return fail(res, 400, "Name and role are required.");
    if (!Number.isInteger(experience) || experience < 1 || experience > 60)
      return fail(res, 400, "Enter experience between 1 and 60 years.");
    if (bio.length < 20)
      return fail(res, 400, "Write at least 20 characters in the bio.");
    if (!languages.length || !tags.length)
      return fail(res, 400, "Add at least one language and one speciality.");

    // NEW: apna rate (₹ per minute). Na bheja ho (purana app) to purana rate hi rahega.
    let callPrice;
    if (
      b.callPrice !== undefined &&
      b.callPrice !== null &&
      b.callPrice !== ""
    ) {
      callPrice = Math.round(Number(b.callPrice) * 100) / 100;
      if (
        !Number.isFinite(callPrice) ||
        callPrice < 1 ||
        callPrice > MAX_CALL_PRICE
      )
        return fail(
          res,
          400,
          `Enter a call price between ₹1 and ₹${MAX_CALL_PRICE} per minute.`,
        );
    }

    // NEW: har call time ka price. Na bheja ho (purana app) to purane price rahenge.
    const packagePrices = cleanPackagePrices(b.packagePrices);
    if (packagePrices === null)
      return fail(
        res,
        400,
        `Enter prices between ₹1 and ₹${MAX_PACKAGE_PRICE} for your call times.`,
      );
    if (packagePrices && !packagePrices.length)
      return fail(res, 400, "Add a price for at least one call time.");

    // NEW: bank details (payout) — bheje ho tabhi badalte hai, warna purane rehte hai
    const bank = cleanBank(b.bankDetails);
    if (bank?.error) return fail(res, 400, bank.error);

    const update = {
      name,
      role,
      bio,
      experience,
      languages,
      tags,
      category: CATEGORIES.includes(b.category) ? b.category : "Career",
      responseTime: RESPONSE_TIMES.includes(b.responseTime)
        ? b.responseTime
        : "10 min",
      rateMultiplier: RATES.includes(Number(b.rateMultiplier))
        ? Number(b.rateMultiplier)
        : 1,
      online: b.online !== false && b.online !== "false",
      active: true,
    };
    if (callPrice !== undefined) update.callPrice = callPrice;
    if (packagePrices) update.packagePrices = packagePrices;
    if (bank?.value) update.bankDetails = bank.value;

    const saved = await Consultant.findOneAndUpdate(
      { user: req.userId },
      {
        $set: update,
        $setOnInsert: {
          user: req.userId,
          tone: TONES.includes(b.tone)
            ? b.tone
            : TONES[Math.floor(Math.random() * TONES.length)],
        },
      },
      {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      },
    )
      .select("+bankDetails")
      .populate("user", "fullName profilePicture")
      .lean();

    res.status(200).json({
      success: true,
      message: "Consultant card saved.",
      data: {
        ...consultantView(saved),
        bankDetails: maskedBank(saved.bankDetails), // NEW: sirf masked
      },
    });
  } catch (error) {
    serverError(res, "Save Consultant Error", error);
  }
};

// DELETE /consultants/me — card hatao, aane wali bookings cancel, saved list se hatao
exports.deleteMyConsultant = async (req, res) => {
  try {
    const doc = await Consultant.findOne({ user: req.userId });
    if (!doc) return fail(res, 404, "Consultant card not found.");

    const upcoming = await ConsultantBooking.find({
      consultant: doc._id,
      status: "confirmed",
    })
      .select("user")
      .lean();
    await Promise.all([
      ConsultantBooking.updateMany(
        { consultant: doc._id, status: "confirmed" },
        { status: "cancelled" },
      ),
      ConsultantFavourite.deleteMany({ consultant: doc._id }),
      ConsultantReview.deleteMany({ consultant: doc._id }),
      ConsultantCallRequest.deleteMany({ consultant: doc._id }),
    ]);
    await doc.deleteOne();

    // NEW (31 Dec): calls kept for users (missed / rescheduled) with this consultant cannot happen now
    ConsultantPayment.find({
      consultant: doc._id,
      kind: "call",
      status: "paid",
      startedAt: null,
    })
      .select("_id")
      .lean()
      .then((list) =>
        Promise.all(
          list.map((p) =>
            returnPayment(p._id, "Consultant removed their card").catch(
              () => null,
            ),
          ),
        ),
      )
      .catch(() => {});

    upcoming.forEach((bk) =>
      notify({
        senderId: req.userId,
        receiverId: bk.user,
        type: "consultant_booking",
        message: `Your booking with ${doc.name} was cancelled.`,
      }),
    );

    res
      .status(200)
      .json({ success: true, message: "Consultant card deleted." });
  } catch (error) {
    serverError(res, "Delete Consultant Error", error);
  }
};

// ================= NEW (31 Dec): CALL LOG (user side) =================
// Every paid call of the user with what happened: paid, not answered, failed, called again,
// rescheduled, connected, extended, completed, refund asked / accepted / sent.
const REFUND_STATE = {
  pending: "refund_requested",
  processing: "refund_accepted",
  refund_failed: "refund_accepted",
  refunded: "refunded",
  rejected: "refund_rejected",
};
const talkText = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  return m ? `${m} min${s % 60 ? ` ${s % 60} sec` : ""}` : `${s} sec`;
};
const callLogItem = (p, r, exts) => {
  const booking =
    p.booking && typeof p.booking === "object" ? p.booking : null;
  const session =
    p.session && typeof p.session === "object" ? p.session : null;
  let state;
  if (r) state = REFUND_STATE[r.status] || "refund_requested";
  else if (p.status === "paid" && p.kind === "call")
    state =
      booking?.status === "confirmed" && booking.rescheduled
        ? "rescheduled"
        : "held";
  else if (p.status === "used")
    state = p.startedAt ? (session ? "completed" : "connected") : "calling";
  else if (p.status === "not_connected") state = "not_connected";
  else if (["refunding", "refunded"].includes(p.status)) state = "refunded";
  else if (p.status === "refund_failed") state = "refund_accepted";
  else state = p.status;

  const events = [
    {
      kind: p.kind === "extension" ? "extension_paid" : "paid",
      at: p.createdAt,
      note: `₹${p.amount}`,
    },
  ];
  (p.events || []).forEach((e) =>
    events.push({ kind: e.kind, at: e.at, note: e.note || "" }),
  );
  if (p.startedAt)
    events.push({ kind: "connected", at: p.startedAt, note: "" });
  exts.forEach((x) =>
    events.push({
      kind: "extended",
      at: x.usedAt || x.updatedAt,
      note: `+${x.minutes} min · ₹${x.amount}`,
    }),
  );
  if (session && p.startedAt)
    events.push({
      kind: "completed",
      at: session.createdAt,
      note: `Talked ${talkText(session.usedSeconds)}`,
    });
  if (p.failedAt)
    events.push({
      kind: "not_connected",
      at: p.failedAt,
      note: p.refundReason || "",
    });
  if (r) {
    events.push({ kind: "refund_asked", at: r.createdAt, note: "" });
    if (r.reviewedAt)
      events.push({
        kind: r.status === "rejected" ? "refund_rejected" : "refund_accepted",
        at: r.reviewedAt,
        note: r.status === "rejected" ? r.adminNote || "" : "",
      });
    if (r.refundedAt)
      events.push({
        kind: "refund_sent",
        at: r.refundedAt,
        note: `₹${refunds.toRupees(r.approvedAmount || r.amount)}`,
      });
    if (r.processedAt)
      events.push({ kind: "refund_done", at: r.processedAt, note: "" });
  } else if (p.refundedAt)
    events.push({ kind: "refund_sent", at: p.refundedAt, note: `₹${p.amount}` });
  events.sort((a, b) => new Date(a.at) - new Date(b.at));

  const consultant =
    p.consultant && typeof p.consultant === "object" ? p.consultant : null;
  return {
    paymentId: String(p._id),
    kind: p.kind,
    consultantId: consultant?._id ? String(consultant._id) : String(p.consultant || ""),
    consultantName: consultant?.name || "Consultant",
    consultantActive: !!consultant?.active,
    packageId: p.packageId || "",
    packageLabel: p.packageLabel || "",
    minutes: p.minutes,
    price: p.price,
    amount: p.amount,
    method: p.method || "",
    methodLabel: refunds.methodLabel(p.method),
    paidAt: p.createdAt,
    makeupOf: p.makeupOf ? String(p.makeupOf) : "",
    state,
    retryAfter: p.retryAfter || null,
    holdUntil: p.holdUntil || null,
    booking:
      booking && booking.status === "confirmed"
        ? {
            id: String(booking._id),
            dateKey: booking.dateKey,
            time: booking.time,
            rescheduled: !!booking.rescheduled,
          }
        : null,
    sessionId: session?._id ? String(session._id) : "",
    usedSeconds: session?.usedSeconds || 0,
    extendedMinutes: exts.reduce((t, x) => t + (x.minutes || 0), 0),
    extraPaid: exts.reduce((t, x) => t + (x.amount || 0), 0),
    refund: r
      ? {
          id: String(r._id),
          status: r.status,
          amount: refunds.toRupees(r.amount),
          approvedAmount: r.approvedAmount ? refunds.toRupees(r.approvedAmount) : 0,
        }
      : null,
    events: events.slice(-20),
  };
};
const callLogOf = async (me) => {
  const pays = await ConsultantPayment.find({
    user: me,
    status: { $nin: ["created", "failed"] },
  })
    .sort({ createdAt: -1 })
    .limit(60)
    .populate("consultant", "name active")
    .populate("session", "usedSeconds extendedSeconds createdAt")
    .populate("booking", "dateKey time status rescheduled")
    .lean();
  if (!pays.length) return [];
  const reqs = await ConsultantRefundRequest.find({
    payment: { $in: pays.map((p) => p._id) },
  }).lean();
  const reqBy = new Map(reqs.map((r) => [String(r.payment), r]));
  const callRooms = new Set(
    pays.filter((p) => p.kind === "call" && p.room).map((p) => p.room),
  );
  const extsBy = new Map();
  pays
    .filter(
      (p) => p.kind === "extension" && p.status === "used" && callRooms.has(p.room),
    )
    .forEach((x) => extsBy.set(x.room, [...(extsBy.get(x.room) || []), x]));
  return pays
    .filter(
      (p) =>
        !(p.kind === "extension" && p.status === "used" && callRooms.has(p.room)),
    )
    .map((p) =>
      callLogItem(
        p,
        reqBy.get(String(p._id)),
        p.kind === "call" && p.room ? extsBy.get(p.room) || [] : [],
      ),
    )
    .slice(0, 40);
};

// ================= MY ACTIVITY =================
// GET /consultants/me/activity — saved, meri bookings, mere sessions, mere paas aayi bookings
exports.getMyActivity = async (req, res) => {
  try {
    const me = req.userId;
    // NEW: is user ke atke hue payments ka refund (background me, response nahi rukta)
    if (isId(me)) sweepStalePayments({ user: me }).catch(() => {});
    // NEW: consultant ko aayi calls (Call history) — sirf card wale user ke liye kaam ka
    const meId = isId(me) ? new mongoose.Types.ObjectId(String(me)) : null;
    const [
      favs,
      bookings,
      incomingBookings,
      sessions,
      receivedSessions,
      receivedAgg,
    ] = await Promise.all([
      ConsultantFavourite.find({ user: me }).select("consultant").lean(),
      ConsultantBooking.find({ user: me, status: "confirmed" })
        .sort({ dateKey: 1, time: 1 })
        .lean(),
      ConsultantBooking.find({ consultantUser: me, status: "confirmed" })
        .sort({ dateKey: 1, time: 1 })
        .lean(),
      ConsultantSession.find({ user: me })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      ConsultantSession.find({ consultantUser: me, kind: "call" })
        .populate("user", "fullName profilePicture")
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      meId
        ? ConsultantSession.aggregate([
            { $match: { consultantUser: meId, kind: "call" } },
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                seconds: { $sum: "$usedSeconds" },
                ratingSum: { $sum: { $ifNull: ["$rating", 0] } },
                ratingCount: {
                  $sum: { $cond: [{ $gt: ["$rating", 0] }, 1, 0] },
                },
              },
            },
          ])
        : [],
    ]);
    const agg = receivedAgg[0] || {};
    // NEW (31 Dec): call log + "already paid" bookings (rescheduled, or a missed booked call)
    const callLog = isId(me) ? await callLogOf(me).catch(() => []) : [];
    const keptByBooking = new Map();
    const keptIds = new Set();
    callLog
      .filter((x) => ["held", "rescheduled"].includes(x.state))
      .forEach((x) => {
        keptIds.add(x.paymentId);
        if (x.booking) keptByBooking.set(x.booking.id, x.paymentId);
      });
    res.status(200).json({
      success: true,
      favourites: favs.map((f) => String(f.consultant)),
      bookings: bookings.map((b) => ({
        ...b,
        paidPaymentId:
          (b.payment && keptIds.has(String(b.payment)) ? String(b.payment) : "") ||
          keptByBooking.get(String(b._id)) ||
          "",
      })),
      callLog, // NEW (31 Dec)
      serverTime: new Date(), // NEW (31 Dec): call-again countdown uses the server clock
      retryWaitMinutes: RETRY_WAIT_MINUTES(),
      incomingBookings,
      sessions,
      // NEW: Call history (consultant side) — purane fields waise hi
      receivedSessions: receivedSessions.map((s) => ({
        ...s,
        user: userView(s.user) || (s.user ? { _id: s.user } : null),
      })),
      receivedStats: {
        count: agg.count || 0,
        seconds: agg.seconds || 0,
        ratingCount: agg.ratingCount || 0,
        avgRating: agg.ratingCount
          ? Math.round((agg.ratingSum / agg.ratingCount) * 10) / 10
          : 0,
      },
    });
  } catch (error) {
    serverError(res, "Consultant Activity Error", error);
  }
};

// ================= SAVED =================
// POST /consultants/:id/favourite — toggle
exports.toggleFavourite = async (req, res) => {
  try {
    const c = await findActiveConsultant(req.params.id);
    if (!c) return fail(res, 404, "Consultant not found.");
    const removed = await ConsultantFavourite.findOneAndDelete({
      user: req.userId,
      consultant: c._id,
    });
    if (!removed) {
      try {
        await ConsultantFavourite.create({
          user: req.userId,
          consultant: c._id,
        });
      } catch (e) {
        if (e?.code !== 11000) throw e;
      }
    }
    res.status(200).json({ success: true, saved: !removed });
  } catch (error) {
    serverError(res, "Toggle Favourite Error", error);
  }
};

// ================= BOOKING =================
// POST /consultants/:id/bookings  body: { packageId, dateKey, time, reminder }
exports.createBooking = async (req, res) => {
  try {
    const c = await findActiveConsultant(req.params.id);
    if (!c) return fail(res, 404, "Consultant not found.");
    if (same(c.user, req.userId))
      return fail(res, 400, "You cannot book your own consultant card.");

    const pkg = CALL_PACKAGES.find((p) => p.id === req.body?.packageId);
    const dateKey = String(req.body?.dateKey || "");
    const time = String(req.body?.time || "");
    const diff = dayDiff(dateKey);
    if (!pkg) return fail(res, 400, "Choose a valid package.");
    if (!offers(c, pkg))
      return fail(res, 400, "This consultant does not offer this call time.");
    if (!TIME_SLOTS.includes(time))
      return fail(res, 400, "Choose a valid time slot.");
    // timezone ke liye 1 din aage-peeche chalega, booking 7 din tak
    if (!(diff >= -1 && diff <= 7))
      return fail(res, 400, "Choose a date within the next 7 days.");

    const userName = await nameOf(req);
    const booking = await ConsultantBooking.create({
      consultant: c._id,
      consultantUser: c.user,
      consultantName: c.name,
      user: req.userId,
      userName,
      dateKey,
      time,
      packageId: pkg.id,
      packageLabel: pkg.label,
      minutes: pkg.minutes,
      price: callPriceOf(c, pkg), // UPDATED: consultant ka apna rate
      platformFee: feeOf(callPriceOf(c, pkg)),
      // NEW: payment call join karte waqt hota hai
      ...(paymentRequired() ? { paymentStatus: "pay_on_join" } : {}),
      reminder: req.body?.reminder !== false,
    });

    notify({
      senderId: req.userId,
      receiverId: c.user,
      type: "consultant_booking",
      message: `${userName || "Someone"} booked a ${pkg.minutes} min call with you on ${dateKey} at ${time}.`,
    });
    // NEW: the user also gets "your call is booked" (Notifications screen + phone pop-up)
    notify({
      senderId: c.user,
      receiverId: req.userId,
      type: "consultant_booking",
      message: reminders.bookedText(booking),
    });

    emitTo(c.user, "consultant:booking-update", {
      bookingId: String(booking._id),
      status: "confirmed",
    });
    res
      .status(201)
      .json({ success: true, message: "Booking confirmed.", data: booking });
  } catch (error) {
    if (error?.code === 11000)
      return fail(
        res,
        409,
        "This slot is already booked. Choose another time.",
      );
    serverError(res, "Create Booking Error", error);
  }
};

// PATCH /consultants/bookings/:bookingId  body: { reminder } ya { status: "cancelled" }
// customer ya consultant dono kar sakte hai
exports.updateBooking = async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!isId(bookingId)) return fail(res, 400, "Invalid booking id.");
    const bk = await ConsultantBooking.findById(bookingId);
    if (!bk) return fail(res, 404, "Booking not found.");
    const isCustomer = same(bk.user, req.userId);
    const isConsultant = same(bk.consultantUser, req.userId);
    if (!isCustomer && !isConsultant)
      return fail(res, 403, "You can only change your own bookings.");

    if (req.body?.reminder !== undefined && isCustomer)
      bk.reminder = !!req.body.reminder;
    const cancelling =
      req.body?.status === "cancelled" && bk.status === "confirmed";
    if (cancelling) bk.status = "cancelled";
    await bk.save();

    // NEW (31 Dec): an already paid booking (reschedule) — money stays with the user
    let kept = null;
    if (cancelling) {
      kept = await ConsultantPayment.findOneAndUpdate(
        {
          user: bk.user,
          kind: "call",
          status: "paid",
          startedAt: null,
          $or: [{ _id: bk.payment || null }, { booking: bk._id }],
        },
        {
          $set: {
            booking: null,
            holdUntil: new Date(Date.now() + RETRY_HOLD_HOURS() * 3600000),
          },
          ...pushEvent(
            "booking_cancelled",
            isCustomer ? "You cancelled" : "Consultant cancelled",
          ),
        },
        { new: true },
      )
        .lean()
        .catch(() => null);
    }
    if (cancelling) {
      emitTo(
        isCustomer ? bk.consultantUser : bk.user,
        "consultant:booking-update",
        {
          bookingId: String(bk._id),
          status: "cancelled",
        },
      );
      notify({
        senderId: req.userId,
        receiverId: isCustomer ? bk.consultantUser : bk.user,
        type: "consultant_booking",
        message:
          `Booking on ${bk.dateKey} at ${bk.time} was cancelled.` +
          (kept && !isCustomer
            ? ` Your ₹${kept.amount} is safe. You can call again without paying, reschedule, or ask for a refund in Employment > Consultants > My sessions.`
            : ""),
      });
    }
    res.status(200).json({
      success: true,
      message: cancelling ? "Booking cancelled." : "Booking updated.",
      data: bk,
    });
  } catch (error) {
    serverError(res, "Update Booking Error", error);
  }
};

// ================= SESSION RECORD =================
// POST /consultants/:id/sessions  body: { kind: "call"|"chat", packageId, usedSeconds, reason, notes, bookingId }
exports.recordSession = async (req, res) => {
  try {
    const c = await findActiveConsultant(req.params.id);
    if (!c) return fail(res, 404, "Consultant not found.");
    if (same(c.user, req.userId))
      return fail(res, 400, "You cannot start a session with yourself.");

    const kind = req.body?.kind === "chat" ? "chat" : "call";
    const pkg = (kind === "chat" ? CHAT_PACKAGES : CALL_PACKAGES).find(
      (p) => p.id === req.body?.packageId,
    );
    if (!pkg) return fail(res, 400, "Choose a valid package.");
    if (kind === "call" && !offers(c, pkg))
      return fail(res, 400, "This consultant does not offer this call time.");

    // NEW: call me badhaya time (5-5 min, zyada se zyada 60 min)
    const extendedSeconds =
      kind === "call"
        ? Math.min(
            Math.max(0, Math.floor(Number(req.body?.extendedSeconds) || 0)),
            3600,
          )
        : 0;
    const maxSeconds = kind === "call" ? pkg.minutes * 60 + extendedSeconds : 0;
    const usedSeconds = Math.min(
      Math.max(0, Math.floor(Number(req.body?.usedSeconds) || 0)),
      maxSeconds,
    );

    let booking = null;
    if (isId(req.body?.bookingId)) {
      booking = await ConsultantBooking.findOneAndUpdate(
        {
          _id: req.body.bookingId,
          user: req.userId,
          consultant: c._id,
          status: "confirmed",
        },
        { status: "completed" },
        { new: true },
      );
    }

    // NEW: paid call — asli diya hua amount (call + extensions) session me
    let paid = null,
      paidPrice = 0,
      paidFee = 0;
    if (kind === "call" && isId(req.body?.paymentId)) {
      paid = await ConsultantPayment.findOne({
        _id: req.body.paymentId,
        user: req.userId,
        consultant: c._id,
        kind: "call",
        status: { $in: ["paid", "used"] },
      }).lean();
      if (paid) {
        const exts = paid.room
          ? await ConsultantPayment.find({
              room: paid.room,
              user: req.userId,
              kind: "extension",
              status: "used",
            })
              .select("price platformFee")
              .lean()
          : [];
        paidPrice = exts.reduce((t, x) => t + (x.price || 0), paid.price || 0);
        paidFee = exts.reduce(
          (t, x) => t + (x.platformFee || 0),
          paid.platformFee || 0,
        );
      }
    }

    const session = await ConsultantSession.create({
      consultant: c._id,
      consultantUser: c.user,
      consultantName: c.name,
      user: req.userId,
      kind,
      booking: booking?._id || null,
      packageId: pkg.id,
      packageLabel: pkg.label,
      minutes: kind === "chat" ? pkg.days : pkg.minutes,
      usedSeconds,
      extendedSeconds,
      reason: txt(req.body?.reason, 20),
      notes: txt(req.body?.notes, 1000),
      // UPDATED: call = consultant ka apna rate, chat = pehle jaisa
      price: kind === "call" ? callPriceOf(c, pkg) : priceFor(pkg.price, 1),
      platformFee:
        kind === "call" ? feeOf(callPriceOf(c, pkg)) : feeOf(pkg.price),
      // NEW: paid call ho to asli amount
      ...(paid
        ? {
            price: paidPrice,
            platformFee: paidFee,
            paymentStatus: "paid",
            payment: paid._id,
            // NEW (31 Dec): free call for the rest of a cut-off call has fewer minutes than the package
            ...(paid.makeupOf ? { minutes: paid.minutes || pkg.minutes } : {}),
          }
        : {}),
    });
    if (paid) {
      await ConsultantPayment.updateOne(
        { _id: paid._id },
        {
          $set: {
            session: session._id,
            ...(usedSeconds > 0 && !paid.startedAt
              ? { startedAt: new Date() }
              : {}),
          },
        },
      );
      // NEW (31 Dec): an already paid booking (reschedule / missed booked call) is done now
      if (paid.booking && !booking)
        await ConsultantBooking.updateOne(
          { _id: paid.booking, user: req.userId, status: "confirmed" },
          { status: "completed" },
        ).catch(() => {});
      // NEW (31 Dec): call log in the user's Notifications
      if (usedSeconds > 0) {
        const paidMin = Math.round(
          ((Number(paid.minutes) || pkg.minutes) * 60 + extendedSeconds) / 60,
        );
        notifyUser(
          req.userId,
          `Your video call with ${c.name} ended. You talked ${talkText(usedSeconds)} of ${paidMin} min.` +
            (paidPrice > 0
              ? ` Paid ₹${paidPrice}.`
              : paid.makeupOf
                ? " No payment (remaining time of your earlier call)."
                : ""),
          c.user,
        );
      }
    }

    if (kind === "call" && usedSeconds > 0) {
      await Consultant.updateOne(
        { _id: c._id },
        { $inc: { completedCalls: 1 } },
      );
    }
    res.status(201).json({ success: true, data: session });
  } catch (error) {
    serverError(res, "Record Session Error", error);
  }
};

// ================= REVIEWS =================
// GET /consultants/:id/reviews (public)
exports.getReviews = async (req, res) => {
  try {
    if (!isId(req.params.id)) return fail(res, 400, "Invalid consultant id.");
    const reviews = await ConsultantReview.find({ consultant: req.params.id })
      .populate("reviewer", "fullName profilePicture")
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    res.status(200).json({
      success: true,
      data: reviews.map((r) => ({ ...r, reviewer: userView(r.reviewer) })),
    });
  } catch (error) {
    serverError(res, "Consultant Reviews Error", error);
  }
};

// POST /consultants/:id/reviews  body: { rating, comment, sessionId } — sirf jisne session kiya ho
exports.addReview = async (req, res) => {
  try {
    const c = await findActiveConsultant(req.params.id);
    if (!c) return fail(res, 404, "Consultant not found.");
    if (same(c.user, req.userId))
      return fail(res, 400, "You cannot review yourself.");

    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
      return fail(res, 400, "Rating must be between 1 and 5.");
    const hadSession = await ConsultantSession.exists({
      consultant: c._id,
      user: req.userId,
    });
    if (!hadSession)
      return fail(
        res,
        403,
        "Have a session with this consultant before leaving a review.",
      );

    const review = await ConsultantReview.findOneAndUpdate(
      { consultant: c._id, reviewer: req.userId },
      { $set: { rating, comment: txt(req.body?.comment, 1000) } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).lean();
    if (isId(req.body?.sessionId)) {
      await ConsultantSession.updateOne(
        { _id: req.body.sessionId, user: req.userId },
        { rating },
      );
    }
    const stats = await recalcRating(c._id);
    res.status(200).json({
      success: true,
      message: "Feedback saved.",
      data: review,
      ...stats,
    });
  } catch (error) {
    if (error?.code === 11000) return fail(res, 409, "Please try again.");
    serverError(res, "Add Consultant Review Error", error);
  }
};

// ================= CALL REQUEST (ring) =================
// POST /consultants/:id/call-request  body: { invite: "<roomId>.<secret>", packageId, bookingId }
// UPDATED: price + platformFee bhi save / socket me jata hai
// Customer ne video room banaya — consultant ko "Join" dikhana hai.
exports.createCallRequest = async (req, res) => {
  try {
    const c = await findActiveConsultant(req.params.id);
    if (!c) return fail(res, 404, "Consultant not found.");
    if (same(c.user, req.userId))
      return fail(res, 400, "You cannot call yourself.");

    const invite = String(req.body?.invite || "");
    const match = /^([a-f0-9]{24})\.([a-f0-9]{64})$/.exec(invite);
    if (!match) return fail(res, 400, "Invalid call invitation.");
    const [, roomId, secret] = match;

    // room isi user ka ho, khula ho, aur secret sahi ho
    const room = await ConsultantCall.findOne({
      _id: roomId,
      host: String(req.userId),
      endedAt: null,
      expiresAt: { $gt: new Date() },
    }).select("+inviteHash");
    const hash = crypto.createHash("sha256").update(secret).digest("hex");
    if (!room || room.inviteHash !== hash)
      return fail(res, 403, "Call room not found.");

    // NEW: pehle payment — bina paid payment ke call nahi lagti
    let payment = null;
    if (paymentRequired()) {
      payment = isId(req.body?.paymentId)
        ? await ConsultantPayment.findOne({
            _id: req.body.paymentId,
            user: req.userId,
            consultant: c._id,
            kind: "call",
            status: "paid",
          }).lean()
        : null;
      if (!payment)
        return fail(res, 402, "Please complete the payment to start the call.");
      if (Number(payment.minutes) !== Number(room.minutes))
        return fail(res, 400, "This payment does not match the call time.");
      // NEW (31 Dec): missed call — call again without paying only after the 10 min wait
      if (payment.retryAfter && +new Date(payment.retryAfter) > Date.now())
        return fail(
          res,
          409,
          `You can call again from ${indiaTime(payment.retryAfter)}. No payment is needed.`,
        );
    }

    const pkg = CALL_PACKAGES.find((p) => p.id === req.body?.packageId);
    // NEW: price + platform fee server khud nikalta hai (frontend ka bheja price nahi maana jata)
    if (!payment && pkg && !offers(c, pkg))
      return fail(res, 400, "This consultant does not offer this call time.");
    const price = payment
      ? payment.price
      : pkg
        ? callPriceOf(c, pkg)
        : Number(c.callPrice) > 0
          ? Math.round(Number(c.callPrice) * room.minutes)
          : 0;
    const platformFee = payment ? payment.platformFee : feeOf(price);
    // purani pending call cancel
    const oldPending = await ConsultantCallRequest.find({
      from: req.userId,
      consultant: c._id,
      status: "pending",
    })
      .select("_id")
      .lean();
    await ConsultantCallRequest.updateMany(
      { from: req.userId, consultant: c._id, status: "pending" },
      { status: "cancelled" },
    );
    // NEW: purani (cancel hui) call ka paisa wapas
    if (oldPending.length) {
      ConsultantPayment.find({
        callRequest: { $in: oldPending.map((x) => x._id) },
        kind: "call",
        status: "used",
      })
        .then((list) =>
          Promise.all(
            list.map((p) => refundIfCallNotStarted(p, "Call was replaced")),
          ),
        )
        .catch(() => {});
    }
    const request = await ConsultantCallRequest.create({
      consultant: c._id,
      consultantUser: c.user,
      from: req.userId,
      booking: isId(req.body?.bookingId) ? req.body.bookingId : null,
      room: roomId,
      invite,
      minutes: room.minutes,
      packageLabel: payment?.packageLabel || pkg?.label || "",
      price,
      platformFee,
      expiresAt: new Date(Date.now() + CALL_REQUEST_MINUTES * 60000),
    });

    // NEW: payment ko is call se jodo (ek payment = ek call)
    if (payment) {
      const used = await ConsultantPayment.findOneAndUpdate(
        { _id: payment._id, status: "paid" },
        {
          $set: {
            status: "used",
            room: roomId,
            callRequest: request._id,
            usedAt: new Date(),
            // NEW (31 Dec): a kept call is being used now (if this one is missed, it is kept again)
            holdUntil: null,
            retryAfter: null,
          },
          ...(payment.events?.length ? pushEvent("called_again") : {}),
        },
        { new: true },
      );
      if (!used) {
        await ConsultantCallRequest.deleteOne({ _id: request._id });
        return fail(res, 409, "This payment was already used for a call.");
      }
    }

    const me = await meOf(req);
    // WhatsApp jaisi turant ghanti: consultant ke saare khule tabs/devices par
    emitTo(c.user, "consultant:incoming-call", {
      _id: String(request._id),
      invite,
      minutes: room.minutes,
      packageLabel: request.packageLabel,
      price,
      platformFee,
      from: {
        _id: String(req.userId),
        fullName: me.name,
        profilePicture: me.picture,
      },
      expiresAt: request.expiresAt,
    });
    notify({
      senderId: req.userId,
      receiverId: c.user,
      type: "consultant_call",
      message: `${me.name || "Someone"} is calling you for a ${room.minutes} min video call. Open Consultants to join.`,
    });

    res.status(201).json({
      success: true,
      data: { _id: request._id, status: request.status },
    });
  } catch (error) {
    serverError(res, "Create Call Request Error", error);
  }
};

// GET /consultants/me/calls — mere liye aayi pending calls (consultant side)
exports.getIncomingCalls = async (req, res) => {
  try {
    const calls = await ConsultantCallRequest.find({
      consultantUser: req.userId,
      status: "pending",
      expiresAt: { $gt: new Date() },
    })
      .select("+invite")
      .populate("from", "fullName profilePicture")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();
    res.set("Cache-Control", "no-store");
    res.status(200).json({
      success: true,
      data: calls.map((c) => ({ ...c, from: userView(c.from) })),
    });
  } catch (error) {
    serverError(res, "Incoming Calls Error", error);
  }
};

// PATCH /consultants/call-requests/:reqId  body: { status: "accepted"|"declined"|"cancelled" }
exports.updateCallRequest = async (req, res) => {
  try {
    const { reqId } = req.params;
    if (!isId(reqId)) return fail(res, 400, "Invalid request id.");
    const status = req.body?.status;
    const doc = await ConsultantCallRequest.findById(reqId);
    if (!doc) return fail(res, 404, "Call request not found.");

    const isConsultant = same(doc.consultantUser, req.userId);
    const isCaller = same(doc.from, req.userId);
    const allowed =
      (isConsultant && ["accepted", "declined"].includes(status)) ||
      (isCaller && status === "cancelled");
    if (!allowed) return fail(res, 403, "You cannot change this call.");
    if (doc.status !== "pending")
      return fail(res, 409, "This call is no longer available.");

    doc.status = status;
    await doc.save();
    // dusri taraf turant pata chale (caller ko accept/decline, consultant ko cancel)
    const update = { _id: String(doc._id), status };
    emitTo(
      isConsultant ? doc.from : doc.consultantUser,
      "consultant:call-update",
      update,
    );
    // consultant ke dusre tabs/devices se bhi ghanti band
    if (isConsultant)
      emitTo(doc.consultantUser, "consultant:call-update", update);
    // decline / cancel par video room bhi band — caller ki screen par call khatam ho jati hai
    if (status !== "accepted") {
      await ConsultantCall.updateOne(
        { _id: doc.room, endedAt: null },
        { $set: { endedAt: new Date() } },
      ).catch(() => {});
    }
    // NEW: payment — accept hua to note, decline / cancel par paisa wapas
    let refunded = null;
    let kept = null; // NEW (31 Dec)
    try {
      if (status === "accepted") {
        await ConsultantPayment.updateOne(
          { callRequest: doc._id, kind: "call" },
          { $set: { acceptedAt: new Date() } },
        );
      } else {
        const paid = await ConsultantPayment.findOne({
          callRequest: doc._id,
          kind: "call",
          status: "used",
        });
        // NEW (31 Dec): new app — declined / cancelled: the payment is kept for the user
        // (call again after 10 min, reschedule, or refund). The user gets the notification.
        if (paid && paid.keepOnMiss)
          kept = await holdForRetry(
            paid._id,
            status === "declined" ? "declined" : "cancelled",
          );
        if (paid && !kept)
          refunded = await refundIfCallNotStarted(
            paid,
            status === "declined" ? "Consultant declined" : "Call cancelled",
          );
      }
    } catch (e) {
      console.error("consultant call payment error:", e.message);
    }
    if (status === "declined" && !kept) {
      notify({
        senderId: req.userId,
        receiverId: doc.from,
        type: "consultant_call",
        message:
          "The consultant could not take your call right now. Please try again later." +
          (refunded?.status === "refunded"
            ? ` Your payment of ₹${refunded.amount} has been refunded.`
            : ""),
      });
    }
    res
      .status(200)
      .json({ success: true, data: { _id: doc._id, status: doc.status } });
  } catch (error) {
    serverError(res, "Update Call Request Error", error);
  }
};

// ================= NEW: PAYMENT (Razorpay) =================
// Flow: order -> Razorpay popup (frontend) -> verify -> call / extension.
// Amount hamesha server nikalta hai. KEY_SECRET sirf .env me.
const EXTENSION_OPTIONS = [5, 10, 15, 20, 30]; // call route jaisa
const MAX_EXTENSION = 60;
const receiptOf = (kind) =>
  `jc_${kind[0]}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
const notReady = (res) =>
  fail(res, 503, "Payments are not set up yet. Please try again later.");
const orderView = (doc, order, extra = {}) => ({
  paymentDocId: String(doc._id),
  orderId: order.id,
  amount: order.amount, // paise
  currency: order.currency || "INR",
  keyId: razorpay.keyId(), // sirf public key id
  price: doc.price,
  platformFee: doc.platformFee,
  total: doc.amount,
  consultantShare: doc.consultantShare, // NEW
  minutes: doc.minutes,
  packageId: doc.packageId,
  packageLabel: doc.packageLabel,
  ...extra,
});

// Call ka price server par (amount kabhi app se nahi aata)
// { error: [status, message] } ya { c, booking, pkg, price, minutes, platformFee, amount }
const callQuote = async (req) => {
  const c = await findActiveConsultant(req.params.id);
  if (!c) return { error: [404, "Consultant not found."] };
  if (same(c.user, req.userId))
    return { error: [400, "You cannot call yourself."] };
  // Booking ka "Join" — booking wala time + price
  let booking = null;
  if (isId(req.body?.bookingId)) {
    booking = await ConsultantBooking.findOne({
      _id: req.body.bookingId,
      user: req.userId,
      consultant: c._id,
      status: "confirmed",
    }).lean();
    if (!booking) return { error: [404, "Booking not found."] };
  }
  const pkg = CALL_PACKAGES.find(
    (p) => p.id === (booking?.packageId || req.body?.packageId),
  );
  if (!pkg) return { error: [400, "Choose a valid package."] };
  if (!booking && !offers(c, pkg))
    return { error: [400, "This consultant does not offer this call time."] };
  const price = booking?.price > 0 ? booking.price : callPriceOf(c, pkg);
  const minutes = booking?.minutes || pkg.minutes;
  if (!(price > 0)) return { error: [400, "This call has no price."] };
  // UPDATED: customer sirf price deta hai, 25% usi me se (consultant ko price - 25%)
  return {
    c,
    booking,
    pkg,
    price,
    minutes,
    platformFee: feeOf(price),
    amount: price,
  };
};

// POST /consultants/:id/pay/order  body: { packageId, bookingId, refundByRequest }
exports.createCallOrder = async (req, res) => {
  try {
    if (!razorpay.isConfigured()) return notReady(res);
    const q = await callQuote(req);
    if (q.error) return fail(res, ...q.error);
    const { c, booking, pkg, price, minutes, platformFee, amount } = q;
    sweepStalePayments({ user: req.userId }).catch(() => {});

    const order = await razorpay.createOrder({
      amount: Math.round(amount * 100),
      receipt: receiptOf("call"),
      notes: {
        type: "consultant_call",
        consultant: String(c._id),
        user: String(req.userId),
        minutes: String(minutes),
      },
    });
    const doc = await ConsultantPayment.create({
      user: req.userId,
      consultant: c._id,
      consultantUser: c.user,
      kind: "call",
      booking: booking?._id || null,
      packageId: pkg.id,
      packageLabel: booking?.packageLabel || pkg.label,
      minutes,
      price,
      platformFee,
      amount,
      consultantShare: shareOf(price), // NEW
      orderId: order.id,
      refundByRequest: req.body?.refundByRequest === true, // NEW: naya app refund card dikhata hai
      keepOnMiss: req.body?.keepOnMiss === true, // NEW (31 Dec): missed call = kept for retry
    });
    res.status(201).json({
      success: true,
      data: orderView(doc, order, {
        consultantName: c.name,
        description: `${minutes} min video call with ${c.name}`,
      }),
    });
  } catch (error) {
    serverError(res, "Create Call Order Error", error);
  }
};

// Extension ka price server par
const extensionQuote = async (req) => {
  const roomId = String(req.body?.room || "");
  const minutes = Number(req.body?.minutes);
  if (!isId(roomId)) return { error: [400, "Invalid call."] };
  if (!EXTENSION_OPTIONS.includes(minutes))
    return { error: [400, "Choose a valid extension time."] };
  const room = await ConsultantCall.findOne({
    _id: roomId,
    host: String(req.userId),
    endedAt: null,
    startedAt: { $ne: null },
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!room) return { error: [409, "This call is not live."] };
  if (Date.now() >= +room.startedAt + room.minutes * 60000)
    return { error: [409, "Call time is over."] };
  if ((room.extendedMinutes || 0) + minutes > MAX_EXTENSION)
    return {
      error: [
        409,
        `You can extend up to ${MAX_EXTENSION - (room.extendedMinutes || 0)} more minutes.`,
      ],
    };
  const base = await ConsultantPayment.findOne({
    room: roomId,
    user: req.userId,
    kind: "call",
    status: "used",
  }).lean();
  if (!base)
    return { error: [409, "The payment for this call was not found."] };
  // NEW (31 Dec): free call for the remaining time of a dropped call — extension at the
  // rate of the original paid call (never free)
  let rateOf = base;
  if (base.makeupOf) {
    const orig = await ConsultantPayment.findById(base.makeupOf)
      .select("price minutes")
      .lean();
    if (!orig) return { error: [409, "The payment for this call was not found."] };
    rateOf = orig;
  }
  const perMinute = (rateOf.price || 0) / Math.max(1, rateOf.minutes || 1);
  const price = Math.max(1, Math.round(perMinute * minutes));
  // UPDATED: 25% price ke andar se
  return {
    roomId,
    minutes,
    base,
    price,
    platformFee: feeOf(price),
    amount: price,
  };
};

// POST /consultants/pay/extension-order  body: { room, minutes, refundByRequest }
// Sirf customer (room host), live call me. Rate = call ka per-minute price.
exports.createExtensionOrder = async (req, res) => {
  try {
    if (!razorpay.isConfigured()) return notReady(res);
    const q = await extensionQuote(req);
    if (q.error) return fail(res, ...q.error);
    const { roomId, minutes, base, price, platformFee, amount } = q;

    const order = await razorpay.createOrder({
      amount: Math.round(amount * 100),
      receipt: receiptOf("ext"),
      notes: {
        type: "consultant_extension",
        room: roomId,
        user: String(req.userId),
        minutes: String(minutes),
      },
    });
    const doc = await ConsultantPayment.create({
      user: req.userId,
      consultant: base.consultant,
      consultantUser: base.consultantUser,
      kind: "extension",
      packageId: base.packageId,
      packageLabel: `+${minutes} min extension`,
      minutes,
      price,
      platformFee,
      amount,
      consultantShare: shareOf(price), // NEW
      orderId: order.id,
      room: roomId,
      refundByRequest: req.body?.refundByRequest === true, // NEW: naya app refund card dikhata hai
    });
    res.status(201).json({
      success: true,
      data: orderView(doc, order, {
        description: `${minutes} min call extension`,
      }),
    });
  } catch (error) {
    serverError(res, "Create Extension Order Error", error);
  }
};

// POST /consultants/pay/verify
// body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
exports.verifyPayment = async (req, res) => {
  try {
    if (!razorpay.isConfigured()) return notReady(res);
    const orderId = String(req.body?.razorpay_order_id || "");
    const paymentId = String(req.body?.razorpay_payment_id || "");
    const signature = String(req.body?.razorpay_signature || "");
    if (!razorpay.verifySignature(orderId, paymentId, signature))
      return fail(res, 400, "Payment could not be verified.");

    const doc = await ConsultantPayment.findOne({
      orderId,
      user: req.userId,
    });
    if (!doc) return fail(res, 404, "Payment not found.");
    const done = (d) =>
      res.status(200).json({
        success: true,
        data: {
          paymentId: String(d._id),
          kind: d.kind,
          status: d.status,
          minutes: d.minutes,
          amount: d.amount,
        },
      });
    // dobara verify (double click) — same jawab
    if (doc.status !== "created") {
      if (doc.paymentId === paymentId && ["paid", "used"].includes(doc.status))
        return done(doc);
      return fail(res, 409, "This payment is no longer valid.");
    }

    // Razorpay se confirm: sahi order, sahi amount, paisa capture
    let p = await razorpay.fetchPayment(paymentId);
    const paise = Math.round(doc.amount * 100);
    if (p.order_id !== orderId || Number(p.amount) !== paise)
      return fail(res, 400, "Payment details do not match.");
    if (p.status === "authorized") p = await razorpay.capture(paymentId, paise);
    if (p.status !== "captured")
      return fail(res, 402, "Payment is not complete. Please try again.");

    const paid = await ConsultantPayment.findOneAndUpdate(
      { _id: doc._id, status: "created" },
      { $set: { status: "paid", paymentId, method: p.method || "" } },
      { new: true },
    );
    if (!paid) {
      const now = await ConsultantPayment.findById(doc._id);
      if (now?.paymentId === paymentId) return done(now);
      return fail(res, 409, "This payment is no longer valid.");
    }
    done(paid);
  } catch (error) {
    serverError(res, "Verify Payment Error", error);
  }
};

// POST /consultants/pay/:paymentId/release
// Call connect hi nahi hui (consultant nahi aaya / network) — paisa wapas
exports.releasePayment = async (req, res) => {
  try {
    const { paymentId } = req.params;
    if (!isId(paymentId)) return fail(res, 400, "Invalid payment.");
    const doc = await ConsultantPayment.findOne({
      _id: paymentId,
      user: req.userId,
    });
    if (!doc) return fail(res, 404, "Payment not found.");
    // UPDATED (25 Dec): refundByRequest = user Employment > Refunds se refund maangega
    const reply = (d) =>
      res.status(200).json({
        success: true,
        data: {
          status: d.status,
          amount: d.amount,
          refundByRequest: d.status === "not_connected",
          ...(d.status === "not_connected" && d.failedAt
            ? { refundFrom: refunds.refundFrom(d.failedAt) }
            : {}),
        },
      });
    if (
      ["refunding", "refunded", "refund_failed", "not_connected"].includes(
        doc.status,
      )
    )
      return reply(doc);
    if (doc.kind !== "call" || !["paid", "used"].includes(doc.status))
      return fail(res, 409, "This payment cannot be refunded.");
    // NEW (31 Dec): free call for the rest of a dropped call — the refund belongs to the paid call
    if (doc.makeupOf)
      return fail(
        res,
        409,
        "This was a free call for the rest of your earlier call. Ask for a refund of that paid call in Refunds.",
      );
    // room band karo — par sirf tab jab call kabhi shuru nahi hui
    if (doc.room) {
      const room = await ConsultantCall.findById(doc.room)
        .select("startedAt")
        .lean();
      if (room?.startedAt || doc.startedAt)
        return fail(
          res,
          409,
          "This call was connected, so it is not refundable.",
        );
      await ConsultantCall.updateOne(
        { _id: doc.room, startedAt: null, endedAt: null },
        { $set: { endedAt: new Date() } },
      ).catch(() => {});
      await ConsultantCallRequest.updateOne(
        { _id: doc.callRequest, status: "pending" },
        { status: "cancelled" },
      ).catch(() => {});
    }
    const out = await refundIfCallNotStarted(doc, "Call was not connected");
    if (!out) return fail(res, 409, "This payment cannot be refunded.");
    // NEW (31 Dec): user chose a refund — a rescheduled (already paid) booking is not needed now
    const bks = await ConsultantBooking.find({
      payment: doc._id,
      status: "confirmed",
    }).lean();
    if (bks.length) {
      await ConsultantBooking.updateMany(
        { _id: { $in: bks.map((b) => b._id) }, status: "confirmed" },
        { status: "cancelled" },
      );
      bks.forEach((bk) => {
        emitTo(bk.consultantUser, "consultant:booking-update", {
          bookingId: String(bk._id),
          status: "cancelled",
        });
        notify({
          senderId: req.userId,
          receiverId: bk.consultantUser,
          type: "consultant_booking",
          message: `Booking on ${bk.dateKey} at ${bk.time} was cancelled.`,
        });
      });
    }
    reply(out);
  } catch (error) {
    serverError(res, "Release Payment Error", error);
  }
};

// ================= NEW (31 Dec 2026): MISSED / FAILED CALL — KEPT PAYMENT =================
// Consultant did not answer in 2 minutes, declined, or the call failed before it connected:
// the payment is kept. The user can call again without paying (10 min after a ring),
// reschedule (already paid), or ask for a refund (release + refund request, as before).
// A paid call that connected and then got cut off: a free call for the unused minutes.
const DROP_REASONS = ["dropped", "failed", "remote"];
const keptView = async (p) => {
  const c = await Consultant.findById(p.consultant)
    .select("name active")
    .lean()
    .catch(() => null);
  const last = (p.events || [])[(p.events || []).length - 1];
  return {
    paymentId: String(p._id),
    consultantId: String(p.consultant),
    consultantName: c?.name || "Consultant",
    consultantActive: !!c?.active,
    packageId: p.packageId || "",
    packageLabel: p.packageLabel || "",
    minutes: p.minutes,
    price: p.price,
    amount: p.amount,
    methodLabel: refunds.methodLabel(p.method),
    retryAfter: p.retryAfter || null,
    holdUntil: p.holdUntil || null,
    reason: last?.kind || "",
    makeupOf: p.makeupOf ? String(p.makeupOf) : "",
    booking: p.booking ? String(p.booking) : "",
    refundRequests: requestsEnabled(),
    refundWaitHours: REFUND_WAIT_HOURS(),
    retryWaitMinutes: RETRY_WAIT_MINUTES(),
    serverTime: new Date(), // the app counts down from this (phone clock can be wrong)
  };
};

// POST /consultants/pay/:paymentId/hold  body: { reason: no_answer|declined|failed|cancelled }
exports.holdPayment = async (req, res) => {
  try {
    const { paymentId } = req.params;
    if (!isId(paymentId)) return fail(res, 400, "Invalid payment.");
    const reason = String(req.body?.reason || "failed");
    const doc = await ConsultantPayment.findOne({
      _id: paymentId,
      user: req.userId,
      kind: "call",
    }).lean();
    if (!doc) return fail(res, 404, "Payment not found.");
    // stop the ring on the consultant side
    if (doc.callRequest) {
      const cr = await ConsultantCallRequest.findOneAndUpdate(
        { _id: doc.callRequest, from: req.userId, status: "pending" },
        { status: reason === "cancelled" ? "cancelled" : "missed" },
        { new: true },
      ).catch(() => null);
      if (cr)
        emitTo(cr.consultantUser, "consultant:call-update", {
          _id: String(cr._id),
          status: cr.status,
        });
    }
    const out = await holdForRetry(doc._id, reason);
    if (!out) {
      const now = await ConsultantPayment.findById(doc._id).lean();
      if (now?.startedAt)
        return fail(res, 409, "This call was connected, so it is not a missed call.");
      return fail(
        res,
        409,
        "This call can no longer be called again. Open My sessions to see what happened.",
      );
    }
    res.status(200).json({ success: true, data: await keptView(out) });
  } catch (error) {
    serverError(res, "Hold Payment Error", error);
  }
};

// POST /consultants/pay/:paymentId/reschedule  body: { dateKey, time, reminder }
// A kept (already paid) call gets a new time. No new payment.
exports.reschedulePayment = async (req, res) => {
  try {
    const { paymentId } = req.params;
    if (!isId(paymentId)) return fail(res, 400, "Invalid payment.");
    const p = await ConsultantPayment.findOne({
      _id: paymentId,
      user: req.userId,
      kind: "call",
      status: "paid",
      startedAt: null,
    }).lean();
    if (!p)
      return fail(
        res,
        409,
        "This call cannot be rescheduled. Open My sessions to see what happened.",
      );
    const c = await findActiveConsultant(p.consultant);
    if (!c)
      return fail(
        res,
        404,
        "This consultant is no longer available. You can ask for a refund.",
      );
    const dateKey = String(req.body?.dateKey || "");
    const time = String(req.body?.time || "");
    if (!TIME_SLOTS.includes(time))
      return fail(res, 400, "Choose a valid time slot.");
    const diff = dayDiff(dateKey);
    if (!(diff >= -1 && diff <= 7))
      return fail(res, 400, "Choose a date within the next 7 days.");
    const start = reminders.startOf({ dateKey, time });
    if (!start || +start <= Date.now())
      return fail(res, 400, "That time has passed. Choose another date or time.");

    // earlier time of this call (an old reschedule, or the booking it was paid for)
    const old = await ConsultantBooking.find({
      user: req.userId,
      status: "confirmed",
      $or: [{ payment: p._id }, ...(p.booking ? [{ _id: p.booking }] : [])],
    }).lean();
    const same = old.find((b) => b.dateKey === dateKey && b.time === time);
    if (same)
      return res
        .status(200)
        .json({ success: true, message: "Already booked for this time.", data: same });

    const userName = await nameOf(req);
    let booking;
    try {
      booking = await ConsultantBooking.create({
        consultant: c._id,
        consultantUser: c.user,
        consultantName: c.name,
        user: req.userId,
        userName,
        dateKey,
        time,
        packageId: p.packageId,
        packageLabel: p.packageLabel,
        minutes: p.minutes,
        price: p.price,
        platformFee: p.platformFee,
        paymentStatus: "paid",
        payment: p._id,
        rescheduled: true,
        reminder: req.body?.reminder !== false,
      });
    } catch (e) {
      if (e?.code === 11000)
        return fail(res, 409, "This slot is already booked. Choose another time.");
      throw e;
    }
    const kept = await ConsultantPayment.findOneAndUpdate(
      { _id: p._id, status: "paid", startedAt: null },
      {
        $set: {
          booking: booking._id,
          holdUntil: new Date(
            Math.max(
              +start + RETRY_HOLD_HOURS() * 3600000,
              +new Date(p.holdUntil || 0),
            ),
          ),
        },
        ...pushEvent("rescheduled", `${dateKey} ${time}`),
      },
      { new: true },
    ).lean();
    if (!kept) {
      await ConsultantBooking.updateOne(
        { _id: booking._id },
        { status: "cancelled" },
      );
      return fail(
        res,
        409,
        "This call cannot be rescheduled now. Open My sessions to see what happened.",
      );
    }
    if (old.length)
      await ConsultantBooking.updateMany(
        { _id: { $in: old.map((b) => b._id) }, status: "confirmed" },
        { status: "cancelled" },
      );

    const when = reminders.whenText(start);
    emitTo(c.user, "consultant:booking-update", {
      bookingId: String(booking._id),
      status: "confirmed",
    });
    notify({
      senderId: req.userId,
      receiverId: c.user,
      type: "consultant_booking",
      message: `${userName || "Someone"} rescheduled their paid ${p.minutes} min call with you to ${when}.`,
    });
    notify({
      senderId: c.user,
      receiverId: req.userId,
      type: "consultant_booking",
      message: `Your ${p.minutes} min call with ${c.name} is rescheduled to ${when}. It is already paid, so you will not pay again.${
        booking.reminder ? " We will remind you 1 hour and 10 minutes before." : ""
      }`,
    });
    res.status(201).json({
      success: true,
      message: "Call rescheduled.",
      data: booking,
    });
  } catch (error) {
    serverError(res, "Reschedule Call Error", error);
  }
};

// POST /consultants/pay/:paymentId/makeup
// A paid call that connected and then got cut off: a free call for the unused minutes
// (once per call, within RETRY_HOLD_HOURS). Then the same buttons as a missed call.
exports.makeupCall = async (req, res) => {
  try {
    const { paymentId } = req.params;
    if (!isId(paymentId)) return fail(res, 400, "Invalid payment.");
    const p = await ConsultantPayment.findOne({
      _id: paymentId,
      user: req.userId,
      kind: "call",
      status: "used",
      startedAt: { $ne: null },
    })
      .populate("session", "usedSeconds extendedSeconds reason createdAt")
      .lean();
    if (!p)
      return fail(
        res,
        409,
        "Only a paid call that connected and then got cut off can be continued for free.",
      );
    const existing = await ConsultantPayment.findOne({ makeupOf: p._id }).lean();
    if (existing) {
      if (existing.status === "paid")
        return res.status(200).json({ success: true, data: await keptView(existing) });
      return fail(res, 409, "The free call for the rest of this call was already used.");
    }
    if (p.makeupOf)
      return fail(res, 409, "This free call cannot be continued again. You can ask for a refund.");
    const se = p.session && typeof p.session === "object" ? p.session : null;
    if (!se) return fail(res, 409, "Please wait a moment and try again.");
    if (!DROP_REASONS.includes(se.reason))
      return fail(res, 409, "Only a call that got cut off can be continued for free.");
    if (+new Date(se.createdAt) < Date.now() - RETRY_HOLD_HOURS() * 3600000)
      return fail(
        res,
        409,
        `A call can be continued for free within ${RETRY_HOLD_HOURS()} hours.`,
      );
    if (await ConsultantRefundRequest.exists({ payment: p._id }))
      return fail(res, 409, "You have asked for a refund for this call.");
    const paidSeconds = p.minutes * 60 + (Number(se.extendedSeconds) || 0);
    const minutes = Math.floor((paidSeconds - (Number(se.usedSeconds) || 0)) / 60);
    if (minutes < 1)
      return fail(res, 409, "Less than a minute of this call was left.");
    const c = await findActiveConsultant(p.consultant);
    if (!c)
      return fail(res, 404, "This consultant is no longer available. You can ask for a refund.");
    const now = new Date();
    let doc;
    let created = true;
    try {
      doc = await ConsultantPayment.create({
        user: req.userId,
        consultant: c._id,
        consultantUser: c.user,
        kind: "call",
        packageId: p.packageId,
        packageLabel: `Rest of your call (${minutes} min)`,
        minutes: Math.min(minutes, 120),
        price: 0,
        platformFee: 0,
        amount: 0,
        consultantShare: 0,
        orderId: `makeup_${p._id}`,
        status: "paid",
        method: p.method || "",
        keepOnMiss: true,
        makeupOf: p._id,
        retryAfter: now,
        holdUntil: new Date(+now + RETRY_HOLD_HOURS() * 3600000),
        events: [
          {
            kind: "dropped",
            at: se.createdAt,
            note: `Talked ${talkText(se.usedSeconds)} of ${Math.round(paidSeconds / 60)} min`,
          },
        ],
      });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      created = false; // double tap: the first one made it
      doc = await ConsultantPayment.findOne({ makeupOf: p._id });
      if (!doc || doc.status !== "paid")
        return fail(res, 409, "The free call for the rest of this call was already used.");
    }
    if (created) {
      await ConsultantPayment.updateOne(
        { _id: p._id },
        pushEvent("makeup", `${minutes} min free`),
      ).catch(() => {});
      notifyUser(
        req.userId,
        `Your call with ${c.name} got cut off. You can call again for the remaining ${minutes} min without paying, or reschedule it, within ${RETRY_HOLD_HOURS()} hours in Employment > Consultants > My sessions.`,
        c.user,
      );
    }
    res.status(201).json({
      success: true,
      data: await keptView(doc.toObject ? doc.toObject() : doc),
    });
  } catch (error) {
    serverError(res, "Continue Call Error", error);
  }
};

// ================= NEW (25 Dec 2026): REFUND REQUESTS (no wallet) =================
// Call nahi hui -> payment "not_connected" (utils/consultantPayments.js markNotConnected).
// User refund maangta hai -> admin accept (Razorpay refund, original payment mode) / reject.

// OPTIONAL: refund screen for admins inside the app — see consultantRefundAdminController.js
let appRefundAdmin = null;
try {
  appRefundAdmin = require("./consultantRefundAdminController");
} catch (e) {
  if (
    e.code !== "MODULE_NOT_FOUND" ||
    !String(e.message).includes("consultantRefundAdminController")
  )
    throw e;
}

// GET /consultants/refunds — my refund requests (status card), calls I can ask for
exports.getRefunds = async (req, res) => {
  try {
    const me = req.userId;
    if (isId(me)) sweepStalePayments({ user: me }).catch(() => {});
    // freshest Razorpay state for my refunds on their way (max ~4 s, then answer anyway)
    if (isId(me)) {
      let timer;
      await Promise.race([
        refunds.refreshUserRefunds(me).catch(() => {}),
        new Promise((r) => {
          timer = setTimeout(r, 4000);
        }),
      ]);
      clearTimeout(timer);
    }
    // OPTIONAL in-app refund admin (own module). Deleting it, or turning it off with
    // CONSULTANT_REFUND_ADMIN_APP=false, only hides the admin line.
    const admin = appRefundAdmin
      ? appRefundAdmin.isRefundAdmin(req.user)
      : false;
    const [requests, refundable, reviewable, adminPending] = await Promise.all([
      ConsultantRefundRequest.find({ user: me })
        .sort({ createdAt: -1 })
        .limit(30)
        .lean(),
      refunds.refundablePayments(me),
      refunds.reviewablePayments(me),
      admin
        ? ConsultantRefundRequest.countDocuments({
            status: { $in: ["pending", "refund_failed"] },
          })
        : 0,
    ]);
    res.set("Cache-Control", "no-store");
    res.status(200).json({
      success: true,
      data: {
        enabled: requestsEnabled(),
        refundWaitHours: REFUND_WAIT_HOURS(),
        refundWindowDays: REFUND_WINDOW_DAYS(),
        reviewWindowDays: REVIEW_WINDOW_DAYS(),
        isRefundAdmin: admin,
        adminPending: admin ? adminPending : 0,
        requests: requests.map(refunds.requestView),
        // calls that did not connect: full refund can be asked
        refundable: refundable.map((p) => ({
          paymentId: String(p._id),
          amount: p.amount,
          kind: p.kind,
          minutes: p.minutes,
          packageLabel: p.packageLabel || "",
          consultantName: p.consultant?.name || "Consultant",
          whatHappened: p.refundReason || "",
          method: p.method || "",
          methodLabel: refunds.methodLabel(p.method),
          failedAt: p.failedAt,
          refundFrom: refunds.refundFrom(p.failedAt),
          lastDate: refunds.lastDateFor(p.failedAt),
        })),
        // calls that connected: can be sent for admin review
        reviewable: reviewable.map((p) => ({
          paymentId: String(p._id),
          sessionId: p.session?._id ? String(p.session._id) : "",
          amount: p.amount,
          minutes: p.minutes,
          packageLabel: p.packageLabel || "",
          consultantName: p.consultant?.name || "Consultant",
          method: p.method || "",
          methodLabel: refunds.methodLabel(p.method),
          startedAt: p.startedAt,
          ...refunds.callTime(p),
          lastDate: new Date(
            +new Date(p.startedAt) + REVIEW_WINDOW_DAYS() * 86400000,
          ),
        })),
        reasons: Object.entries(refunds.REASON_LABELS).map(([id, label]) => ({
          id,
          label,
        })),
        reviewReasons: Object.entries(refunds.REVIEW_LABELS).map(
          ([id, label]) => ({ id, label }),
        ),
      },
    });
  } catch (error) {
    serverError(res, "Refunds Error", error);
  }
};

// POST /consultants/refunds  body: { paymentId, reason, details }
// Server decides: call never connected = refund (full), connected = review (admin decides amount)
exports.createRefundRequest = async (req, res) => {
  try {
    if (!isId(req.body?.paymentId)) return fail(res, 400, "Choose the call.");
    const r = await refunds.createRequest({
      user: req.userId,
      paymentDocId: req.body.paymentId,
      reason: String(req.body?.reason || ""),
      details: req.body?.details,
    });
    // NEW (31 Dec): refund asked for a call that got cut off — its unused free call ends
    // (the admin decides the money instead). Plus a call-log notification for the user.
    ConsultantPayment.findOneAndUpdate(
      { makeupOf: r.payment, status: "paid", startedAt: null },
      { $set: { status: "failed", holdUntil: null }, ...pushEvent("expired", "Refund asked") },
    ).catch(() => {});
    notifyUser(
      req.userId,
      `Refund request sent for ₹${refunds.toRupees(r.amount)} (call with ${r.consultantName || "the consultant"}). You will get a notification when the admin decides.`,
    );
    res.status(201).json({
      success: true,
      message:
        "Refund request sent. You will get a notification when the admin decides.",
      data: refunds.requestView(r),
    });
  } catch (error) {
    if (error instanceof refunds.RefundError)
      return fail(res, error.status, error.message);
    serverError(res, "Refund Request Error", error);
  }
};
