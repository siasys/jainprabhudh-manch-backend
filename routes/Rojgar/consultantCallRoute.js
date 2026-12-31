const express = require("express");
const mongoose = require("mongoose");
const Call = require("../../model/Rojgar Modal/ConsultantCallModel");
const { authMiddleware } = require("../../middlewares/authMiddlewares");
// NEW: extension ka payment (Razorpay)
const {
  ConsultantPayment,
} = require("../../model/Rojgar Modal/ConsultantModel");
const {
  paymentRequired,
  returnPayment, // UPDATED (25 Dec): refund request ya auto refund
  notifyUser, // NEW (31 Dec): call log notification
} = require("../../utils/consultantPayments");
const router = express.Router();
router.use((req, res, next) =>
  process.env.CONSULTANT_CALL_TEST_ENABLED === "true"
    ? next()
    : res.status(503).json({ message: "Consultant test calls are disabled" }),
);
router.use(authMiddleware);
router.use((req, res, next) => {
  const id = req.userId || req.user?._id || req.user?.id;
  if (!id || !mongoose.isValidObjectId(String(id)))
    return res.status(401).json({ message: "Login required" });
  req.callUser = String(id);
  res.set("Cache-Control", "no-store");
  next();
});
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res)).catch(next);
const active = () => ({ expiresAt: { $gt: new Date() }, endedAt: null });
const member = (req) => ({
  _id: req.params.id,
  $or: [{ host: req.callUser }, { guest: req.callUser }],
});
const valid = (req, res, next) =>
  mongoose.isValidObjectId(req.params.id)
    ? next()
    : res.status(404).json({ message: "Room not found" });
router.post(
  "/",
  wrap(async (req, res) => {
    const minutes = Number(req.body.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120)
      return res.status(400).json({ message: "Invalid duration" });
    // Test-only room: no payment authorization. Random invite secret is stored as a hash.
    const secret = require("crypto").randomBytes(32).toString("hex");
    const room = await Call.create({
      host: req.callUser,
      minutes,
      inviteHash: require("crypto")
        .createHash("sha256")
        .update(secret)
        .digest("hex"),
      expiresAt: new Date(Date.now() + 10 * 60000),
    });
    res.status(201).json({ id: String(room._id), secret });
  }),
);
router.post(
  "/:id/join",
  valid,
  wrap(async (req, res) => {
    const secret = req.body.secret;
    if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret))
      return res.status(403).json({ message: "Invalid invitation" });
    const hash = require("crypto")
      .createHash("sha256")
      .update(secret)
      .digest("hex");
    const room = await Call.findOneAndUpdate(
      {
        _id: req.params.id,
        inviteHash: hash,
        host: { $ne: req.callUser },
        $or: [{ guest: null }, { guest: req.callUser }],
        ...active(),
      },
      { $set: { guest: req.callUser } },
      { new: true, strictQuery: false },
    );
    if (!room)
      return res.status(403).json({ message: "Invitation unavailable" });
    res.json({ id: String(room._id), minutes: room.minutes });
  }),
);
router.get(
  "/:id",
  valid,
  wrap(async (req, res) => {
    const room = await Call.findOne(member(req)).select("-inviteHash");
    if (!room) return res.status(404).json({ message: "Room not found" });
    if (
      room.startedAt &&
      Date.now() >= +room.startedAt + room.minutes * 60000 &&
      !room.endedAt
    ) {
      await Call.updateOne(
        { _id: room._id, endedAt: null },
        { $set: { endedAt: new Date() } },
      );
      room.endedAt = new Date();
    }
    res.json({
      minutes: room.minutes,
      extendedMinutes: room.extendedMinutes || 0,
      host: room.host,
      guest: room.guest,
      offer: room.offer,
      answer: room.answer,
      hostIce: room.hostIce,
      guestIce: room.guestIce,
      startedAt: room.startedAt,
      // NEW: rejoin — naya connection round + kisne call chhodi
      round: room.round || 0,
      hostLeft: !!room.hostLeft,
      guestLeft: !!room.guestLeft,
      endedAt:
        room.endedAt || (+room.expiresAt <= Date.now() ? new Date() : null),
    });
  }),
);
router.post(
  "/:id/signal",
  valid,
  wrap(async (req, res) => {
    const room = await Call.findOne({ ...member(req), ...active() });
    if (
      !room ||
      (room.startedAt && Date.now() >= +room.startedAt + room.minutes * 60000)
    )
      return res.status(409).json({ message: "Room closed" });
    const host = room.host === req.callUser;
    const { kind, value } = req.body;
    if (!value || JSON.stringify(value).length > 24000)
      return res.status(400).json({ message: "Invalid signal" });
    let update,
      filter = { ...member(req), ...active() };
    // NEW: purane round ka signal naye connection me na mile (rejoin ke baad)
    const round = Number(req.body.round);
    if (Number.isInteger(round))
      filter.round = round === 0 ? { $in: [0, null] } : round;
    if (
      kind === "offer" &&
      host &&
      value.type === "offer" &&
      typeof value.sdp === "string"
    ) {
      filter.offer = { $exists: false };
      update = { $set: { offer: { type: value.type, sdp: value.sdp } } };
    } else if (
      kind === "answer" &&
      !host &&
      room.offer &&
      value.type === "answer" &&
      typeof value.sdp === "string"
    ) {
      filter.answer = { $exists: false };
      update = { $set: { answer: { type: value.type, sdp: value.sdp } } };
    } else if (kind === "ice" && typeof value.candidate === "string") {
      const field = host ? "hostIce" : "guestIce";
      filter[`${field}.255`] = { $exists: false };
      update = { $push: { [field]: value } };
    } else return res.status(400).json({ message: "Invalid signal" });
    const result = await Call.findOneAndUpdate(filter, update, { new: true });
    if (!result) return res.status(409).json({ message: "Signal rejected" });
    res.json({ ok: true });
  }),
);
router.post(
  "/:id/connected",
  valid,
  wrap(async (req, res) => {
    // Start common timer only after the peer connection reports connected.
    const room = await Call.findOne({
      ...member(req),
      ...active(),
      answer: { $exists: true },
    });
    if (!room) return res.status(409).json({ message: "Room not ready" });
    await Call.updateOne(
      { _id: room._id, startedAt: null, endedAt: null },
      {
        $set: {
          startedAt: new Date(),
          expiresAt: new Date(Date.now() + (room.minutes + 10) * 60000),
        },
      },
    );
    // NEW: call connect ho gayi — ab is call ka payment refund nahi hoga
    await ConsultantPayment.updateMany(
      { room: String(room._id), kind: "call", startedAt: null },
      { $set: { startedAt: new Date() } },
    ).catch(() => {});
    res.json({ ok: true });
  }),
);
// NEW: call extension — sirf customer (host) live call me badha sakta hai, total 60 min tak.
// Dono taraf ka timer GET /:id ke "minutes" se apne aap badh jata hai.
// UPDATED: customer minutes chunta hai (5/10/15/20/30) aur pehle Razorpay payment (paymentId) hota hai.
const EXTEND_STEP = 5,
  EXTEND_OPTIONS = [5, 10, 15, 20, 30],
  MAX_EXTEND = 60;
router.post(
  "/:id/extend",
  valid,
  wrap(async (req, res) => {
    const add = Number(req.body?.minutes) || EXTEND_STEP;
    if (!EXTEND_OPTIONS.includes(add))
      return res.status(400).json({ message: "Invalid extension" });
    // NEW: paid extension — payment isi room, isi user, utne hi minute ka ho
    let payment = null;
    if (paymentRequired()) {
      const paymentId = String(req.body?.paymentId || "");
      if (mongoose.isValidObjectId(paymentId))
        payment = await ConsultantPayment.findOneAndUpdate(
          {
            _id: paymentId,
            user: req.callUser,
            kind: "extension",
            room: String(req.params.id),
            minutes: add,
            status: "paid",
          },
          { $set: { status: "used", usedAt: new Date() } },
          { new: true },
        );
      if (!payment)
        return res
          .status(402)
          .json({ message: "Please complete the extension payment first" });
    }
    // time nahi badha to extension ka paisa wapas
    // UPDATED (25 Dec): naya app = user Employment > Refunds se refund maangta hai
    const refuse = async (status, message) => {
      let back = null;
      if (payment)
        back = await returnPayment(
          payment._id,
          "Extension was not applied",
        ).catch(() => null);
      const byRequest = back?.status === "not_connected";
      return res.status(status).json({
        message: payment
          ? `${message}. ${byRequest ? "You can ask for a refund in Employment > Refunds." : "Your payment will be refunded."}`
          : message,
        ...(payment ? { refundByRequest: byRequest } : {}),
      });
    };
    const room = await Call.findOne({
      _id: req.params.id,
      host: req.callUser,
      ...active(),
      startedAt: { $ne: null },
    });
    if (!room) return refuse(409, "Call is not live");
    if (Date.now() >= +room.startedAt + room.minutes * 60000)
      return refuse(409, "Call time is over");
    if ((room.extendedMinutes || 0) + add > MAX_EXTEND)
      return refuse(409, `You can extend up to ${MAX_EXTEND} minutes`);
    const minutes = room.minutes + add;
    const updated = await Call.findOneAndUpdate(
      { _id: room._id, minutes: room.minutes, endedAt: null },
      {
        $set: {
          minutes,
          extendedMinutes: (room.extendedMinutes || 0) + add,
          expiresAt: new Date(+room.startedAt + (minutes + 10) * 60000),
        },
      },
      { new: true },
    );
    if (!updated) return refuse(409, "Please try again");
    // NEW (31 Dec): call log in the user's Notifications (paid extension)
    if (payment)
      notifyUser(
        req.callUser,
        `Your video call was extended by ${add} min. Paid ₹${payment.amount}.`,
        payment.consultantUser,
      );
    res.json({
      ok: true,
      minutes: updated.minutes,
      extendedMinutes: updated.extendedMinutes,
    });
  }),
);
// NEW: Rejoin (Google Meet jaisa). Call time ke andar hi.
// Leave = galti se call kaati — room band nahi hota, dusra wait karta hai.
// Rejoin = dobara judna (internet wapas aane par bhi). Dono par naya connection round banta hai.
const sideOf = (room, req) =>
  String(room.host) === req.callUser ? "host" : "guest";
const freshRound = (side, left) => ({
  $set: { [`${side}Left`]: left, hostIce: [], guestIce: [] },
  $unset: { offer: 1, answer: 1 },
  $inc: { round: 1 },
});
const liveRoom = (req) =>
  Call.findOne({ ...member(req), ...active(), startedAt: { $ne: null } });
router.post(
  "/:id/leave",
  valid,
  wrap(async (req, res) => {
    const room = await liveRoom(req);
    if (!room) return res.status(409).json({ message: "Call is not live" });
    const updated = await Call.findOneAndUpdate(
      { _id: room._id, endedAt: null },
      freshRound(sideOf(room, req), true),
      { new: true },
    );
    if (!updated)
      return res.status(409).json({ message: "This call has ended" });
    res.json({ ok: true, round: updated.round });
  }),
);
router.post(
  "/:id/rejoin",
  valid,
  wrap(async (req, res) => {
    const room = await liveRoom(req);
    if (!room) return res.status(409).json({ message: "This call has ended" });
    // call ka time poora — rejoin nahi, call band (timeline me chali jati hai)
    if (Date.now() >= +room.startedAt + room.minutes * 60000) {
      await Call.updateOne(
        { _id: room._id, endedAt: null },
        { $set: { endedAt: new Date() } },
      );
      return res.status(409).json({ message: "Call time is over" });
    }
    const updated = await Call.findOneAndUpdate(
      { _id: room._id, endedAt: null },
      freshRound(sideOf(room, req), false),
      { new: true },
    );
    if (!updated)
      return res.status(409).json({ message: "This call has ended" });
    res.json({ ok: true, round: updated.round });
  }),
);
router.post(
  "/:id/end",
  valid,
  wrap(async (req, res) => {
    await Call.updateOne(
      { ...member(req), endedAt: null },
      { $set: { endedAt: new Date() } },
    );
    res.json({ ok: true });
  }),
);
module.exports = router;
