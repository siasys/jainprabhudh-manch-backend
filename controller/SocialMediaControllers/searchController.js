// Explore search (Jaintva 2.2.0, plan items 6, 13, 14, 16, 24).
//
// GET /api/search?q=&type=all|users|posts|sangh|locations|jobs|tirths&page=&limit=&accountType=user|business|sadhu|tirth|people
// GET /api/search/location-posts?city=&page=&limit=
// 31 Dec (Explore place filters): type=users|jobs|tirths also take &city=,
// which keeps only rows at that place; the answer then carries `city`.
//
// Response shapes follow claude-apps -dev -processs/api-contract-2.2.0.md.
// Text is matched with an escaped, case-insensitive "contains" regex, which
// also covers "starts with" and "ends with"; rows that start with the text are
// shown first inside a page. Only public posts are returned.

const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Post = require("../../model/SocialMediaModels/postModel");
const User = require("../../model/UserRegistrationModels/userModel");
const Block = require("../../model/Block User/Block");
const HierarchicalSangh = require("../../model/SanghModels/hierarchicalSanghModel");
const Rojgar = require("../../model/Rojgar Modal/RojgarModel");
const Tirth = require("../../model/TirthModels/tirthModel");
const { PUBLIC_MATCH } = require("../../utils/visibility");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
const {
  ALL_LIMIT,
  cleanQuery,
  buildContainsRegex,
  buildExactRegex,
  escapeRegex,
  parsePaging,
  normalizeType,
  sortByRank,
  pageResult,
} = require("../../utils/searchQuery");

// Same author fields as the feed, plus username + verified status (item 32).
const PEOPLE_FIELDS =
  "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus";

const USER_ROW_FIELDS =
  "_id firstName lastName fullName username profilePicture jainAadharStatus " +
  "location.city location.state accountType businessName tirthName sadhuName accountStatus";

const ACCOUNT_TYPES = ["user", "business", "sadhu", "tirth"];
// accountType=people -> everyone except business and tirth accounts (the
// Explore "People" chip). Before 2.2.7 the app filtered one page on the phone,
// so a page could come back empty while matching rows were on later pages.
const PEOPLE_TYPES = ["user", "sadhu"];

// Scheduled posts are hidden by the Post pre-find hook; aggregates skip hooks,
// so the same rule is written out for them.
const publishedNow = () => ({
  $or: [
    { scheduledAt: null },
    { scheduledAt: { $exists: false } },
    { scheduledAt: { $lte: new Date() } },
  ],
});

const blockedIdsFor = async (userId) => {
  if (!userId) return [];
  const rels = await Block.find({
    $or: [{ blocker: userId }, { blocked: userId }],
  })
    .select("blocker blocked")
    .lean();
  const me = String(userId);
  return rels
    .map((r) => (String(r.blocker) === me ? r.blocked : r.blocker))
    .filter(Boolean);
};

// ───────────────────────── place filter (31 Dec) ─────────────────────────
// One city / place name: whole-value match for city fields, and a whole-word
// match inside free-text places such as a job's "Pune, Maharashtra".
// Delimiters instead of \b so Hindi / Gujarati names match too.
const PLACE_EDGE = "[\\s,.;:/()|-]";
const placeMatchers = (city) => {
  const clean = cleanQuery(city);
  if (!clean) return null;
  return {
    exact: buildExactRegex(clean),
    word: new RegExp(`(^|${PLACE_EDGE})${escapeRegex(clean)}($|${PLACE_EDGE})`, "i"),
  };
};

// ───────────────────────── users ─────────────────────────
const searchUsersList = async ({ q, skip, limit, blocked, accountType, city }) => {
  const rx = buildContainsRegex(q);
  const filter = {
    accountStatus: { $nin: ["deactivated", "merged"] },
    _id: { $nin: blocked },
  };
  if (ACCOUNT_TYPES.includes(accountType)) filter.accountType = accountType;
  else if (accountType === "people") {
    // old accounts may have no accountType at all: they are people too
    filter.$and = [
      { $or: [{ accountType: { $in: PEOPLE_TYPES } }, { accountType: { $exists: false } }, { accountType: null }] },
    ];
  }
  const place = placeMatchers(city);
  if (place) {
    filter.$and = [
      ...(filter.$and || []),
      { $or: [{ "location.city": place.exact }, { "location.district": place.exact }] },
    ];
  }
  if (rx) {
    const handle = cleanQuery(q).replace(/^@+/, "");
    const handleRx = handle ? new RegExp(escapeRegex(handle), "i") : rx;
    filter.$or = [
      { fullName: rx },
      { firstName: rx },
      { lastName: rx },
      { username: handleRx },
      { businessName: rx },
      { sadhuName: rx },
      { tirthName: rx },
    ];
  }
  const rows = await User.find(filter)
    .select(USER_ROW_FIELDS)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit + 1)
    .lean();
  const { items, hasMore } = pageResult(rows, limit);
  const ranked = sortByRank(
    items,
    (u) => [u.fullName, u.firstName, u.lastName, u.username, u.businessName, u.sadhuName, u.tirthName],
    cleanQuery(q).replace(/^@+/, ""),
  );
  return {
    items: ranked.map((u) => {
      const { accountStatus, ...rest } = u;
      return {
        ...rest,
        profilePicture: u.profilePicture ? convertS3UrlToCDN(u.profilePicture) : u.profilePicture,
      };
    }),
    hasMore,
  };
};

// ───────────────────────── posts ─────────────────────────
const populatePosts = (query) =>
  query
    .populate("user", `${PEOPLE_FIELDS} accountStatus`)
    .populate("sanghId", "name sanghImage")
    .populate("collaborators.user", PEOPLE_FIELDS)
    .populate("taggedUsers", PEOPLE_FIELDS);

// 2.2.8 item 4: posts page by a cursor ("before" = createdAt_id of the last
// post the app has), so posts added while someone scrolls neither repeat nor
// push others out of view. `page` still works for older app versions.
const parsePostCursor = (raw) => {
  const s = String(raw || "").trim();
  const cut = s.lastIndexOf("_");
  if (cut < 1) return null;
  const at = new Date(s.slice(0, cut));
  const id = s.slice(cut + 1);
  if (Number.isNaN(at.getTime()) || !mongoose.Types.ObjectId.isValid(id)) return null;
  return { at, id: new mongoose.Types.ObjectId(id) };
};
const postCursorOf = (p) =>
  p && p.createdAt && p._id ? `${new Date(p.createdAt).toISOString()}_${p._id}` : null;
// before + mediaOnly, added to a post filter
const postPageExtras = (and, { cursor, mediaOnly }) => {
  if (cursor) {
    and.push({
      $or: [
        { createdAt: { $lt: cursor.at } },
        { createdAt: cursor.at, _id: { $lt: cursor.id } },
      ],
    });
  }
  // Explore grid: only posts with a photo / video (not donations), so a
  // page is never emptied by the app's own filter
  if (mediaOnly) and.push({ "media.0": { $exists: true }, postType: { $ne: "donation" } });
};

const fetchPosts = async (filter, { skip, limit, cursor }) => {
  const rows = await populatePosts(
    Post.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(cursor ? 0 : skip)
      .limit(limit + 1),
  ).lean();
  const { items, hasMore } = pageResult(rows, limit);
  return {
    items: items.filter((p) => p.user && p.user.accountStatus !== "deactivated"),
    hasMore,
    // from the last row read (before the filter above), so nothing is skipped
    nextCursor: hasMore ? postCursorOf(items[items.length - 1]) : null,
  };
};

const searchPostsList = async ({ q, skip, limit, blocked, cursor, mediaOnly }) => {
  const rx = buildContainsRegex(q);
  const and = [{ visibility: PUBLIC_MATCH }];
  if (blocked.length) and.push({ user: { $nin: blocked } });
  postPageExtras(and, { cursor, mediaOnly });
  if (rx) {
    const tag = cleanQuery(q).replace(/^#+/, "");
    const tagRx = tag ? new RegExp(escapeRegex(tag), "i") : rx;
    and.push({
      $or: [
        { caption: rx },
        { hashtags: tagRx },
        { "postLocation.name": rx },
        { "postLocation.city": rx },
      ],
    });
  }
  return fetchPosts({ $and: and }, { skip, limit, cursor });
};

// ───────────────────────── sanghs ─────────────────────────
// Current-year points (IST) from the score records, read only.
const yearlyScores = async (ids) => {
  if (!ids.length) return new Map();
  try {
    const SanghScore = require("../../model/ScoreModels/Sanghscoremodel");
    const year = String(new Date(Date.now() + 5.5 * 3600 * 1000).getUTCFullYear());
    const docs = await SanghScore.find({
      sanghId: { $in: ids },
      periodType: "yearly",
      periodKey: year,
    })
      .select("sanghId totalScore")
      .lean();
    return new Map(docs.map((d) => [String(d.sanghId), d.totalScore || 0]));
  } catch (err) {
    return new Map();
  }
};

const searchSanghsList = async ({ q, skip, limit }) => {
  const rx = buildContainsRegex(q);
  const filter = { status: { $ne: "inactive" } };
  if (rx) {
    filter.$or = [
      { name: rx },
      { "location.city": rx },
      { "location.state": rx },
      { "location.district": rx },
    ];
  }
  const rows = await HierarchicalSangh.find(filter)
    .select("name level sanghType location sanghImage coverImage parentSangh membersCount createdAt")
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit + 1)
    .lean();
  const { items, hasMore } = pageResult(rows, limit);
  const scores = await yearlyScores(items.map((s) => s._id));
  const ranked = sortByRank(
    items,
    (s) => [s.name, s.location?.city, s.location?.state],
    q,
  );
  return {
    items: ranked.map((s) => {
      const image = s.sanghImage ? convertS3UrlToCDN(s.sanghImage) : null;
      return {
        _id: s._id,
        name: s.name,
        level: s.level,
        sanghType: s.sanghType || "main",
        location: s.location || {},
        sanghImage: image,
        logo: image,
        coverImage: s.coverImage ? convertS3UrlToCDN(s.coverImage) : null,
        parentSangh: s.parentSangh || null,
        membersCount: s.membersCount || 0,
        score: scores.get(String(s._id)) || 0,
      };
    }),
    hasMore,
  };
};

// ───────────────────────── locations ─────────────────────────
const searchLocationsList = async ({ q, skip, limit }) => {
  const rx = buildContainsRegex(q);
  const match = {
    $and: [
      { visibility: PUBLIC_MATCH },
      publishedNow(),
      rx
        ? { $or: [{ "postLocation.city": rx }, { "postLocation.name": rx }] }
        : {
            $or: [
              { "postLocation.city": { $nin: [null, ""] } },
              { "postLocation.name": { $nin: [null, ""] } },
            ],
          },
    ],
  };
  const rows = await Post.aggregate([
    { $match: match },
    {
      $project: {
        city: "$postLocation.city",
        name: "$postLocation.name",
        state: "$postLocation.state",
        key: {
          $toLower: {
            $trim: {
              input: {
                $ifNull: [
                  {
                    $cond: [
                      { $gt: [{ $strLenCP: { $ifNull: ["$postLocation.city", ""] } }, 0] },
                      "$postLocation.city",
                      null,
                    ],
                  },
                  { $ifNull: ["$postLocation.name", ""] },
                ],
              },
            },
          },
        },
      },
    },
    { $match: { key: { $ne: "" } } },
    {
      $group: {
        _id: "$key",
        city: { $first: "$city" },
        name: { $first: "$name" },
        state: { $first: "$state" },
        count: { $sum: 1 },
      },
    },
    { $sort: { count: -1, _id: 1 } },
    { $skip: skip },
    { $limit: limit + 1 },
  ]);
  const { items, hasMore } = pageResult(rows, limit);
  const ranked = sortByRank(items, (l) => [l.city, l.name], q);
  return {
    items: ranked.map((l) => ({
      city: l.city || l.name || "",
      name: l.name || l.city || "",
      state: l.state || "",
      count: l.count,
    })),
    hasMore,
  };
};

// ───────────────────────── jobs ─────────────────────────
const searchJobsList = async ({ q, skip, limit, city }) => {
  const rx = buildContainsRegex(q);
  const filter = {};
  const place = placeMatchers(city);
  if (place) filter.location = place.word;
  if (rx) {
    filter.$or = [
      { jobName: rx },
      { companyName: rx },
      { location: rx },
      { jobType: rx },
    ];
  }
  const rows = await Rojgar.find(filter)
    .select(
      "jobName companyName location jobType salary experience education jobPost user expireDate appliedCount createdAt",
    )
    .populate("user", "fullName profilePicture username jainAadharStatus")
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit + 1)
    .lean();
  const { items, hasMore } = pageResult(rows, limit);
  const ranked = sortByRank(items, (j) => [j.jobName, j.companyName, j.location], q);
  return {
    items: ranked.map((j) => ({
      ...j,
      title: j.jobName || "",
      jobPost: Array.isArray(j.jobPost)
        ? j.jobPost.map((m) => ({ ...m, url: convertS3UrlToCDN(m.url) }))
        : [],
    })),
    hasMore,
  };
};

// ───────────────────────── tirths (stored Tirth places) ─────────────────────────
// Same rows as the Tirth list (GET /api/tirth/get): every Tirth that is not
// deleted, in the same card shape, so the Explore "Tirth" chip shows the
// stored Tirths and opens TirthFullProfile.
const searchTirthsList = async ({ q, skip, limit, city }) => {
  const rx = buildContainsRegex(q);
  const filter = { status: { $ne: "inactive" } };
  const place = placeMatchers(city);
  if (place) {
    filter.$and = [{ $or: [{ "address.city": place.exact }, { "address.district": place.exact }] }];
  }
  if (rx) {
    filter.$or = [
      { "basic.name": rx },
      { "basic.trust": rx },
      { "address.city": rx },
      { "address.district": rx },
      { "address.state": rx },
    ];
  }
  const rows = await Tirth.find(filter)
    .select("basic.name basic.trust basic.sect basic.type address.city address.district address.state address.country photos accOn applicationStatus createdAt")
    .sort({ "basic.name": 1, _id: 1 })
    .skip(skip)
    .limit(limit + 1)
    .lean();
  const { items, hasMore } = pageResult(rows, limit);
  const ranked = sortByRank(items, (t) => [t.basic?.name, t.address?.city, t.address?.state], q);
  return {
    items: ranked.map((t) => {
      const photo = Array.isArray(t.photos) && t.photos[0] ? convertS3UrlToCDN(t.photos[0]) : "";
      return {
        _id: t._id,
        name: t.basic?.name || "",
        trust: t.basic?.trust || "",
        sect: t.basic?.sect || "",
        type: t.basic?.type || "",
        city: t.address?.city || "",
        district: t.address?.district || "",
        state: t.address?.state || "",
        country: t.address?.country || "",
        photo,
        accOn: !!t.accOn,
        applicationStatus: t.applicationStatus,
      };
    }),
    hasMore,
  };
};

const RUNNERS = {
  users: { key: "users", run: searchUsersList },
  posts: { key: "posts", run: searchPostsList },
  sangh: { key: "sanghs", run: searchSanghsList },
  locations: { key: "locations", run: searchLocationsList },
  jobs: { key: "jobs", run: searchJobsList },
  tirths: { key: "tirths", run: searchTirthsList },
};

/** GET /api/search */
const search = asyncHandler(async (req, res) => {
  const type = normalizeType(req.query.type);
  const q = cleanQuery(req.query.q);
  const accountType = String(req.query.accountType || "").trim().toLowerCase();
  const city = cleanQuery(req.query.city); // 31 Dec: place filter
  const me = req.user?._id;
  const blocked = await blockedIdsFor(me);

  const out = {
    success: true,
    type,
    page: 1,
    hasMore: false,
    users: [],
    posts: [],
    sanghs: [],
    locations: [],
    jobs: [],
    tirths: [],
  };

  try {
    if (type === "all") {
      const { limit } = parsePaging(req.query, { defaultLimit: ALL_LIMIT, maxLimit: ALL_LIMIT });
      const results = await Promise.all(
        Object.entries(RUNNERS).map(async ([, r]) => {
          try {
            const { items } = await r.run({ q, skip: 0, limit, blocked, accountType });
            return [r.key, items];
          } catch (err) {
            console.error(`search(all) ${r.key} failed:`, err.message);
            return [r.key, []];
          }
        }),
      );
      results.forEach(([key, items]) => {
        out[key] = items;
      });
      return res.json(out);
    }

    const { page, limit, skip } = parsePaging(req.query);
    const runner = RUNNERS[type];
    const cursor = type === "posts" ? parsePostCursor(req.query.before) : null;
    const mediaOnly = type === "posts" && String(req.query.media || "") === "1";
    const { items, hasMore, nextCursor } = await runner.run({
      q,
      skip,
      limit,
      blocked,
      accountType,
      cursor,
      mediaOnly,
      city,
    });
    out.page = page;
    // the app checks this to know the server applied the place filter
    if (city && ["users", "jobs", "tirths"].includes(type)) out.city = city;
    out.hasMore = hasMore;
    out[runner.key] = items;
    if (type === "posts") out.nextCursor = nextCursor || null; // 2.2.8 item 4
    return res.json(out);
  } catch (err) {
    console.error("search failed:", err);
    return res.status(500).json({ success: false, message: "Search failed" });
  }
});

/** GET /api/search/location-posts?city= */
const locationPosts = asyncHandler(async (req, res) => {
  const city = cleanQuery(req.query.city || req.query.name);
  if (!city) {
    return res.status(400).json({ success: false, message: "city is required" });
  }
  const { page, limit, skip } = parsePaging(req.query);
  const rx = buildExactRegex(city);
  const blocked = await blockedIdsFor(req.user?._id);
  const and = [
    { visibility: PUBLIC_MATCH },
    { $or: [{ "postLocation.city": rx }, { "postLocation.name": rx }] },
  ];
  if (blocked.length) and.push({ user: { $nin: blocked } });
  const cursor = parsePostCursor(req.query.before); // 2.2.8 item 4
  postPageExtras(and, { cursor, mediaOnly: false });
  try {
    const { items, hasMore, nextCursor } = await fetchPosts({ $and: and }, { skip, limit, cursor });
    return res.json({ success: true, page, posts: items, hasMore, nextCursor });
  } catch (err) {
    console.error("location-posts failed:", err);
    return res.status(500).json({ success: false, message: "Could not load posts" });
  }
});

module.exports = {
  search,
  locationPosts,
  // exported for tests / reuse
  _internal: { blockedIdsFor, publishedNow, mongoose, parsePostCursor, postCursorOf },
};
