/**
 * Brings existing interest scores into the new 0..50 range.
 *
 * Before the recommendation update, interest scores grew without limit (one user
 * had 122,800). The new code keeps every score between 0 and 50, so old scores
 * are compressed, keeping their order:
 *   score <= 10  -> unchanged
 *   score  > 10  -> 10 + 8 · ln(score / 10)
 * and for heavy users, whose top tag would still be over 50, everything is scaled
 * down together so the top tag is 50 and the rest keep their differences (rather
 * than many tags all stuck at 50, which would tell the feed nothing).
 *
 * It also:
 *  - drops tags the feed ignores (single letters like "ज", and "viral", "reels"
 *    etc.; see services/recommendation/topics.js) and Hindi tags that no post has
 *    any more (the cut-off ones, like "नर"). Run fix-hindi-hashtags.js first so
 *    the posts have their full tags,
 *  - keeps only the top 200 hashtags,
 *  - fills the new topic scores from the hashtags (same scaling),
 *  - sets signalCount (how much the feed already knows about the user) from the
 *    data, so known users don't start over in "new user" exploration mode.
 * Each converted user gets rescaledAt, and later runs skip them, so running the
 * script again is safe.
 *
 *   node scripts/fix-hindi-hashtags.js --apply         # first
 *   node scripts/rescale-interest-scores.js            # dry run
 *   node scripts/rescale-interest-scores.js --apply    # writes the changes
 *   node scripts/rescale-interest-scores.js --self-test   # checks the maths, no database
 *
 * Refuses a non-local database unless --allow-remote is also given.
 */
const { MongoClient } = require("mongodb");
const { checkDb } = require("./lib/dbGuard");
const { usefulTags, topicForTag } = require("../services/recommendation/topics");

const MAX_SCORE = 50;
const MAX_TAGS = 200;
const MAX_TOPICS = 50;
// Devanagari letters (U+0900 to U+097F). Built from char codes so MongoDB gets
// the real characters: its regex engine doesn't understand JS unicode escapes.
const DEVANAGARI = `[${String.fromCharCode(0x0900)}-${String.fromCharCode(0x097f)}]`;
const HAS_DEVANAGARI = new RegExp(DEVANAGARI);

const round2 = (n) => Math.round(n * 100) / 100;

// Log-compress (no upper limit yet; the caller scales the user's list into 0..50).
const compress = (s) => {
  const n = Number(s) || 0;
  if (n <= 0) return 0;
  if (n <= 10) return n;
  return 10 + 8 * Math.log(n / 10);
};

// Scale a list of [key, value] so the largest is at most 50, keeping proportions.
const fitInRange = (entries) => {
  const max = entries.reduce((m, [, v]) => Math.max(m, v), 0);
  const factor = max > MAX_SCORE ? MAX_SCORE / max : 1;
  return entries.map(([k, v]) => [k, round2(v * factor)]);
};

/**
 * Pure conversion of one UserInterest document.
 * @param {{hashtags?: {name, score}[], signalCount?: number}} doc
 * @param {Set<string>} hindiTagsOnPosts Hindi tags still present on some post
 */
const convertInterest = (doc, hindiTagsOnPosts = new Set()) => {
  const before = doc.hashtags || [];
  const merged = new Map();
  let maxRaw = 0;
  for (const h of before) {
    maxRaw = Math.max(maxRaw, Number(h?.score) || 0);
    const [name] = usefulTags([h?.name]);
    if (!name) continue;
    if (HAS_DEVANAGARI.test(name) && !hindiTagsOnPosts.has(name)) continue;
    merged.set(name, (merged.get(name) || 0) + (Number(h.score) || 0));
  }

  const hashtags = fitInRange(
    [...merged.entries()].map(([name, raw]) => [name, compress(raw)]),
  )
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TAGS)
    .map(([name, score]) => ({ name, score }));

  // Topic = its strongest tag + a quarter of its other tags, so a topic with many
  // spellings counts a bit more, then scaled into range like the tags.
  const topicTags = new Map();
  for (const h of hashtags) {
    const topic = topicForTag(h.name);
    if (!topic) continue;
    if (!topicTags.has(topic)) topicTags.set(topic, []);
    topicTags.get(topic).push(h.score);
  }
  const topics = fitInRange(
    [...topicTags.entries()].map(([name, scores]) => {
      const best = Math.max(...scores);
      const rest = scores.reduce((a, b) => a + b, 0) - best;
      return [name, best + 0.25 * rest];
    }),
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TOPICS)
    .map(([name, score]) => ({ name, score }));

  // Each old like added 1 and each watch report up to 5 to a tag, so the top
  // tag's raw score / 2 is a rough count of how often the user engaged.
  const signalCount = Math.max(
    Number(doc.signalCount) || 0,
    Math.min(100, Math.ceil(maxRaw / 2)),
  );
  return { hashtags, topics, signalCount, maxRaw };
};

const selfTest = () => {
  const assert = require("assert");
  const light = convertInterest({
    hashtags: [
      { name: "jainfood", score: 6 },
      { name: "hiring", score: 1 },
    ],
  });
  assert.deepStrictEqual(light.hashtags, [
    { name: "jainfood", score: 6 },
    { name: "hiring", score: 1 },
  ]);
  assert.strictEqual(light.topics[0].name, "food");

  const heavy = convertInterest({
    hashtags: [
      { name: "jainism", score: 122800 },
      { name: "jaindharma", score: 3494 },
      { name: "comedy", score: 900 },
      { name: "shayari", score: 37 },
      { name: "viral", score: 5000 },
      { name: "ज", score: 3000 },
    ],
  });
  const names = heavy.hashtags.map((h) => h.name);
  assert.ok(!names.includes("viral") && !names.includes("ज"), "ignored tags dropped");
  assert.strictEqual(heavy.hashtags[0].score, 50, "top tag is 50");
  const scores = heavy.hashtags.map((h) => h.score);
  assert.ok(
    scores.every((s, i) => i === 0 || s < scores[i - 1]),
    "order kept, no ties at 50",
  );
  assert.ok(heavy.topics[0].name === "dharma" && heavy.topics[0].score === 50);
  assert.ok(heavy.topics.slice(1).every((t) => t.score < 50), "other topics below 50");
  assert.strictEqual(heavy.signalCount, 100);

  const hindi = convertInterest(
    {
      hashtags: [
        { name: "नर", score: 20 },
        { name: "जैन", score: 20 },
      ],
    },
    new Set(["जैन"]),
  );
  assert.deepStrictEqual(
    hindi.hashtags.map((h) => h.name),
    ["जैन"],
    "cut-off Hindi tag dropped",
  );
  console.log("self-test passed");
  console.log(
    "  heavy user:",
    heavy.hashtags.map((h) => `${h.name}:${h.score}`).join(" "),
    "| topics",
    heavy.topics.map((t) => `${t.name}:${t.score}`).join(" "),
  );
};

const main = async () => {
  const { url, apply } = checkDb();
  const client = await MongoClient.connect(url);
  try {
    const col = client.db().collection("userinterests");
    // Hindi tags that still exist on some post; others are leftovers of the cut-off bug.
    const hindiTagsOnPosts = new Set(
      (
        await client
          .db()
          .collection("posts")
          .distinct("hashtags", { hashtags: { $regex: HAS_DEVANAGARI } })
      ).map((t) => String(t).toLowerCase()),
    );
    const ops = [];
    let examples = 0;
    let largest = 0;
    const projection = { hashtags: 1, signalCount: 1 };
    const notDoneYet = { rescaledAt: { $exists: false } };
    for await (const doc of col.find(notDoneYet, { projection })) {
      const { hashtags, topics, signalCount, maxRaw } = convertInterest(
        doc,
        hindiTagsOnPosts,
      );
      largest = Math.max(largest, maxRaw);

      if (examples < 5) {
        const top = (list) =>
          list
            .slice(0, 3)
            .map((h) => `${h.name}:${round2(Number(h.score) || 0)}`)
            .join(" ");
        const sorted = [...(doc.hashtags || [])].sort(
          (a, b) => (b.score || 0) - (a.score || 0),
        );
        console.log(
          `${doc._id}: ${top(sorted)}  ->  ${top(hashtags)} | topics ${top(topics)} | signals ${signalCount}`,
        );
        examples++;
      }
      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: { hashtags, topics, signalCount, rescaledAt: new Date() },
          },
        },
      });
    }

    console.log(
      `Largest old score: ${round2(largest)}. ${ops.length} user(s) to update.`,
    );
    if (apply && ops.length) {
      const res = await col.bulkWrite(ops, { ordered: false });
      console.log(`Updated ${res.modifiedCount} user(s).`);
    }
  } finally {
    await client.close();
  }
};

if (require.main === module) {
  if (process.argv.includes("--self-test")) {
    selfTest();
  } else {
    main().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
}

module.exports = { convertInterest };
