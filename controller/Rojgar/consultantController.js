// controller/Rojgar/consultantController.js
// NEW: Consultant module ki APIs (card, list, booking, session, review, saved, call request).
// Payment gateway abhi nahi hai — price sirf dikhane ke liye save hota hai, paymentStatus = "free_test".
const crypto = require("crypto");
const mongoose = require("mongoose");
const {
  Consultant,
  ConsultantBooking,
  ConsultantSession,
  ConsultantReview,
  ConsultantFavourite,
  ConsultantCallRequest,
} = require("../../model/Rojgar Modal/ConsultantModel");
const ConsultantCall = require("../../model/Rojgar Modal/ConsultantCallModel");
const Notification = require("../../model/SocialMediaModels/notificationModel");
const User = require("../../model/UserRegistrationModels/userModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");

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

const consultantView = (c) => ({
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
      .populate("user", "fullName profilePicture")
      .lean();
    res
      .status(200)
      .json({ success: true, data: doc ? consultantView(doc) : null });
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
      .populate("user", "fullName profilePicture")
      .lean();

    res.status(200).json({
      success: true,
      message: "Consultant card saved.",
      data: consultantView(saved),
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

// ================= MY ACTIVITY =================
// GET /consultants/me/activity — saved, meri bookings, mere sessions, mere paas aayi bookings
exports.getMyActivity = async (req, res) => {
  try {
    const me = req.userId;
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
    res.status(200).json({
      success: true,
      favourites: favs.map((f) => String(f.consultant)),
      bookings,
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
      reminder: req.body?.reminder !== false,
    });

    notify({
      senderId: req.userId,
      receiverId: c.user,
      type: "consultant_booking",
      message: `${userName || "Someone"} booked a ${pkg.minutes} min call with you on ${dateKey} at ${time}.`,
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
        message: `Booking on ${bk.dateKey} at ${bk.time} was cancelled.`,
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
    });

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

    const pkg = CALL_PACKAGES.find((p) => p.id === req.body?.packageId);
    // NEW: price + platform fee server khud nikalta hai (frontend ka bheja price nahi maana jata)
    if (pkg && !offers(c, pkg))
      return fail(res, 400, "This consultant does not offer this call time.");
    const price = pkg
      ? callPriceOf(c, pkg)
      : Number(c.callPrice) > 0
        ? Math.round(Number(c.callPrice) * room.minutes)
        : 0;
    const platformFee = feeOf(price);
    // purani pending call cancel
    await ConsultantCallRequest.updateMany(
      { from: req.userId, consultant: c._id, status: "pending" },
      { status: "cancelled" },
    );
    const request = await ConsultantCallRequest.create({
      consultant: c._id,
      consultantUser: c.user,
      from: req.userId,
      booking: isId(req.body?.bookingId) ? req.body.bookingId : null,
      room: roomId,
      invite,
      minutes: room.minutes,
      packageLabel: pkg?.label || "",
      price,
      platformFee,
      expiresAt: new Date(Date.now() + CALL_REQUEST_MINUTES * 60000),
    });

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
    if (status === "declined") {
      notify({
        senderId: req.userId,
        receiverId: doc.from,
        type: "consultant_call",
        message:
          "The consultant could not take your call right now. Please try again later.",
      });
    }
    res
      .status(200)
      .json({ success: true, data: { _id: doc._id, status: doc.status } });
  } catch (error) {
    serverError(res, "Update Call Request Error", error);
  }
};
