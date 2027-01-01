/**
 * Repairs Hindi hashtags that were cut short when posts were created.
 *
 * The old extraction regex had no \p{M} (vowel signs), so "#जैनसमाज" was stored
 * as "ज" and "#समाज" as "सम". This re-reads each post's caption and poll question
 * with the fixed regex, removes the cut-off tags and adds the full ones. Tags the
 * app sent explicitly (not from the caption) are kept as they are.
 *
 *   node scripts/fix-hindi-hashtags.js                 # dry run: shows what would change
 *   node scripts/fix-hindi-hashtags.js --apply         # writes the changes
 *
 * Refuses a non-local database unless --allow-remote is also given.
 */
const { MongoClient } = require("mongodb");
const { checkDb } = require("./lib/dbGuard");

const OLD_TAG = /#([\p{L}\p{N}_]+)/gu; // what create-post used before the fix
const NEW_TAG = /#([\p{L}\p{M}\p{N}_]+)/gu; // fixed
// Devanagari letters (U+0900 to U+097F). Built from char codes so MongoDB gets
// the real characters: its regex engine doesn't understand JS unicode escapes.
const DEVANAGARI = `[${String.fromCharCode(0x0900)}-${String.fromCharCode(0x097f)}]`;
const HAS_DEVANAGARI = new RegExp(DEVANAGARI);
const HINDI_HASHTAG = new RegExp(`#${DEVANAGARI}`);

const extract = (text, re) =>
  ((text || "").toLowerCase().match(re) || []).map((t) => t.slice(1));

const main = async () => {
  const { url, apply } = checkDb();
  const client = await MongoClient.connect(url);
  try {
    const posts = client.db().collection("posts");
    const cursor = posts.find(
      {
        $or: [
          { caption: { $regex: HINDI_HASHTAG } },
          { pollQuestion: { $regex: HINDI_HASHTAG } },
        ],
      },
      { projection: { caption: 1, pollQuestion: 1, hashtags: 1 } },
    );

    const ops = [];
    let examples = 0;
    let removedTags = 0;
    let addedTags = 0;
    for await (const post of cursor) {
      const text = `${post.caption || ""} ${post.pollQuestion || ""}`;
      const oldTags = new Set(extract(text, OLD_TAG));
      const newTags = extract(text, NEW_TAG);
      const current = (post.hashtags || []).map(String);

      // Drop tags that only exist because of the old cut-off (Hindi, and produced by
      // the old regex but not by the new one).
      const broken = current.filter(
        (t) => HAS_DEVANAGARI.test(t) && oldTags.has(t) && !newTags.includes(t),
      );
      const kept = current.filter((t) => !broken.includes(t));
      const added = newTags.filter((t) => !kept.includes(t));
      if (!broken.length && !added.length) continue;

      const hashtags = [...new Set([...kept, ...added])];
      removedTags += broken.length;
      addedTags += added.length;
      if (examples < 10) {
        console.log(
          `${post._id}: remove [${broken.join(", ")}] add [${added.join(", ")}]`,
        );
        examples++;
      }
      ops.push({
        updateOne: { filter: { _id: post._id }, update: { $set: { hashtags } } },
      });
    }

    console.log(
      `${ops.length} post(s) to fix: ${removedTags} cut-off tag(s) removed, ${addedTags} full tag(s) added.`,
    );
    if (apply && ops.length) {
      // timestamps untouched: raw driver, $set only on hashtags.
      const res = await posts.bulkWrite(ops, { ordered: false });
      console.log(`Updated ${res.modifiedCount} post(s).`);
    }
  } finally {
    await client.close();
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
