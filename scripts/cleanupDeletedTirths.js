/**
 * ONE-TIME SCRIPT (Tirth updates, 28 Dec 2026, item 4): data left behind by
 * Tirths that were deleted BEFORE deleteTirth removed everything:
 * announcements, pooja types and bookings, Tirth posts, main posts with
 * this tirthId, rooms and bookings, bhojan, inventory, staff, attendance,
 * complaints, notifications, and users' tirthRoles that point to them.
 *
 * "Deleted" = the Tirth document is gone, or its status is "inactive"
 * (the old soft delete).
 *
 * Run from the backend folder:
 *   node scripts/cleanupDeletedTirths.js            dry run: counts and lists only
 *   node scripts/cleanupDeletedTirths.js --apply    removes the listed data
 * The database must be on this machine, or add --allow-remote
 * (see scripts/lib/dbGuard.js). Do NOT run --apply on the live database
 * without the owner's approval.
 *
 * Never touched: Donation records (payments), the users themselves, and the
 * Tirth documents. Safe to run again.
 */
const mongoose = require("mongoose");
const { checkDb } = require("./lib/dbGuard");

const COLLECTIONS_WITH_TIRTH_ID = (cleanup) => [
  ...cleanup.linkedCollections(),
  ["posts", require("../model/SocialMediaModels/postModel")],
  [
    "notifications",
    require("../model/SocialMediaModels/notificationModel"),
  ],
];

/** tirthIds used anywhere whose Tirth is gone or inactive */
async function findDeletedTirthIds() {
  const cleanup = require("../services/tirthCleanup");
  const Tirth = require("../model/TirthModels/tirthModel");
  const User = require("../model/UserRegistrationModels/userModel");

  const used = new Set();
  for (const [, Model] of COLLECTIONS_WITH_TIRTH_ID(cleanup)) {
    (await Model.distinct("tirthId")).forEach((id) => id && used.add(String(id)));
  }
  (await User.distinct("tirthRoles.tirthId")).forEach(
    (id) => id && used.add(String(id))
  );

  const ids = [...used].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const live = await Tirth.find({
    _id: { $in: ids },
    status: { $ne: "inactive" },
  })
    .select("_id")
    .lean();
  const liveSet = new Set(live.map((t) => String(t._id)));
  return ids.filter((id) => !liveSet.has(id));
}

async function main() {
  const { url, apply } = checkDb();
  await mongoose.connect(url);
  const cleanup = require("../services/tirthCleanup");
  const Tirth = require("../model/TirthModels/tirthModel");

  const ids = await findDeletedTirthIds();
  if (!ids.length) {
    console.log("Nothing left behind by deleted Tirths.");
    return;
  }

  const totals = {};
  for (const id of ids) {
    const t = await Tirth.findById(id).select("basic.name status").lean();
    const counts = await cleanup.countTirthData(id);
    const shown = Object.entries(counts).filter(([, n]) => n > 0);
    shown.forEach(([k, n]) => (totals[k] = (totals[k] || 0) + n));
    console.log(
      `${id} ${t ? `"${t.basic?.name || ""}" (status ${t.status})` : "(Tirth gone)"}: ` +
        (shown.map(([k, n]) => `${k}=${n}`).join(", ") || "nothing")
    );
    if (apply) {
      const removed = await cleanup.removeTirthData(id);
      const roles = await cleanup.removeTirthRoles(id);
      console.log(`  removed ${JSON.stringify(removed)} roles=${roles}`);
    }
  }
  console.log(`\n${ids.length} deleted Tirth(s). Totals: ${JSON.stringify(totals)}`);
  if (!apply) console.log("Dry run: nothing was changed. Add --apply to remove.");
}

if (require.main === module) {
  main()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { findDeletedTirthIds };
