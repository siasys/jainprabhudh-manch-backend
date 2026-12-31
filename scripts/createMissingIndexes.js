/**
 * 2.2.5 (31 Dec 2026): creates the indexes that the busiest app queries
 * were missing. It only adds indexes. It never changes, moves or deletes data,
 * and it never drops an index.
 *
 *   node scripts/createMissingIndexes.js          -> check only (changes nothing)
 *   node scripts/createMissingIndexes.js --apply  -> create the missing ones
 *
 * It reads MONGODB_URL from .env, like the server does.
 *
 * - None of these indexes is unique, so old duplicate rows cannot make a build fail.
 * - An index that already exists with the same keys is skipped, whatever its name.
 * - Index builds on MongoDB 4.2+ do not block reads or writes. On a big collection
 *   a build can take a few minutes and uses CPU, so run --apply at a quiet hour.
 * - The same indexes are in the model files, so the server would also build them on
 *   its next start (Mongoose autoIndex). Running this script first means that start
 *   has nothing left to build.
 */

require("dotenv").config();
const mongoose = require("mongoose");

const APPLY = process.argv.includes("--apply");

// [collection, keys, name, why]
const INDEXES = [
  ["posts", { likes: 1 }, "feed_likes", "feed + Minis: posts I liked"],
  ["posts", { "comments._id": 1 }, "comments._id_1", "reply to / list replies of a comment"],
  ["posts", { "collaborators.user": 1 }, "collaborators.user_1", "profile: collab posts"],
  ["posts", { scheduledAt: 1 }, "scheduledAt_1", "scheduled posts job (every minute)"],
  ["users", { closeFriends: 1 }, "closeFriends_1", "post / story privacy on every request"],
  ["users", { hiddenStoriesFrom: 1 }, "hiddenStoriesFrom_1", "story row: who hid stories from me"],
  ["stories", { "media._id": 1 }, "media._id_1", "highlights + delete story item"],
  ["reports", { reportedBy: 1, postId: 1 }, "report_by_post", "feed hides posts I reported"],
  ["reports", { postId: 1 }, "postId_1", "delete post removes its reports"],
  ["storyreports", { reportedBy: 1, storyId: 1 }, "reportedBy_1_storyId_1", "story row hides stories I reported"],
  ["storyreports", { storyId: 1 }, "storyId_1", "delete story removes its reports"],
  ["commentreports", { commentId: 1, reportedBy: 1 }, "commentId_1_reportedBy_1", "comment report duplicate check"],
  ["boostplans", { status: 1, paymentStatus: 1, endDate: 1, startDate: 1 }, "boost_active_window", "active boosts in the feed"],
  ["boostplans", { endDate: 1 }, "endDate_1", "boost expiry job (every minute)"],
  ["gameprofiles", { gamesPlayed: -1, updatedAt: 1 }, "gamesPlayed_-1_updatedAt_1", "games: most active players"],
  ["jobapplications", { applicant: 1, createdAt: -1 }, "applicant_1_createdAt_-1", "jobs: my applications"],
  ["rojgarrecruitees", { user: 1 }, "user_1", "jobs: my recruitee profile"],
];

const sameKeys = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function run() {
  const uri = process.env.MONGODB_URL || process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) {
    console.error("MONGODB_URL is not set (.env).");
    process.exit(1);
  }
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  console.log(`Database: ${db.databaseName}  Mode: ${APPLY ? "APPLY (creates indexes)" : "CHECK ONLY"}\n`);

  const existingColls = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  let missing = 0;
  let created = 0;
  let failed = 0;

  for (const [coll, keys, name, why] of INDEXES) {
    const label = `${coll}.${name}`.padEnd(42);
    if (!existingColls.has(coll)) {
      console.log(`- ${label} skipped: collection does not exist yet (the server makes it when needed)`);
      continue;
    }
    const col = db.collection(coll);
    const have = await col.indexes();
    const match = have.find((ix) => sameKeys(ix.key, keys));
    if (match) {
      console.log(`= ${label} already there${match.name !== name ? ` (as "${match.name}")` : ""}`);
      continue;
    }
    missing += 1;
    const docs = await col.estimatedDocumentCount();
    if (!APPLY) {
      console.log(`+ ${label} MISSING  (${docs} docs) - ${why}`);
      continue;
    }
    const started = Date.now();
    try {
      await col.createIndex(keys, { name });
      created += 1;
      console.log(`+ ${label} created in ${((Date.now() - started) / 1000).toFixed(1)} s (${docs} docs)`);
    } catch (e) {
      failed += 1;
      console.log(`! ${label} FAILED: ${e.message}`);
    }
  }

  console.log(
    APPLY
      ? `\nDone. Created ${created}, failed ${failed}.`
      : `\n${missing} missing. Run again with --apply to create them.`,
  );
  await mongoose.disconnect();
  process.exit(failed ? 1 : 0);
}

run().catch((e) => {
  console.error("Script failed:", e.message);
  process.exit(1);
});
