/**
 * ONE-TIME SCRIPT (Jaintva 2.2.0, plan item 38): gives every user without a
 * username one, made from the name: rajjain, rajjain2, rajjain3, ...
 * Then creates the unique (sparse) index on users.username.
 *
 * Run from the backend folder AFTER the new backend is deployed:
 *   node scripts/backfillUsernames.js                 dry run (nothing written)
 *   node scripts/backfillUsernames.js --apply         write usernames + create index
 * The database must be on this machine, or add --allow-remote
 * (see scripts/lib/dbGuard.js), e.g.
 *   node scripts/backfillUsernames.js --allow-remote
 *   node scripts/backfillUsernames.js --apply --allow-remote
 *
 * Options: --batch=1000 (users per batch), --show=30 (rows printed in dry run)
 *
 * Safe to run again: users who already have a username are never changed.
 * The naming logic is in utils/username.js (planUsernames) and is tested in
 * tests/username.test.js.
 */
const mongoose = require("mongoose");
const { checkDb } = require("./lib/dbGuard");
const { planUsernames } = require("../utils/username");

const argValue = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const n = hit ? parseInt(hit.split("=")[1], 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const NAME_FIELDS = {
  _id: 1,
  firstName: 1,
  lastName: 1,
  fullName: 1,
  businessName: 1,
  sadhuName: 1,
  tirthName: 1,
  accountType: 1,
};

const missingFilter = {
  $or: [{ username: { $exists: false } }, { username: null }, { username: "" }],
};

async function run() {
  const { url, apply } = checkDb();
  const batchSize = argValue("batch", 1000);
  const show = argValue("show", 30);

  await mongoose.connect(url);
  const users = mongoose.connection.db.collection("users");

  const total = await users.countDocuments({});
  const missing = await users.countDocuments(missingFilter);
  console.log(`Users: ${total}, without username: ${missing}`);

  // Names already in use (case-insensitive, stored lower-case).
  const taken = new Set(
    (await users.distinct("username", { username: { $type: "string", $ne: "" } })).map(
      (u) => String(u).toLowerCase(),
    ),
  );

  // Users with an empty/null username must lose that value before the
  // sparse unique index (null counts as a value for a unique index).
  const nullCount = await users.countDocuments({
    username: { $exists: true, $in: [null, ""] },
  });

  let lastId = null;
  let planned = 0;
  let written = 0;
  let printed = 0;
  for (;;) {
    const filter = lastId
      ? { $and: [missingFilter, { _id: { $gt: lastId } }] }
      : missingFilter;
    const batch = await users
      .find(filter, { projection: NAME_FIELDS })
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray();
    if (!batch.length) break;
    lastId = batch[batch.length - 1]._id;

    const plan = planUsernames(batch, taken);
    plan.forEach((p) => taken.add(p.username));
    planned += plan.length;

    if (printed < show) {
      plan.slice(0, show - printed).forEach((p) => {
        const u = batch.find((b) => String(b._id) === String(p._id)) || {};
        const name = u.fullName || [u.firstName, u.lastName].filter(Boolean).join(" ") ||
          u.businessName || u.sadhuName || u.tirthName || "(no name)";
        console.log(`  ${p._id}  ${name}  ->  @${p.username}`);
        printed += 1;
      });
    }

    if (apply) {
      const ops = plan.map((p) => ({
        updateOne: {
          filter: { _id: p._id, ...missingFilter },
          update: { $set: { username: p.username } },
        },
      }));
      const r = await users.bulkWrite(ops, { ordered: false });
      written += r.modifiedCount || 0;
      console.log(`  batch done: ${r.modifiedCount}/${plan.length} written`);
    }
  }

  console.log(`Planned usernames: ${planned}${apply ? `, written: ${written}` : ""}`);
  if (nullCount) {
    console.log(`Users with an empty/null username value: ${nullCount} (they get one above)`);
  }

  // Duplicate check before the unique index.
  const dups = await users
    .aggregate([
      { $match: { username: { $type: "string" } } },
      { $group: { _id: "$username", n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $limit: 20 },
    ])
    .toArray();
  if (dups.length) {
    console.log("⚠️ Duplicate usernames found, index NOT created:");
    dups.forEach((d) => console.log(`  @${d._id} x${d.n}`));
    await mongoose.disconnect();
    process.exit(2);
  }

  if (!apply) {
    console.log(
      'Dry run: would create index users { username: 1 } unique + sparse (name "username_1").',
    );
    console.log("Run again with --apply to write.");
  } else {
    try {
      const name = await users.createIndex(
        { username: 1 },
        { unique: true, sparse: true, name: "username_1" },
      );
      console.log(`✅ Index ready: ${name}`);
    } catch (err) {
      console.log(`⚠️ Index not created: ${err.message}`);
    }
    const indexes = await users.indexes();
    const idx = indexes.find((i) => i.name === "username_1");
    console.log(
      idx
        ? `Check: username_1 exists (unique=${!!idx.unique}, sparse=${!!idx.sparse})`
        : "Check: username_1 NOT found",
    );
  }

  await mongoose.disconnect();
  process.exit(0);
}

run().catch(async (err) => {
  console.error("❌ backfillUsernames failed:", err);
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  process.exit(1);
});
