// 2.2.5 (blocking): one place that blocks / unblocks a user.
//
// Two stores held "who I blocked" and they drifted apart:
//   - the Block collection (feed, search, stories and the Settings
//     "Blocked users" list read this one)
//   - User.blockedUsers (chat send checks and /messages/block-status read this)
// Blocking from chat wrote only the array, so a person blocked in chat still
// showed in the feed and search and never appeared in Settings. Every block
// and unblock now goes through here and writes both, plus the chat flags.
const mongoose = require("mongoose");
const Block = require("../model/Block User/Block");
const User = require("../model/UserRegistrationModels/userModel");
const { Message } = require("../model/SocialMediaModels/messageModel");

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));

// Returns { ok, status, message, already } (status is an HTTP code).
async function checkTarget(blockerId, targetId) {
  if (!targetId || !isId(targetId)) {
    return { ok: false, status: 400, message: "A valid user id is required." };
  }
  if (String(blockerId) === String(targetId)) {
    return { ok: false, status: 400, message: "You cannot block yourself." };
  }
  const exists = await User.exists({ _id: targetId });
  if (!exists) return { ok: false, status: 404, message: "User not found." };
  return { ok: true };
}

async function setChatFlags(blockerId, targetId, value) {
  await Promise.all([
    Message.updateMany(
      { sender: blockerId, receiver: targetId },
      { $set: { isBlockedBySender: value } },
    ),
    Message.updateMany(
      { sender: targetId, receiver: blockerId },
      { $set: { isBlockedByReceiver: value } },
    ),
  ]);
}

// already: true when a Block row was there before (old 400 reply kept).
async function applyBlock(blockerId, targetId) {
  const check = await checkTarget(blockerId, targetId);
  if (!check.ok) return check;

  const existing = await Block.findOne({ blocker: blockerId, blocked: targetId }).lean();

  let block = existing;
  if (!existing) {
    // upsert: a double tap sends two requests at once; this keeps one row
    block = await Block.findOneAndUpdate(
      { blocker: blockerId, blocked: targetId },
      { $setOnInsert: { blocker: blockerId, blocked: targetId, createdAt: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
  }
  await User.updateOne({ _id: blockerId }, { $addToSet: { blockedUsers: targetId } });
  await setChatFlags(blockerId, targetId, true);

  return { ok: true, status: 200, already: !!existing, block };
}

// found: false when the person was not blocked in either store.
async function removeBlock(blockerId, targetId) {
  if (!targetId || !isId(targetId)) {
    return { ok: false, status: 400, message: "A valid user id is required." };
  }
  const [deleted, inArray] = await Promise.all([
    Block.deleteMany({ blocker: blockerId, blocked: targetId }),
    User.exists({ _id: blockerId, blockedUsers: targetId }),
  ]);
  await User.updateOne({ _id: blockerId }, { $pull: { blockedUsers: targetId } });
  await setChatFlags(blockerId, targetId, false);
  return { ok: true, status: 200, found: !!(deleted.deletedCount || inArray) };
}

async function isBlockedByMe(blockerId, targetId) {
  if (!isId(targetId)) return false;
  const [row, inArray] = await Promise.all([
    Block.exists({ blocker: blockerId, blocked: targetId }),
    User.exists({ _id: blockerId, blockedUsers: targetId }),
  ]);
  return !!(row || inArray);
}

const LIST_FIELDS =
  "fullName firstName lastName username profilePicture accountType businessName sadhuName tirthName";

// Everyone this user blocked, newest first, from both stores. Accounts that
// were deleted since are left out (populate gives null for them).
async function listBlocked(blockerId) {
  const [rows, me] = await Promise.all([
    Block.find({ blocker: blockerId }).sort({ createdAt: -1 }).select("blocked createdAt").lean(),
    User.findById(blockerId).select("blockedUsers").lean(),
  ]);
  const order = [];
  const seen = new Set();
  const blockedAt = {};
  for (const r of rows) {
    const id = String(r.blocked);
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    blockedAt[id] = r.createdAt;
  }
  // blocked from chat before 2.2.5: only in the array
  for (const raw of [...((me && me.blockedUsers) || [])].reverse()) {
    const id = String(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  if (!order.length) return [];
  const users = await User.find({ _id: { $in: order } }).select(LIST_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return order
    .filter((id) => byId.has(id))
    .map((id) => ({ ...byId.get(id), blockedAt: blockedAt[id] || null }));
}

module.exports = { applyBlock, removeBlock, isBlockedByMe, listBlocked };
