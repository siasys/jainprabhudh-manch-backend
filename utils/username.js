// Usernames for Jaintva users (plan item 38).
//
// Rules (same as the app): lower-case, starts with a letter, then letters,
// digits and "-", 3 to 30 characters, no "--", does not end with "-".
// Some words are reserved.
//
// Everything here is pure (no database), so it can be tested without Mongo.
// Database checks are passed in as an `exists(name)` function.

const MIN_LEN = 3;
const MAX_LEN = 30;
// Fix round: "_" allowed (a space in a name becomes "_", e.g. "raj_jain")
const USERNAME_RE = /^[a-z][a-z0-9_-]*$/;

const RESERVED = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "jaintva",
  "jaintvaapp",
  "jaintva-app",
  "jaintva-official",
  "official",
  "support",
  "help",
  "helpdesk",
  "contact",
  "info",
  "team",
  "staff",
  "moderator",
  "mod",
  "security",
  "api",
  "app",
  "www",
  "mail",
  "email",
  "null",
  "undefined",
  "anonymous",
  "guest",
  "me",
  "settings",
  "profile",
  "login",
  "logout",
  "signup",
  "register",
  "search",
  "explore",
  "home",
  "share",
  "sangh",
  "panch",
  "foundation",
]);

/** Trims, lower-cases and removes a leading "@". Never throws. */
const normalizeUsername = (value) => {
  if (value === null || value === undefined) return "";
  return String(value)
    .trim()
    .replace(/^@+/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_"); // fix round: spaces -> "_"
};

/**
 * Checks a username against the rules.
 * @returns {{ valid: boolean, reason?: string, username: string }}
 */
const validateUsername = (value) => {
  const username = normalizeUsername(value);
  const fail = (reason) => ({ valid: false, reason, username });

  if (!username) return fail("Username is required");
  if (username.length < MIN_LEN)
    return fail(`Username must be at least ${MIN_LEN} characters`);
  if (username.length > MAX_LEN)
    return fail(`Username can be at most ${MAX_LEN} characters`);
  if (!/^[a-z]/.test(username))
    return fail("Username must start with a letter");
  if (!USERNAME_RE.test(username))
    return fail("Use only small letters, numbers, _ and -");
  if (username.includes("--")) return fail("Username cannot contain --");
  if (username.includes("__")) return fail("Username cannot contain __");
  if (username.endsWith("-") || username.endsWith("_"))
    return fail("Username cannot end with - or _");
  if (RESERVED.has(username)) return fail("This username is not allowed");
  return { valid: true, username };
};

const isReservedUsername = (value) => RESERVED.has(normalizeUsername(value));

/**
 * Makes a username base from a name: lower-case letters and digits only,
 * starting with a letter. Accepts a full name string, or several parts
 * (e.g. firstName, lastName). Names with no Latin letters (e.g. Hindi)
 * give "user".
 */
const baseFromName = (...parts) => {
  const raw = parts
    .flat()
    .filter((p) => p !== null && p !== undefined)
    .map((p) => String(p))
    .join(" ");
  let base = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // accents: "José" -> "jose"
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_") // fix round: "Raj Jain" -> "raj_jain"
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^[0-9_]+/, "") // must start with a letter
    .replace(/_+$/, "");
  if (!base) base = "user";
  if (base.length < MIN_LEN) base = `${base}jain`.slice(0, MAX_LEN);
  if (base.length < MIN_LEN) base = "user";
  // leave room for a number suffix (up to 6 digits)
  return base.slice(0, MAX_LEN - 6).replace(/_+$/, "");
};

/** The base used for a user document (business / sadhu / tirth names first). */
const baseForUser = (user = {}) => {
  const type = user.accountType;
  if (type === "business" && user.businessName) return baseFromName(user.businessName);
  if (type === "sadhu" && user.sadhuName) return baseFromName(user.sadhuName);
  if (type === "tirth" && user.tirthName) return baseFromName(user.tirthName);
  if (user.firstName || user.lastName) return baseFromName(user.firstName, user.lastName);
  if (user.fullName) return baseFromName(user.fullName);
  return baseFromName(user.businessName || user.sadhuName || user.tirthName || "");
};

/** base, base2, base3, ... (the number never makes it longer than 30). */
const candidateAt = (base, n) => {
  const b = normalizeUsername(base) || "user";
  if (n <= 1) return b.slice(0, MAX_LEN);
  const suffix = String(n);
  return b.slice(0, MAX_LEN - suffix.length) + suffix;
};

/**
 * Finds a free username: rajjain, rajjain2, rajjain3, ...
 * `exists(name)` may be sync or async and returns true when taken.
 * After `maxSequential` tries it uses random numbers so it always ends.
 */
const generateUniqueUsername = async (base, exists, opts = {}) => {
  const maxSequential = opts.maxSequential || 50;
  const random = opts.random || Math.random;
  const norm = normalizeUsername(base);
  const start = USERNAME_RE.test(norm) && norm.length >= MIN_LEN ? norm : baseFromName(base);
  const cleanBase =
    start.replace(/[-_]+$/, "").replace(/--+/g, "-").replace(/__+/g, "_") ||
    "user";

  for (let n = 1; n <= maxSequential; n += 1) {
    const name = candidateAt(cleanBase, n);
    if (!validateUsername(name).valid) continue;
    if (!(await exists(name))) return name;
  }
  for (let i = 0; i < 100; i += 1) {
    const n = 100 + Math.floor(random() * 900000);
    const name = candidateAt(cleanBase, n);
    if (!validateUsername(name).valid) continue;
    if (!(await exists(name))) return name;
  }
  throw new Error(`Could not find a free username for "${cleanBase}"`);
};

/**
 * Plans usernames for many users at once without database calls per user
 * (used by scripts/backfillUsernames.js).
 * @param users  [{ _id, firstName, lastName, fullName, accountType, ... }]
 * @param taken  iterable of usernames already used in the database
 * @returns [{ _id, username, base }]
 */
const planUsernames = (users, taken = []) => {
  const used = new Set([...taken].map(normalizeUsername).filter(Boolean));
  const nextNumber = new Map(); // base -> next n to try
  const plan = [];
  for (const user of users) {
    const base = baseForUser(user);
    let n = nextNumber.get(base) || 1;
    let name = candidateAt(base, n);
    while (used.has(name) || !validateUsername(name).valid) {
      n += 1;
      name = candidateAt(base, n);
      if (n > 10000000) throw new Error(`No free username for base ${base}`);
    }
    nextNumber.set(base, n + 1);
    used.add(name);
    plan.push({ _id: user._id, username: name, base });
  }
  return plan;
};

module.exports = {
  MIN_LEN,
  MAX_LEN,
  RESERVED,
  normalizeUsername,
  validateUsername,
  isReservedUsername,
  baseFromName,
  baseForUser,
  candidateAt,
  generateUniqueUsername,
  planUsernames,
};
