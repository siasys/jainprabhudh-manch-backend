// Interest topics for the recommendation feed (Minis + Home).
//
// Hashtags are split across many spellings of the same interest (#jainism, #jain,
// #jaindharma, #jainsamaj, #जैनसमाज ...), so learning per raw hashtag is slow and a
// "one post per hashtag" sampler would show the same interest ten times. Each
// hashtag is mapped to one broad topic here; a hashtag that matches no rule becomes
// its own topic ("#<tag>"), so rare interests are still learned.
//
// Rules are checked in order and the first match wins, so specific topics (food,
// news, fashion ...) come before the broad "jain" rule: #jainfood is Food, not Dharma.

const TOPIC_RULES = [
  {
    topic: "food",
    match:
      /(food|recipe|bhojan|khana|rasoi|noonionnogarlic|satvik|sattvik|रेसिपी|भोजन|खाना|सात्विक|रसोई|घरका)/,
  },
  { topic: "news", match: /(news|samachar|update|खबर|समाचार)/ },
  {
    topic: "business",
    match: /(business|vyapar|vyapaar|startup|व्यापार|व्यवसाय|ग्राहक|बिज़नेस)/,
  },
  {
    topic: "fashion",
    match: /(fashion|(?<!life)style|wear|ootd|outfit|saree|kurta|lehenga|फैशन)/,
  },
  {
    topic: "comedy",
    match:
      /(comedy|funny|humou?r|fun|meme|joke|hardtoonz|हँसी|हंसी|मज़ा|मजा|फनी|कॉमेडी|मजाक)/,
  },
  {
    topic: "shayari",
    match:
      /(shayari|poetry|poem|kavita|dilkibaat|dilse|feeling|emotion|hearttouching|love|heart|memories|ghazal|शायरी|कविता|प्यार|दिल)/,
  },
  {
    topic: "motivation",
    match:
      /(motivat|inspir|quote|nevergiveup|lifelesson|success|hardwork|mindset|confidence|positiv|prerna|प्रेरणा|सफलता|विश्वास)/,
  },
  {
    topic: "bhakti",
    match:
      /(bhakti|bhajan|spiritual|peace|seva|temple|mandir|tirth(?!ankar)|pilgrim|aarti|pooja|puja|शांति|भक्ति|भजन|तीर्थ|मंदिर|सेवा|आरती)/,
  },
  {
    topic: "lifestyle",
    match: /(lifestyle|relatable|schoollife|family|travel|vlog|daily|ghar|परिवार)/,
  },
  {
    topic: "dharma",
    match:
      /(jain|ahimsa|jinendra|tirthankar|mahavir|(?<!com)muni|diksha|navkar|paryushan|samayik|jinvani|जैन|अहिंसा|महावीर|मुनि|दीक्षा|णमोकार|नवकार|पर्युषण)/,
  },
];

// Tags that say nothing about the content's interest: the language, the post type,
// generic reach tags, and creators' own names (creator interest is learned
// separately). Single-letter Hindi tags are broken by the old extraction bug.
const IGNORED_TAGS = new Set([
  "hindi",
  "hindigujarati",
  "gujarati",
  "english",
  "poll",
  "jai",
  "reels",
  "reel",
  "reelsindia",
  "trendingreels",
  "trending",
  "viral",
  "explore",
  "instagram",
  "instagood",
  "shivamjain",
  "shraddhajain",
  "rahuljain",
  "mitalijain",
  "jaintva",
]);

const normalizeTag = (tag) =>
  String(tag || "")
    .toLowerCase()
    .trim()
    .replace(/^#/, "");

// One Hindi letter on its own (with optional vowel signs) is a tag the old regex cut.
const isBrokenTag = (tag) => /^[ऀ-ॿ]$/.test(tag) || tag.length < 2;

const topicCache = new Map();

/** Topic for one hashtag, or null when the tag carries no interest. */
const topicForTag = (rawTag) => {
  const tag = normalizeTag(rawTag);
  if (!tag || IGNORED_TAGS.has(tag) || isBrokenTag(tag)) return null;
  if (topicCache.has(tag)) return topicCache.get(tag);
  const rule = TOPIC_RULES.find((r) => r.match.test(tag));
  const topic = rule ? rule.topic : `#${tag}`;
  if (topicCache.size < 20000) topicCache.set(tag, topic);
  return topic;
};

/** Distinct topics of a post's hashtags, in hashtag order. */
const topicsForTags = (tags = []) => {
  const out = [];
  for (const tag of tags) {
    const topic = topicForTag(tag);
    if (topic && !out.includes(topic)) out.push(topic);
  }
  return out;
};

/** Hashtags that carry interest (normalized, deduplicated). */
const usefulTags = (tags = []) => {
  const out = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (!tag || IGNORED_TAGS.has(tag) || isBrokenTag(tag)) continue;
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
};

const NAMED_TOPICS = TOPIC_RULES.map((r) => r.topic);

module.exports = {
  topicForTag,
  topicsForTags,
  usefulTags,
  normalizeTag,
  NAMED_TOPICS,
};
