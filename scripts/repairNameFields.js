/**
 * ONE-TIME SCRIPT (Jaintva 2.2.5, name-change fix): makes every person's
 * firstName / lastName agree with fullName.
 *
 * Why: Edit Profile in the store app saved only fullName, so people who
 * renamed themselves still show their OLD name wherever the app reads
 * "firstName lastName" (likes lists, comments, chat, group chat, story row).
 * The new backend saves all three on every edit (utils/nameSync.js); this
 * script repairs the accounts that were renamed before that.
 *
 * Rule (utils/nameSync.js planNameRepair, tested in tests/nameSync.test.js):
 *  - fullName set and different from "firstName lastName"
 *      -> firstName = first word of fullName, lastName = the rest
 *  - fullName empty but first/last set -> fullName = "firstName lastName"
 *  - Business, Sadhu, Tirth and Sangh accounts are skipped.
 *
 * Run from the backend folder AFTER the new backend is deployed:
 *   node scripts/repairNameFields.js                         dry run (nothing written)
 *   node scripts/repairNameFields.js --apply                 write
 * The database must be on this machine, or add --allow-remote
 * (see scripts/lib/dbGuard.js).
 * Options: --batch=1000 (users per batch), --show=30 (rows printed)
 *
 * Safe to run again: an account whose names already agree is never changed,
 * and each write only happens if the names are still the ones that were read.
 */
const mongoose = require("mongoose");
const { checkDb } = require("./lib/dbGuard");
const { planNameRepair } = require("../utils/nameSync");

const argValue = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const n = hit ? parseInt(hit.split("=")[1], 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

async function run() {
  const { url, apply } = checkDb();
  const batchSize = argValue("batch", 1000);
  const show = argValue("show", 30);

  await mongoose.connect(url);
  const users = mongoose.connection.db.collection("users");
  console.log(`Users: ${await users.countDocuments({})}`);

  let lastId = null;
  let checked = 0;
  let planned = 0;
  let written = 0;
  let printed = 0;
  for (;;) {
    const batch = await users
      .find(lastId ? { _id: { $gt: lastId } } : {}, {
        projection: { firstName: 1, lastName: 1, fullName: 1, accountType: 1 },
      })
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray();
    if (!batch.length) break;
    lastId = batch[batch.length - 1]._id;
    checked += batch.length;

    const plan = batch
      .map((u) => ({ u, set: planNameRepair(u) }))
      .filter((p) => p.set);
    planned += plan.length;

    plan.slice(0, Math.max(0, show - printed)).forEach(({ u, set }) => {
      const before = `full="${u.fullName ?? ""}" first="${u.firstName ?? ""}" last="${u.lastName ?? ""}"`;
      console.log(`  ${u._id}  ${before}  ->  ${JSON.stringify(set)}`);
      printed += 1;
    });

    if (apply && plan.length) {
      const ops = plan.map(({ u, set }) => ({
        updateOne: {
          // only if nobody changed the name since it was read
          filter: {
            _id: u._id,
            fullName: u.fullName ?? null,
            firstName: u.firstName ?? null,
            lastName: u.lastName ?? null,
          },
          update: { $set: set },
        },
      }));
      const r = await users.bulkWrite(ops, { ordered: false });
      written += r.modifiedCount || 0;
      console.log(`  batch done: ${r.modifiedCount}/${plan.length} written`);
    }
  }

  console.log(
    `Checked: ${checked}, need repair: ${planned}${apply ? `, written: ${written}` : ""}`,
  );
  if (!apply) console.log("Dry run. Run again with --apply to write.");
  await mongoose.disconnect();
}

run().catch(async (e) => {
  console.error("Failed:", e);
  try {
    await mongoose.disconnect();
  } catch (_) {}
  process.exit(1);
});
