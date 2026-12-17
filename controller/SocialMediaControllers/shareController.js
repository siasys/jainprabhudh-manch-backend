// ✅ NEW (Share module): Public share page + link preview (OG meta) APIs
// postController.js ko touch nahi kiya — share ka saara logic yahan hai.
//
// APIs:
//   GET /api/share/post/:postId  → shared post page (guest = preview, logged in = full)
//   GET /api/share/meta/:postId  → WhatsApp/Facebook link preview ke liye title/description/image
//
// Share count ke liye existing API hi use hoti hai: POST /api/posts/:postId/share

const mongoose = require("mongoose");
const asyncHandler = require("express-async-handler");
const Post = require("../../model/SocialMediaModels/postModel");

const WEB_APP_URL = (process.env.WEB_APP_URL || "https://jaintva.com").replace(
  /\/+$/,
  "",
);
const DEFAULT_SHARE_IMAGE =
  process.env.SHARE_DEFAULT_IMAGE || `${WEB_APP_URL}/og-default.png`;

// Guest (bina login) ko kitne comments dikhane hain
const GUEST_COMMENT_LIMIT = 3;

// isPrivate: agar userModel me private account ka field hai to use hoga,
// nahi hai to undefined rahega aur koi asar nahi padega.
const USER_FIELDS =
  "firstName lastName fullName profilePicture accountType accountStatus businessName sadhuName tirthName isPrivate username jainAadharStatus";
const COMMENT_USER_FIELDS =
  "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus";

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
const getDisplayName = (u) => {
  if (!u) return "User";
  if (u.accountType === "business")
    return u.businessName || u.fullName || "User";
  if (u.accountType === "sadhu") return u.sadhuName || u.fullName || "User";
  if (u.accountType === "tirth") return u.tirthName || u.fullName || "User";
  return u.fullName || "User";
};

const isReel = (post) => post?.media?.[0]?.type === "video";

// Web + app pehle se /post/:id use karte hain (PostDetails route, "App me Kholo" intent link)
const buildShareUrl = (post) => `${WEB_APP_URL}/post/${post._id}`;

// Sangh / Panch post ho to Sangh ka naam-photo, warna user ka
const buildAuthor = (post) => {
  const isSanghPost = post.type === "sangh" || post.type === "panch";
  const sangh = post.sanghId?.name
    ? post.sanghId
    : post.panchId?.name
      ? post.panchId
      : null;

  if (isSanghPost && sangh) {
    return {
      _id: sangh._id,
      name: sangh.name,
      profilePicture: sangh.sanghImage || null,
      accountType: post.type,
      isSangh: true,
    };
  }

  return {
    _id: post.user?._id,
    name: getDisplayName(post.user),
    profilePicture: post.user?.profilePicture || null,
    username: post.user?.username || null,
    jainAadharStatus: post.user?.jainAadharStatus || null,
    accountType: post.user?.accountType || "user",
    isSangh: false,
  };
};

// Poll: sirf counts bhejo, kisne vote kiya (user IDs) public nahi
const buildPoll = (post) => {
  if (post.postType !== "poll") return null;

  const votes = post.pollVotes || {};
  const counts = (post.pollOptions || []).map((_, i) => {
    const arr = votes[i] ?? votes[String(i)];
    return Array.isArray(arr) ? arr.length : 0;
  });
  const totalVotes = counts.reduce((sum, n) => sum + n, 0);

  return {
    question: post.pollQuestion || "",
    duration: post.pollDuration || null,
    totalVotes,
    options: (post.pollOptions || []).map((option, i) => ({
      option,
      votes: counts[i],
      percentage:
        totalVotes > 0 ? Math.round((counts[i] / totalVotes) * 100) : 0,
    })),
  };
};

const cleanText = (str = "", max = 160) => {
  const s = String(str).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

// Post load + visibility checks
// status: "ok" | "private" | "not_found"
const loadShareablePost = async (postId, { withComments = false } = {}) => {
  if (!mongoose.Types.ObjectId.isValid(postId)) return { status: "not_found" };

  let query = Post.findById(postId)
    .populate("user", USER_FIELDS)
    .populate("sanghId", "name sanghImage")
    .populate("panchId", "name sanghImage");

  if (withComments) {
    query = query.populate("comments.user", COMMENT_USER_FIELDS);
  } else {
    query = query.select("-comments -likes -votedUsers");
  }

  // Note: scheduled (future) posts postModel ke pre-find hook se already hide ho jaati hain
  const post = await query.lean();

  if (!post || !post.user) return { status: "not_found" };
  if (post.isHidden === true) return { status: "not_found" };
  if (post.user.accountStatus === "deactivated") return { status: "not_found" };
  if (post.user.isPrivate === true) return { status: "private", post };

  return { status: "ok", post };
};

// ─────────────────────────────────────────────
// GET /api/share/post/:postId   (optionalAuth)
// ─────────────────────────────────────────────
const getPublicPost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const viewer = req.viewer || null;
  const isLoggedIn = !!viewer;

  const { status, post } = await loadShareablePost(postId, {
    withComments: true,
  });

  if (status === "not_found") {
    return res.status(404).json({
      success: false,
      status: "not_found",
      message: "Post not found or no longer available",
    });
  }

  if (status === "private") {
    const author = buildAuthor(post);
    return res.status(200).json({
      success: true,
      data: {
        status: "private",
        shareUrl: buildShareUrl(post),
        viewer: { isLoggedIn },
        author: { name: author.name, profilePicture: author.profilePicture },
      },
    });
  }

  // Visible comments only (admin ne hide/delete kiye wale nahi)
  const visibleComments = (post.comments || [])
    .filter((c) => !c.isHidden && !c.isDeleted)
    .sort((a, b) => {
      if (!!b.isPinned !== !!a.isPinned) return b.isPinned ? 1 : -1;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

  const commentsToSend = isLoggedIn
    ? visibleComments
    : visibleComments.slice(0, GUEST_COMMENT_LIMIT);

  const viewerId = viewer?._id?.toString();

  const isLiked = viewerId
    ? (post.likes || []).some((id) => id.toString() === viewerId)
    : false;

  const isSaved = viewerId
    ? (viewer.activity?.saved || []).some(
        (s) => s.postId?.toString() === postId.toString(),
      )
    : false;

  return res.status(200).json({
    success: true,
    data: {
      status: "ok",
      access: isLoggedIn ? "full" : "preview",
      shareUrl: buildShareUrl(post),
      viewer: { isLoggedIn, isLiked, isSaved },
      post: {
        _id: post._id,
        contentType: isReel(post) ? "reel" : "post",
        postType: post.postType,
        type: post.type || null,
        caption: post.caption || "",
        media: (post.media || []).map((m) => ({
          url: m.url,
          type: m.type,
          thumbnail: m.thumbnail || null,
        })),
        hashtags: post.hashtags || [],
        postLocation: post.postLocation?.name ? post.postLocation : null,
        poll: buildPoll(post),
        author: buildAuthor(post),
        likeCount: (post.likes || []).length,
        commentCount: visibleComments.length,
        shareCount: post.shareCount || 0,
        createdAt: post.createdAt,
        comments: commentsToSend.map((c) => ({
          _id: c._id,
          text: c.text,
          createdAt: c.createdAt,
          isPinned: !!c.isPinned,
          likeCount: (c.likes || []).length,
          replyCount: (c.replies || []).length,
          user: {
            _id: c.user?._id || null,
            name: getDisplayName(c.user),
            profilePicture: c.user?.profilePicture || null,
            username: c.user?.username || null,
            jainAadharStatus: c.user?.jainAadharStatus || null,
          },
        })),
        hasMoreComments: commentsToSend.length < visibleComments.length,
      },
    },
  });
});

// ─────────────────────────────────────────────
// GET /api/share/meta/:postId   (public, lightweight)
// Netlify Edge Function isko call karke OG tags banata hai
// ─────────────────────────────────────────────
const getShareMeta = asyncHandler(async (req, res) => {
  const { status, post } = await loadShareablePost(req.params.postId);

  // 5 min CDN/edge cache — har WhatsApp preview pe DB hit na ho
  res.set("Cache-Control", "public, max-age=300");

  if (status !== "ok") {
    return res.status(200).json({
      success: true,
      data: {
        restricted: true,
        title: "Jaintva",
        description: "Jaintva — the social platform for the Jain community.",
        image: DEFAULT_SHARE_IMAGE,
        url: WEB_APP_URL,
        type: "website",
        video: null,
      },
    });
  }

  const author = buildAuthor(post);
  const reel = isReel(post);
  const firstImage = (post.media || []).find((m) => m.type === "image")?.url;
  const videoThumb = (post.media || []).find(
    (m) => m.type === "video" && m.thumbnail,
  )?.thumbnail;

  let description = "";
  if (post.postType === "poll" && post.pollQuestion) {
    description = `📊 ${cleanText(post.pollQuestion, 150)}`;
  } else if (post.caption) {
    description = cleanText(post.caption, 160);
  } else {
    description = "See this post on Jaintva.";
  }

  return res.status(200).json({
    success: true,
    data: {
      restricted: false,
      title: reel
        ? `Reel by ${author.name} • Jaintva`
        : `${author.name} on Jaintva`,
      description,
      image:
        (reel ? videoThumb || firstImage : firstImage || videoThumb) ||
        author.profilePicture ||
        DEFAULT_SHARE_IMAGE,
      url: buildShareUrl(post),
      type: reel ? "video.other" : "article",
      video: reel ? post.media[0].url : null,
    },
  });
});

// ─────────────────────────────────────────────
// ✅ NEW (Share): "More from Jaintva" — shared post ke neeche aur posts/reels
// GET /api/share/post/:postId/more?exclude=id1,id2&limit=10   (optionalAuth)
//
// Logic:
//  1. Shared post reel hai → reels, warna normal posts (same type)
//  2. Pehle page par usi user ki 3 posts
//  3. Phir popular posts: pichle 30 din, score = likes + comments×2 + shares×3,
//     top 100 me se random (list 10 min cache me rehti hai)
//  4. Login wale ke liye popular khatam → nayi posts (latest)
//  5. Guest ko bhi login wale jitni (150) posts — scroll par login popup nahi (web)
//  6. Sirf public: private / band account / hidden / scheduled nahi
// ─────────────────────────────────────────────
const MORE_PAGE_SIZE = 10;
const MORE_GUEST_LIMIT = 12;
const MORE_MAX_TOTAL = 150; // login wale ke liye bhi ek hadd (bahut lamba scroll na ho)
const MORE_AUTHOR_COUNT = 3;
const MORE_POOL_SIZE = 100;
const MORE_POOL_DAYS = 30;
const MORE_POOL_MIN = 30; // 30 din me itni bhi na ho to saari posts me se
const MORE_POOL_TTL = 10 * 60 * 1000; // 10 min cache
const MORE_MAX_EXCLUDE = 200;

const morePoolCache = { reel: null, post: null }; // { at, ids }

const REEL_MATCH = { postType: "media", "media.0.type": "video" };
const moreTypeMatch = (reel) => (reel ? REEL_MATCH : { $nor: [REEL_MATCH] });

const arrSize = (field) => ({
  $cond: [{ $isArray: field }, { $size: field }, 0],
});

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// Popular posts ki IDs (score ke hisaab se top 100) — memory cache
const getPopularPool = async (reel) => {
  const key = reel ? "reel" : "post";
  const cached = morePoolCache[key];
  if (cached && Date.now() - cached.at < MORE_POOL_TTL) return cached.ids;

  const run = (since) =>
    Post.aggregate([
      {
        $match: {
          ...moreTypeMatch(reel),
          isHidden: { $ne: true },
          visibility: { $in: [null, "public"] }, // ✅ NEW: public only (shared cache)
          ...(since ? { createdAt: { $gte: since } } : {}),
        },
      },
      {
        $project: {
          createdAt: 1,
          score: {
            $add: [
              arrSize("$likes"),
              { $multiply: [arrSize("$comments"), 2] },
              {
                $multiply: [
                  {
                    $convert: {
                      input: "$shareCount",
                      to: "double",
                      onError: 0,
                      onNull: 0,
                    },
                  },
                  3,
                ],
              },
            ],
          },
        },
      },
      { $sort: { score: -1, createdAt: -1 } },
      { $limit: MORE_POOL_SIZE },
    ]);

  let rows = await run(
    new Date(Date.now() - MORE_POOL_DAYS * 24 * 60 * 60 * 1000),
  );
  if (rows.length < MORE_POOL_MIN) rows = await run(null);

  const ids = rows.map((r) => r._id.toString());
  morePoolCache[key] = { at: Date.now(), ids };
  return ids;
};

// Feed card ke liye halka data (likes/voters ki IDs nahi)
const buildMoreItem = (post, counts) => ({
  _id: post._id,
  contentType: isReel(post) ? "reel" : "post",
  postType: post.postType,
  type: post.type || null,
  caption: cleanText(post.caption || "", 500),
  media: (post.media || []).slice(0, 1).map((m) => ({
    url: m.url,
    type: m.type,
    thumbnail: m.thumbnail || null,
  })),
  poll: buildPoll(post),
  author: buildAuthor(post),
  likeCount: counts?.likeCount || 0,
  commentCount: counts?.commentCount || 0,
  createdAt: post.createdAt,
});

// IDs → posts (same order), private / band / hidden / scheduled hata kar
const loadMoreItems = async (ids) => {
  if (!ids.length) return [];
  const objIds = ids.map((id) => new mongoose.Types.ObjectId(id));

  const [docs, counts] = await Promise.all([
    // find() → postModel ka pre-find hook scheduled posts hata deta hai
    Post.find({ _id: { $in: objIds } })
      .select("-comments -likes -votedUsers")
      .populate("user", USER_FIELDS)
      .populate("sanghId", "name sanghImage")
      .populate("panchId", "name sanghImage")
      .lean(),
    Post.aggregate([
      { $match: { _id: { $in: objIds } } },
      {
        $project: {
          likeCount: arrSize("$likes"),
          commentCount: arrSize("$comments"),
        },
      },
    ]),
  ]);

  const countMap = new Map(counts.map((c) => [c._id.toString(), c]));
  const byId = new Map();
  docs.forEach((p) => {
    if (!p || !p.user) return;
    if (p.isHidden === true) return;
    if (p.user.accountStatus === "deactivated") return;
    if (p.user.isPrivate === true) return;
    byId.set(p._id.toString(), p);
  });

  return ids
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((p) => buildMoreItem(p, countMap.get(p._id.toString())));
};

// Login user ke liye poora post (feed jaisa) — web par asli PostCard
// (like / comment / share / save wahi se) dikhta hai
const loadFullPosts = async (ids) => {
  if (!ids.length) return [];
  const objIds = ids.map((id) => new mongoose.Types.ObjectId(id));

  const docs = await Post.find({ _id: { $in: objIds } })
    .select("-votedUsers")
    .populate("user", USER_FIELDS)
    .populate("sanghId", "name sanghImage")
    .populate("panchId", "name sanghImage")
    // strictPopulate:false → schema me field na ho to error nahi
    .populate({
      path: "collaborators.user",
      select: COMMENT_USER_FIELDS,
      strictPopulate: false,
    })
    .populate({
      path: "taggedUsers",
      select: COMMENT_USER_FIELDS,
      strictPopulate: false,
    })
    .lean();

  const byId = new Map();
  docs.forEach((p) => {
    if (!p || !p.user) return;
    if (p.isHidden === true) return;
    if (p.user.accountStatus === "deactivated") return;
    if (p.user.isPrivate === true) return;
    // Comments ka poora data nahi — sirf IDs (card par sirf ginti dikhti hai)
    p.comments = (p.comments || [])
      .filter((c) => c && !c.isHidden && !c.isDeleted)
      .map((c) => c._id);
    byId.set(p._id.toString(), p);
  });

  return ids.map((id) => byId.get(id)).filter(Boolean);
};

const getMorePosts = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(postId)) {
    return res
      .status(404)
      .json({ success: false, status: "not_found", message: "Post not found" });
  }

  const isLoggedIn = !!req.viewer;

  const limit = Math.min(
    Math.max(parseInt(req.query.limit, 10) || MORE_PAGE_SIZE, 1),
    20,
  );

  // Jo posts dikh chuki hain (web bhejta hai) — dobara nahi aayengi
  const exclude = new Set(
    String(req.query.exclude || "")
      .split(",")
      .map((s) => s.trim())
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .slice(0, MORE_MAX_EXCLUDE),
  );
  exclude.delete(postId.toString());
  const shownCount = exclude.size;
  exclude.add(postId.toString());

  // ✅ CHANGE: guest ki 12 wali hadd hata di — dono ke liye MORE_MAX_TOTAL
  const maxTotal = MORE_MAX_TOTAL;
  if (shownCount >= maxTotal) {
    return res.status(200).json({
      success: true,
      data: { posts: [], hasMore: false, loginRequired: false },
    });
  }
  const pageSize = Math.min(limit, maxTotal - shownCount);

  const base = await Post.findById(postId).select("user postType media").lean();
  if (!base) {
    return res
      .status(404)
      .json({ success: false, status: "not_found", message: "Post not found" });
  }
  const reel = isReel(base);
  const want = pageSize * 2; // kuch posts filter me hat sakti hain, isliye zyada

  const candidates = [];
  const pushIds = (ids) => {
    for (const id of ids) {
      if (candidates.length >= want) break;
      if (!exclude.has(id) && !candidates.includes(id)) candidates.push(id);
    }
  };
  const notIn = () =>
    [...exclude, ...candidates].map((id) => new mongoose.Types.ObjectId(id));

  // 1) Pehle page par usi user ki posts
  if (shownCount === 0 && base.user) {
    const authorPosts = await Post.find({
      user: base.user,
      _id: { $nin: notIn() },
      ...moreTypeMatch(reel),
    })
      .sort({ createdAt: -1 })
      .limit(MORE_AUTHOR_COUNT)
      .select("_id")
      .lean();
    pushIds(authorPosts.map((p) => p._id.toString()));
  }

  // 2) Popular posts (random order)
  const pool = await getPopularPool(reel);
  pushIds(shuffle(pool));

  // 3) Popular khatam → latest posts (✅ ab guest ke liye bhi, taaki scroll na ruke)
  if (candidates.length < want) {
    const recent = await Post.find({
      _id: { $nin: notIn() },
      ...moreTypeMatch(reel),
    })
      .sort({ createdAt: -1 })
      .limit(want - candidates.length)
      .select("_id")
      .lean();
    pushIds(recent.map((p) => p._id.toString()));
  }

  // Login → poora post (asli card), guest → halka preview
  const posts = (
    await (isLoggedIn ? loadFullPosts(candidates) : loadMoreItems(candidates))
  ).slice(0, pageSize);
  const total = shownCount + posts.length;

  return res.status(200).json({
    success: true,
    data: {
      posts,
      hasMore: posts.length > 0 && posts.length >= pageSize && total < maxTotal,
      loginRequired: false, // ✅ scroll par login nahi maangte
    },
  });
});

module.exports = {
  getPublicPost,
  getShareMeta,
  getMorePosts,
};
