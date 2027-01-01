// 2.2.7 build 80: "is this request about the signed-in account?"
//
// Many routes took the user id from the URL, query or body and trusted it, so
// any signed-in user could read or change another user's chats, notifications,
// follows, comments or posts by sending someone else's id. These helpers
// compare that id with the identity in the verified token.
//
// The caller's own ids are: the user (req.user / req.userId), and the Sanghs the
// user acts for (Sangh token: req.sangh / jwtPayload.sanghId; any Sangh in the
// user's sanghRoles), because the app uses the Sangh's id for a Sangh account's
// follows, notifications and inbox.
const mongoose = require("mongoose");

const ownIds = (req) => {
  const s = new Set();
  const add = (v) => {
    if (v !== undefined && v !== null && v !== "") s.add(String(v));
  };
  add(req.user && req.user._id);
  add(req.userId);
  add(req.sangh && req.sangh._id);
  const p = req.jwtPayload || {};
  add(p._id);
  add(p.originalUserId);
  add(p.sanghId);
  // A Sangh office bearer may act for their Sangh even with the personal token
  // (the app sends the Sangh's id as follower / inbox id in Sangh mode).
  const roles = (req.user && req.user.sanghRoles) || [];
  for (const r of roles) add(r && r.sanghId);
  const panch = (req.user && req.user.panchRoles) || [];
  for (const r of panch) {
    add(r && r.panchId);
    add(r && r.sanghId);
  }
  return s;
};

const isSelf = (req, id) => {
  if (id === undefined || id === null || id === "") return false;
  return ownIds(req).has(String(id));
};

const forbid = (res, what) =>
  res.status(403).json({
    success: false,
    message: `You can only access your own ${what}`,
  });

// Middleware: getId(req) must be one of the caller's own ids.
const requireSelf = (getId, what = "data") => (req, res, next) => {
  if (!req.user && !req.jwtPayload) {
    return res.status(401).json({ success: false, message: "Not signed in" });
  }
  const id = getId(req);
  if (id !== undefined && id !== null && id !== "" && !mongoose.Types.ObjectId.isValid(String(id))) {
    return res.status(400).json({ success: false, message: "Invalid id" });
  }
  if (!isSelf(req, id)) return forbid(res, what);
  return next();
};

// Middleware: at least one of the ids must be the caller (e.g. a chat between sender and receiver).
const requireSelfAmong = (getIds, what = "data") => (req, res, next) => {
  if (!req.user && !req.jwtPayload) {
    return res.status(401).json({ success: false, message: "Not signed in" });
  }
  const ids = (getIds(req) || []).filter((v) => v !== undefined && v !== null && v !== "");
  if (!ids.some((id) => isSelf(req, id))) return forbid(res, what);
  return next();
};

// The signed-in user's own id (never a Sangh id), for writes that must be
// stored under the real author.
const meId = (req) => {
  const v = (req.user && req.user._id) || req.userId || (req.jwtPayload && (req.jwtPayload.originalUserId || req.jwtPayload._id));
  return v ? String(v) : "";
};

module.exports = { ownIds, isSelf, requireSelf, requireSelfAmong, meId, forbid };
