// controller/Rojgar/reportController.js
// NEW: Employment report APIs (Job / Freelancer service / Candidate / Consultant).
// Reporter hamesha login user (req.userId) hota hai — body ka "reporter" use nahi hota.
const mongoose = require("mongoose");
const RojgarReport = require("../../model/Rojgar Modal/RojgarReportModel");
const { ENTITY_TYPES, REASONS, STATUSES } = RojgarReport;
const Rojgar = require("../../model/Rojgar Modal/RojgarModel");
const Freelancer = require("../../model/Rojgar Modal/Freelancermodel");
const RojgarRecruitee = require("../../model/Rojgar Modal/RojgarRecruiteeModel");
const { Consultant } = require("../../model/Rojgar Modal/ConsultantModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));
const txt = (v, max) =>
  String(v ?? "")
    .trim()
    .slice(0, max);
const fail = (res, status, message) =>
  res.status(status).json({ success: false, message });
const isAdmin = (req) => ["admin", "superadmin"].includes(req.user?.role);

// Har type ka model + owner field + naam field
const ENTITY = {
  job: { model: Rojgar, owner: "user", name: "jobName", label: "job" },
  freelancer: {
    model: Freelancer,
    owner: "user",
    name: "serviceName",
    label: "service",
  },
  seeker: {
    model: RojgarRecruitee,
    owner: "user",
    name: "candidateName",
    label: "profile",
  },
  consultant: {
    model: Consultant,
    owner: "user",
    name: "name",
    label: "consultant",
  },
};

const createReport = async (req, res, entityType, entityId) => {
  try {
    if (!ENTITY_TYPES.includes(entityType))
      return fail(res, 400, "Invalid report type.");
    if (!isId(entityId)) return fail(res, 400, "Invalid id.");
    if (!req.userId) return fail(res, 401, "Please log in to report.");

    const reason = String(req.body?.reason || "");
    const details = txt(req.body?.details, 500);
    if (!REASONS.includes(reason)) return fail(res, 400, "Select a reason.");
    if (reason === "other" && !details)
      return fail(res, 400, "Please describe the issue.");

    const cfg = ENTITY[entityType];
    const doc = await cfg.model
      .findById(entityId)
      .select(`${cfg.owner} ${cfg.name}`)
      .lean();
    if (!doc) return fail(res, 404, `This ${cfg.label} was not found.`);

    const owner = doc[cfg.owner] || null;
    if (owner && String(owner) === String(req.userId))
      return fail(res, 400, `You cannot report your own ${cfg.label}.`);

    const report = await RojgarReport.create({
      entityType,
      entityId,
      entityOwner: owner,
      entityName: txt(doc[cfg.name], 200),
      reporter: req.userId,
      reason,
      details,
    });

    res.status(201).json({
      success: true,
      message: "Report submitted. Our team will review it.",
      data: { _id: report._id, status: report.status },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        alreadyReported: true,
        message: "You have already reported this.",
      });
    }
    console.error("Rojgar Report Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// POST /rojgar/:id/report  body: { reason, details }
exports.reportJob = (req, res) => createReport(req, res, "job", req.params.id);

// POST /rojgar/report  body: { entityType, entityId, reason, details }
exports.reportEntity = (req, res) =>
  createReport(
    req,
    res,
    String(req.body?.entityType || ""),
    req.body?.entityId,
  );

// ================= ADMIN =================
// GET /rojgar/reports?status=pending&entityType=job&page=1&limit=20
exports.listReports = async (req, res) => {
  try {
    if (!isAdmin(req)) return fail(res, 403, "Only admin can view reports.");
    const filter = {};
    if (STATUSES.includes(req.query.status)) filter.status = req.query.status;
    if (ENTITY_TYPES.includes(req.query.entityType))
      filter.entityType = req.query.entityType;
    if (isId(req.query.entityId)) filter.entityId = req.query.entityId;

    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const page = Math.max(Number(req.query.page) || 1, 1);

    const [total, reports] = await Promise.all([
      RojgarReport.countDocuments(filter),
      RojgarReport.find(filter)
        .populate("reporter", "fullName profilePicture")
        .populate("entityOwner", "fullName profilePicture")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    // Har item par kitni reports aayi hai (admin ko pata chale kaun zyada report hua)
    const ids = [...new Set(reports.map((r) => String(r.entityId)))].map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const counts = ids.length
      ? await RojgarReport.aggregate([
          { $match: { entityId: { $in: ids } } },
          {
            $group: {
              _id: { type: "$entityType", id: "$entityId" },
              count: { $sum: 1 },
            },
          },
        ])
      : [];
    const countOf = new Map(
      counts.map((c) => [`${c._id.type}:${c._id.id}`, c.count]),
    );

    const user = (u) =>
      u && u._id
        ? {
            _id: u._id,
            fullName: u.fullName || "",
            profilePicture: u.profilePicture
              ? convertS3UrlToCDN(u.profilePicture)
              : "",
          }
        : null;

    res.status(200).json({
      success: true,
      total,
      page,
      pages: Math.ceil(total / limit),
      data: reports.map((r) => ({
        ...r,
        reporter: user(r.reporter),
        entityOwner: user(r.entityOwner),
        reportCount: countOf.get(`${r.entityType}:${r.entityId}`) || 1,
      })),
    });
  } catch (error) {
    console.error("List Rojgar Reports Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// PATCH /rojgar/reports/:reportId  body: { status, adminNote }
exports.updateReportStatus = async (req, res) => {
  try {
    if (!isAdmin(req)) return fail(res, 403, "Only admin can update reports.");
    const { reportId } = req.params;
    if (!isId(reportId)) return fail(res, 400, "Invalid report id.");
    const status = req.body?.status;
    if (!STATUSES.includes(status)) return fail(res, 400, "Invalid status.");

    const report = await RojgarReport.findByIdAndUpdate(
      reportId,
      {
        $set: {
          status,
          adminNote: txt(req.body?.adminNote, 500),
          reviewedBy: req.userId,
          reviewedAt: new Date(),
        },
      },
      { new: true },
    ).lean();
    if (!report) return fail(res, 404, "Report not found.");

    res
      .status(200)
      .json({ success: true, message: "Report updated.", data: report });
  } catch (error) {
    console.error("Update Rojgar Report Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};
