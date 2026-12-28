// routes/Rojgar/consultantRefundAdminRoute.js
// OPTIONAL (25 Dec 2026): in-app refund admin. Mounted at /consultants/admin/refunds in rojgarRoute.js.
// To remove: delete this file + controller/Rojgar/consultantRefundAdminController.js + the router.use line.
const express = require("express");
const { authMiddleware } = require("../../middlewares/authMiddlewares");
const c = require("../../controller/Rojgar/consultantRefundAdminController");

const router = express.Router();
router.get("/stats", authMiddleware, c.adminRefundStats);
router.get("/", authMiddleware, c.adminRefundList);
router.get("/:requestId", authMiddleware, c.adminRefundDetail);
router.put("/:requestId/review", authMiddleware, c.adminRefundReview);
module.exports = router;
