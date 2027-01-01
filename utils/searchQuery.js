// Pure helpers for GET /api/search (plan items 6, 13, 14, 16, 24).
// No database here, so they can be tested with node:test.

const SEARCH_TYPES = ["all", "users", "posts", "sangh", "locations", "jobs", "tirths"];
const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 30;
const ALL_LIMIT = 8; // per list when type=all
const MAX_QUERY_LEN = 60;

/** Escapes every regex special character so user text is matched literally. */
const escapeRegex = (text) =>
  String(text ?? "").replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

/** Trims, collapses spaces, cuts very long input. */
const cleanQuery = (q) =>
  String(q ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_LEN);

/**
 * Case-insensitive "contains" regex. "contains" also covers "starts with"
 * and "ends with". Returns null for an empty query.
 */
const buildContainsRegex = (q) => {
  const clean = cleanQuery(q);
  if (!clean) return null;
  return new RegExp(escapeRegex(clean), "i");
};

/** Case-insensitive whole-value regex (e.g. one city name). */
const buildExactRegex = (q) => {
  const clean = cleanQuery(q);
  if (!clean) return null;
  return new RegExp(`^${escapeRegex(clean)}$`, "i");
};

/** Reads page/limit from the query string with safe bounds. */
const parsePaging = (query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) => {
  let page = parseInt(query.page, 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  if (page > 1000) page = 1000;
  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit < 1) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;
  return { page, limit, skip: (page - 1) * limit };
};

const normalizeType = (type) => {
  const t = String(type || "all").trim().toLowerCase();
  if (t === "sanghs") return "sangh";
  if (t === "location") return "locations";
  if (t === "job") return "jobs";
  if (t === "user" || t === "people") return "users";
  if (t === "post") return "posts";
  if (t === "tirth") return "tirths";
  return SEARCH_TYPES.includes(t) ? t : "all";
};

/**
 * How well a text matches: 0 = starts with, 1 = a word starts with,
 * 2 = contains (incl. ends with), 3 = no match. Used to order one page.
 */
const matchRank = (text, q) => {
  const t = String(text ?? "").toLowerCase();
  const s = cleanQuery(q).toLowerCase();
  if (!s || !t) return 3;
  if (t.startsWith(s)) return 0;
  if (t.split(/[\s\-_.()]+/).some((w) => w.startsWith(s))) return 1;
  if (t.includes(s)) return 2;
  return 3;
};

/** Best rank over several fields. */
const bestRank = (fields, q) =>
  fields.reduce((best, f) => Math.min(best, matchRank(f, q)), 3);

/** Stable sort of rows by rank (keeps newest-first order inside one rank). */
const sortByRank = (rows, fieldsOf, q) => {
  if (!cleanQuery(q)) return rows;
  return rows
    .map((row, i) => ({ row, i, r: bestRank(fieldsOf(row), q) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.row);
};

/** Slices one extra row off to know if there is another page. */
const pageResult = (rows, limit) => ({
  items: rows.slice(0, limit),
  hasMore: rows.length > limit,
});

module.exports = {
  SEARCH_TYPES,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  ALL_LIMIT,
  escapeRegex,
  cleanQuery,
  buildContainsRegex,
  buildExactRegex,
  parsePaging,
  normalizeType,
  matchRank,
  sortByRank,
  pageResult,
};
