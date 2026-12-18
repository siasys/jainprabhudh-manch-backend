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
      status: { $in: ["paid", "used"] },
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
  return refundPayment(payment._id, reason);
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
    const calls = await ConsultantPayment.find({
      ...extra,
      kind: "call",
      status: { $in: ["paid", "used"] },
      startedAt: null,
      updatedAt: { $lt: cutoff },
    }).limit(20);
    for (const p of calls)
      await refundIfCallNotStarted(p, "Call was not connected").catch(() => {});

    // 2) extension ka payment hua, par time nahi badha
    const exts = await ConsultantPayment.find({
      ...extra,
      kind: "extension",
      status: "paid",
      updatedAt: { $lt: cutoff },
    }).limit(20);
    for (const p of exts)
      await refundPayment(p._id, "Extension was not applied").catch(() => {});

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
            await refundPayment(marked._id, "Payment was not confirmed");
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
  refundPayment,
  refundIfCallNotStarted,
  sweepStalePayments,
  startSweeper,
};
