// utils/consultantPayments.js
// NEW: Consultant video call ka Razorpay payment (order, verify, refund) — koi npm package nahi chahiye.
// Keys sirf .env me:  RAZORPAY_KEY_ID=...   RAZORPAY_KEY_SECRET=...
// KEY_SECRET kabhi frontend / GitHub par nahi jana chahiye. Frontend ko sirf KEY_ID milta hai.
// Payment band karna ho (testing) to .env me:  CONSULTANT_PAYMENT_REQUIRED=false
const https = require("https");
const crypto = require("crypto");
const { ConsultantPayment } = require("../model/Rojgar Modal/ConsultantModel");
const ConsultantCall = require("../model/Rojgar Modal/ConsultantCallModel");

const keyId = () => String(process.env.RAZORPAY_KEY_ID || "").trim();
const keySecret = () => String(process.env.RAZORPAY_KEY_SECRET || "").trim();
const isConfigured = () => !!(keyId() && keySecret());
// Default: call ke liye payment zaroori. Sirf "false" likhne par band.
const paymentRequired = () =>
  String(process.env.CONSULTANT_PAYMENT_REQUIRED || "").trim() !== "false";

// NEW (25 Dec, refund by request): call fail ho to auto refund nahi — user refund maangta hai,
// admin accept / reject karta hai, accept = same UPI / card par Razorpay refund. No wallet.
// Sirf naye app ke payments (refundByRequest). Band karna (rollback): .env se hata do — tab
// pehle jaisa seedha auto refund, aur bina request wale "not_connected" payments bhi auto refund.
const requestsEnabled = () =>
  String(process.env.CONSULTANT_REFUND_REQUESTS || "").trim() === "true";
const envNum = (v, def) => {
  const n = Number(v);
  return v === undefined || v === "" || !Number.isFinite(n) || n < 0 ? def : n;
};
// senior's rule (25 Dec): refund can be asked this many hours after the call failed. 0 = at once
const REFUND_WAIT_HOURS = () =>
  envNum(process.env.CONSULTANT_REFUND_WAIT_HOURS, 24);
// last day to ask for a failed call's refund
const REFUND_WINDOW_DAYS = () =>
  Math.max(1, Number(process.env.CONSULTANT_REFUND_WINDOW_DAYS) || 30);
// a connected call that dropped can be sent for admin review within this many days
const REVIEW_WINDOW_DAYS = () =>
  Math.max(1, Number(process.env.CONSULTANT_REVIEW_WINDOW_DAYS) || 7);
// NEW (31 Dec): missed / failed call (never connected) — the payment is kept for the user.
// They can call again without paying after RETRY_WAIT_MINUTES, or reschedule, or ask for a refund.
// Not used within CONSULTANT_RETRY_HOLD_HOURS -> the normal flow above (refund request / auto refund).
const RETRY_WAIT_MINUTES = () =>
  envNum(process.env.CONSULTANT_RETRY_WAIT_MINUTES, 10);
const RETRY_HOLD_HOURS = () =>
  Math.max(1, Number(process.env.CONSULTANT_RETRY_HOLD_HOURS) || 24);
// "26 Dec, 4:30 pm" in India time (server messages)
const indiaTime = (d) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
// sender = consultant (push ka title unka naam; khud ko bhejne par push nahi jata)
const notifyUser = async (receiverId, message, senderId) => {
  try {
    const Notification = require("../model/SocialMediaModels/notificationModel");
    await Notification.create({
      senderId: senderId || receiverId,
      receiverId,
      type: "consultant_call",
      message,
    });
  } catch (e) {
    console.error("refund notification error:", e.message);
  }
};

// ---------- Razorpay REST API (https, basic auth) ----------
const api = (method, path, body) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: "api.razorpay.com",
        path: `/v1${path}`,
        method,
        auth: `${keyId()}:${keySecret()}`,
        headers: {
          "Content-Type": "application/json",
          ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}),
        },
        timeout: 20000,
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          let json = {};
          try {
            json = JSON.parse(raw || "{}");
          } catch {
            json = {};
          }
          if (res.statusCode >= 200 && res.statusCode < 300)
            return resolve(json);
          const err = new Error(
            json?.error?.description ||
              `Payment gateway error (${res.statusCode})`,
          );
          err.status = res.statusCode;
          reject(err);
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("Payment gateway timed out")),
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });

const razorpay = {
  isConfigured,
  keyId,
  createOrder: ({ amount, receipt, notes }) =>
    api("POST", "/orders", { amount, currency: "INR", receipt, notes }),
  fetchPayment: (paymentId) =>
    api("GET", `/payments/${encodeURIComponent(paymentId)}`),
  orderPayments: (orderId) =>
    api("GET", `/orders/${encodeURIComponent(orderId)}/payments`),
  capture: (paymentId, amount) =>
    api("POST", `/payments/${encodeURIComponent(paymentId)}/capture`, {
      amount,
      currency: "INR",
    }),
  // NEW (refund by request): ek payment ke refunds, aur ek refund ki halat (pending / processed / failed)
  paymentRefunds: (paymentId) =>
    api("GET", `/payments/${encodeURIComponent(paymentId)}/refunds`),
  fetchRefund: (refundId) =>
    api("GET", `/refunds/${encodeURIComponent(refundId)}`),
  refund: (paymentId, amount, notes) =>
    api("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount,
      speed: "normal",
      notes,
    }),
  // order_id|payment_id ka HMAC-SHA256 (KEY_SECRET se) === razorpay_signature
  verifySignature: (orderId, paymentId, signature) => {
    if (!orderId || !paymentId || !signature || !keySecret()) return false;
    const expected = crypto
      .createHmac("sha256", keySecret())
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  },
};

// ---------- Refund (ek payment ka ek hi baar) ----------
// Pehle status "refunding" par lock, fir Razorpay refund. Dobara call ho to kuch nahi hota.
const refundPayment = async (paymentDocId, reason = "Call did not happen") => {
  const doc = await ConsultantPayment.findOneAndUpdate(
    {
      _id: paymentDocId,
      // UPDATED: "not_connected" bhi (feature band hone par bina request wale)
      status: { $in: ["paid", "used", "not_connected"] },
      startedAt: null,
      refundedAt: null,
    },
    {
      $set: { status: "refunding", refundReason: String(reason).slice(0, 120) },
    },
    { new: true },
  );
  if (!doc) return null;
  try {
    const r = await razorpay.refund(
      doc.paymentId,
      Math.round(doc.amount * 100),
      {
        reason: doc.refundReason,
        kind: doc.kind,
      },
    );
    doc.status = "refunded";
    doc.refundId = r?.id || "";
    doc.refundedAt = new Date();
  } catch (e) {
    console.error("consultant refund error:", e.message);
    doc.status = "refund_failed"; // admin Razorpay dashboard se refund karega
    doc.refundError = String(e.message || "").slice(0, 200);
  }
  await doc.save();
  return doc;
};

// ---------- NEW (refund by request): call / extension nahi hua ----------
// Paisa platform ke paas rehta hai ("not_connected"), consultant ko nahi milta.
// User Employment > Refunds me refund maangta hai (REFUND_WAIT_HOURS ke baad, REFUND_WINDOW_DAYS tak).
// Ek hi baar: sirf paid / used se badalta hai, notification sirf pehli baar.
const markNotConnected = async (
  paymentDocId,
  reason = "Call did not happen",
) => {
  const doc = await ConsultantPayment.findOneAndUpdate(
    {
      _id: paymentDocId,
      status: { $in: ["paid", "used"] },
      startedAt: null,
      refundedAt: null,
    },
    {
      $set: {
        status: "not_connected",
        failedAt: new Date(),
        refundReason: String(reason).slice(0, 120),
      },
    },
    { new: true },
  );
  if (!doc)
    return ConsultantPayment.findOne({
      _id: paymentDocId,
      status: "not_connected",
    });
  const from = new Date(+doc.failedAt + REFUND_WAIT_HOURS() * 3600000);
  let name = "the consultant";
  try {
    const { Consultant } = require("../model/Rojgar Modal/ConsultantModel");
    const c = await Consultant.findById(doc.consultant).select("name").lean();
    if (c?.name) name = c.name;
  } catch {
    /* name is only for the message */
  }
  const what =
    doc.kind === "extension"
      ? "The extra time for your call"
      : `Your call with ${name}`;
  const when =
    REFUND_WAIT_HOURS() > 0
      ? `from ${indiaTime(from)} (within ${REFUND_WINDOW_DAYS()} days)`
      : `within ${REFUND_WINDOW_DAYS()} days`;
  notifyUser(
    doc.user,
    `${what} did not happen. You can ask for a refund of ₹${doc.amount} ${when} in Employment > Refunds. It goes back to the same UPI / card you paid with.`,
    doc.consultantUser,
  );
  return doc;
};

// Naya app (refundByRequest) + feature ON = refund request; warna pehle jaisa seedha auto refund
const byRequest = (doc) => !!doc?.refundByRequest && requestsEnabled();
const returnPayment = async (paymentDocId, reason) => {
  const doc = await ConsultantPayment.findById(paymentDocId)
    .select("refundByRequest makeupOf")
    .lean();
  if (!doc) return null;
  // NEW (31 Dec): free call for the rest of a dropped call — nothing was paid for it,
  // so nothing to refund: it just ends (the paid call itself can still be sent for review)
  if (doc.makeupOf)
    return ConsultantPayment.findOneAndUpdate(
      { _id: doc._id, status: { $in: ["paid", "used"] }, startedAt: null },
      { $set: { status: "failed", holdUntil: null }, ...pushEvent("expired", reason) },
      { new: true },
    );
  return byRequest(doc)
    ? markNotConnected(paymentDocId, reason)
    : refundPayment(paymentDocId, reason);
};

// Call payment ka refund tabhi jab call kabhi connect hi nahi hui
const refundIfCallNotStarted = async (payment, reason) => {
  if (!payment || payment.kind !== "call" || payment.startedAt) return null;
  if (payment.room) {
    const room = await ConsultantCall.findById(payment.room)
      .select("startedAt")
      .lean()
      .catch(() => null);
    if (room?.startedAt) {
      await ConsultantPayment.updateOne(
        { _id: payment._id, startedAt: null },
        { $set: { startedAt: room.startedAt } },
      );
      return null;
    }
  }
  return returnPayment(payment._id, reason); // UPDATED: request ya auto refund
};

// ---------- NEW (31 Dec): missed / failed call — payment is kept for the user ----------
// Only for payments of the new app (keepOnMiss). The user gets: call again without paying
// (from retryAfter = 10 min after a ring), reschedule (already paid), or ask for a refund.
// Never for a call that connected. Not used by holdUntil -> normal refund flow (sweeper).
const HOLD_REASONS = ["no_answer", "declined", "failed", "cancelled"];
const MAX_EVENTS = 30;
const pushEvent = (kind, note = "", at = new Date()) => ({
  $push: {
    events: {
      $each: [{ kind, at, note: String(note || "").slice(0, 160) }],
      $slice: -MAX_EVENTS,
    },
  },
});
const consultantNameOf = async (doc) => {
  try {
    const { Consultant } = require("../model/Rojgar Modal/ConsultantModel");
    const c = await Consultant.findById(doc.consultant).select("name").lean();
    return c?.name || "the consultant";
  } catch {
    return "the consultant";
  }
};
// user's notification (call log) after a kept call
const heldText = (doc, reason, name) => {
  const what =
    reason === "no_answer"
      ? `${name} did not answer your video call.`
      : reason === "declined"
        ? `${name} could not take your video call right now.`
        : reason === "cancelled"
          ? `You cancelled your video call with ${name} before it connected.`
          : `Your video call with ${name} could not connect.`;
  const again =
    doc.retryAfter && +new Date(doc.retryAfter) > Date.now()
      ? `call again without paying from ${indiaTime(doc.retryAfter)}`
      : "call again without paying";
  return `${what} Your ₹${doc.amount} is safe. You can ${again}, reschedule, or ask for a refund in Employment > Consultants > My sessions.`;
};
const holdForRetry = async (
  paymentDocId,
  reason = "failed",
  { notify = true } = {},
) => {
  const why = HOLD_REASONS.includes(reason) ? reason : "failed";
  const doc = await ConsultantPayment.findById(paymentDocId).lean();
  if (
    !doc ||
    doc.kind !== "call" ||
    !["paid", "used"].includes(doc.status) ||
    doc.startedAt
  )
    return null;
  if (doc.room) {
    const room = await ConsultantCall.findById(doc.room)
      .select("startedAt")
      .lean()
      .catch(() => null);
    if (room?.startedAt) {
      // it did connect: never a free retry
      await ConsultantPayment.updateOne(
        { _id: doc._id, startedAt: null },
        { $set: { startedAt: room.startedAt } },
      );
      return null;
    }
    await ConsultantCall.updateOne(
      { _id: doc.room, startedAt: null, endedAt: null },
      { $set: { endedAt: new Date() } },
    ).catch(() => {});
  }
  const now = new Date();
  // 10 min wait only after a real ring (status "used" = consultant was called)
  const rung = doc.status === "used";
  const retryAfter = rung
    ? new Date(+now + RETRY_WAIT_MINUTES() * 60000)
    : doc.retryAfter && +new Date(doc.retryAfter) > +now
      ? doc.retryAfter
      : now;
  const holdUntil = new Date(
    Math.max(+now + RETRY_HOLD_HOURS() * 3600000, +new Date(doc.holdUntil || 0)),
  );
  // the same thing told twice (double tap, or the server already did it): no second log line
  const last = (doc.events || [])[(doc.events || []).length - 1];
  const repeat =
    !rung && !!last && last.kind === why && +now - +new Date(last.at) < 120000;
  // only from the state read above: two taps at once = one change, one log line
  const out = await ConsultantPayment.findOneAndUpdate(
    {
      _id: doc._id,
      status: doc.status,
      room: doc.room || "",
      updatedAt: doc.updatedAt,
      startedAt: null,
    },
    {
      $set: { status: "paid", room: "", callRequest: null, retryAfter, holdUntil },
      ...(repeat ? {} : pushEvent(why, "", now)),
    },
    { new: true },
  ).lean();
  if (!out) {
    // someone else changed it first: if it is kept now, that is the answer
    const now2 = await ConsultantPayment.findById(doc._id).lean();
    return now2?.status === "paid" && now2.holdUntil && !now2.room && !now2.startedAt
      ? now2
      : null;
  }
  if (notify && !repeat)
    notifyUser(
      out.user,
      heldText(out, why, await consultantNameOf(out)),
      out.consultantUser,
    );
  return out;
};

// ---------- Purane atke payments ka auto refund ----------
// (consultant ne call nahi uthayi, tab band kar di, ya verify ke time internet gaya)
const STALE_MS = 20 * 60000;
let sweeping = false;
const sweepStalePayments = async (extra = {}) => {
  if (!isConfigured() || sweeping) return;
  sweeping = true;
  try {
    const cutoff = new Date(Date.now() - STALE_MS);
    // 1) call ka payment hua, par call connect nahi hui
    // UPDATED (31 Dec): missed / failed call ka rakha hua payment (holdUntil) us time tak nahi chhoota
    const calls = await ConsultantPayment.find({
      ...extra,
      kind: "call",
      status: { $in: ["paid", "used"] },
      startedAt: null,
      updatedAt: { $lt: cutoff },
      $or: [{ holdUntil: null }, { holdUntil: { $lt: new Date() } }],
    }).limit(20);
    for (const p of calls) {
      // NEW (31 Dec): new app (keepOnMiss), not kept yet (e.g. app closed while ringing) -> keep it
      // for the user first; only a kept call that was not used in time goes to the refund flow
      if (p.keepOnMiss && !p.holdUntil) {
        const kept = await holdForRetry(p._id, "failed").catch(() => null);
        if (kept) continue;
      }
      await refundIfCallNotStarted(p, "Call was not connected").catch(() => {});
    }

    // 2) extension ka payment hua, par time nahi badha
    const exts = await ConsultantPayment.find({
      ...extra,
      kind: "extension",
      status: "paid",
      updatedAt: { $lt: cutoff },
    }).limit(20);
    for (const p of exts)
      await returnPayment(p._id, "Extension was not applied").catch(() => {});

    // 3) paisa kata par verify nahi hua (internet / tab band) — Razorpay se check karke refund
    const pending = await ConsultantPayment.find({
      ...extra,
      status: "created",
      createdAt: {
        $lt: new Date(Date.now() - 30 * 60000),
        $gt: new Date(Date.now() - 3 * 86400000),
      },
    }).limit(10);
    for (const p of pending) {
      try {
        const list = await razorpay.orderPayments(p.orderId);
        const captured = (list?.items || []).find(
          (x) => x.status === "captured",
        );
        if (captured) {
          const marked = await ConsultantPayment.findOneAndUpdate(
            { _id: p._id, status: "created" },
            {
              $set: {
                status: "paid",
                paymentId: captured.id,
                method: captured.method || "",
              },
            },
            { new: true },
          );
          if (marked)
            await returnPayment(marked._id, "Payment was not confirmed");
        } else {
          await ConsultantPayment.updateOne(
            { _id: p._id, status: "created" },
            { $set: { status: "failed" } },
          );
        }
      } catch (e) {
        console.error("consultant payment sweep error:", e.message);
      }
    }
    // NEW (refund by request)
    if (!requestsEnabled()) {
      // feature band (rollback): bina request wale "not_connected" payments ka pehle jaisa auto refund
      const {
        ConsultantRefundRequest,
      } = require("../model/Rojgar Modal/ConsultantRefundModel");
      const waiting = await ConsultantPayment.find({
        ...extra,
        status: "not_connected",
      }).limit(20);
      for (const p of waiting) {
        if (await ConsultantRefundRequest.exists({ payment: p._id })) continue;
        await refundPayment(
          p._id,
          p.refundReason || "Call was not connected",
        ).catch(() => {});
      }
    }
    // refund requests ke adhe kaam (server beech me ruka) + Razorpay refund ki halat
    await require("./consultantRefunds")
      .sweepRefundRequests(extra)
      .catch((e) => console.error("refund request sweep error:", e.message));
  } catch (e) {
    console.error("consultant payment sweep error:", e.message);
  } finally {
    sweeping = false;
  }
};

// Server chalu rehte har 10 min me ek baar (sirf keys set ho tab)
let sweeper = null;
const startSweeper = () => {
  if (sweeper || !isConfigured()) return;
  sweeper = setInterval(() => sweepStalePayments().catch(() => {}), 10 * 60000);
  if (sweeper.unref) sweeper.unref();
};

module.exports = {
  razorpay,
  paymentRequired,
  requestsEnabled, // NEW
  markNotConnected, // NEW
  returnPayment, // NEW
  notifyUser, // NEW
  REFUND_WAIT_HOURS, // NEW
  REFUND_WINDOW_DAYS, // NEW
  REVIEW_WINDOW_DAYS, // NEW
  RETRY_WAIT_MINUTES, // NEW (31 Dec)
  RETRY_HOLD_HOURS, // NEW (31 Dec)
  HOLD_REASONS, // NEW (31 Dec)
  holdForRetry, // NEW (31 Dec)
  pushEvent, // NEW (31 Dec)
  indiaTime, // NEW
  refundPayment,
  refundIfCallNotStarted,
  sweepStalePayments,
  startSweeper,
};
