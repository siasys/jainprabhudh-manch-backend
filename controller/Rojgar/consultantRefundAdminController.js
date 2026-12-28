// controller/Rojgar/consultantRefundAdminController.js
// OPTIONAL (25 Dec 2026): refund screen for admins INSIDE THE APP.
// Same data and rules as the web admin panel (adminPanel/controller/adminConsultantRefundController.js),
// so turning this off changes no money rule.
//
// Turn off without code:   CONSULTANT_REFUND_ADMIN_APP=false   (endpoints answer 404, app hides the admin line)
// Remove completely:       delete this file and routes/Rojgar/consultantRefundAdminRoute.js,
//                          and the one router.use(...) line in routes/Rojgar/rojgarRoute.js.
//                          Refund requests, the user's status card and the web admin panel keep working.
//
// Who can use it: role "superadmin", or a user id listed in CONSULTANT_REFUND_ADMIN_IDS (comma separated).
const panel = require("../../adminPanel/controller/adminConsultantRefundController");
const { RefundError } = require("../../utils/consultantRefunds");

const enabled = () => process.env.CONSULTANT_REFUND_ADMIN_APP !== "false";

const isRefundAdmin = (user) => {
  if (!enabled() || !user?._id) return false;
  if (user.role === "superadmin") return true;
  const ids = String(process.env.CONSULTANT_REFUND_ADMIN_IDS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return ids.includes(String(user._id));
};

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const serverError = (res, label, error) => {
  console.error(`${label}:`, error);
  return res.status(500).json({ success: false, message: error.message });
};
const adminOnly = (req, res) => {
  if (!enabled()) {
    fail(res, 404, "Not found.");
    return false;
  }
  if (isRefundAdmin(req.user)) return true;
  fail(res, 403, "Only admins can open this.");
  return false;
};
const appAdmin = (req) => ({ _id: req.user._id, name: `${req.user.fullName || "Admin"} (app)` });

// GET /consultants/admin/refunds/stats
const adminRefundStats = async (req, res) => {
  try {
    if (!adminOnly(req, res)) return;
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: await panel.statsData() });
  } catch (error) {
    serverError(res, "Admin Refund Stats Error", error);
  }
};
// GET /consultants/admin/refunds?status=pending&kind=review&page=1
const adminRefundList = async (req, res) => {
  try {
    if (!adminOnly(req, res)) return;
    const out = await panel.listData(req.query);
    if (!out) return fail(res, 400, "Invalid status.");
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: out });
  } catch (error) {
    serverError(res, "Admin Refund List Error", error);
  }
};
// GET /consultants/admin/refunds/:requestId
const adminRefundDetail = async (req, res) => {
  try {
    if (!adminOnly(req, res)) return;
    const out = await panel.detailData(req.params.requestId);
    if (!out) return fail(res, 404, "Refund request not found.");
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: out });
  } catch (error) {
    serverError(res, "Admin Refund Detail Error", error);
  }
};
// PUT /consultants/admin/refunds/:requestId/review  body: { action, note, amount? }
const adminRefundReview = async (req, res) => {
  try {
    if (!adminOnly(req, res)) return;
    const { r, message } = await panel.decide({
      id: req.params.requestId,
      body: req.body || {},
      admin: appAdmin(req),
      via: "app",
    });
    console.log(
      `[refund-admin] app admin ${req.user._id} ${req.body?.action} request ${r._id} -> ${r.status}`,
    );
    res.status(200).json({
      success: true,
      message,
      data: { status: r.status, refundError: r.refundError || "" },
    });
  } catch (error) {
    if (error instanceof RefundError) return fail(res, error.status, error.message);
    serverError(res, "Admin Refund Review Error", error);
  }
};

module.exports = {
  enabled,
  isRefundAdmin,
  adminRefundStats,
  adminRefundList,
  adminRefundDetail,
  adminRefundReview,
};
