// Post & story privacy ("visibility") for Jaintva.
//
// visibility values:
//   public         – everyone (default; old posts without the field are public)
//   followers      – only people who follow the owner
//   close_friends  – only people in the owner's User.closeFriends list
//   only           – only the users listed in allowedUsers
// The owner can always see their own content.
//
// Posts: every Post find query is filtered automatically (see the pre-find hook
// in postModel.js) using the viewer stored by `visibilityContext` middleware
// (AsyncLocalStorage). Requests without a viewer context (cron jobs, admin
// scripts, internal services) are NOT filtered, so nothing internal breaks.
//
// Stories: filtered per media item with `canViewStoryItem` in storyController.
// A story of a PRIVATE account is only for the owner and the followers the
// owner accepted; the item's own visibility can narrow that further, never
// widen it (2.2.8 item 17).

const { AsyncLocalStorage } = require("async_hooks");
const mongoose = require("mongoose");

const VISIBILITY_VALUES = ["public", "followers", "close_friends", "only"];
const PUBLIC_MATCH = { $in: [null, "public"] }; // null also matches a missing field

const als = new AsyncLocalStorage();

// Friendship rows that are a real (accepted) follow. "pending" is a request a
// private account has not accepted yet; "unfollow" is an old leftover value.
// Old rows saved with the schema default "follow" count as accepted, like the
// app and the recommendation service already treat them.
const ACCEPTED_FOLLOW = { $nin: ["pending", "unfollow"] };

const toIdList = (raw) => {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = list.split(",");
    }
  }
  if (!Array.isArray(list)) return [];
  return [
    ...new Set(
      list
        .flat()
        .map((v) => (v && typeof v === "object" ? v._id || v.id : v))
        .map((v) => String(v || "").trim())
        .filter((v) => mongoose.Types.ObjectId.isValid(v)),
    ),
  ].map((v) => new mongoose.Types.ObjectId(v));
};

/** Reads `visibility` + `allowedUsers` from a request body (form-data or JSON). */
const parseVisibility = (body = {}) => {
  const raw = String(body.visibility || "public").trim().toLowerCase();
  const visibility = VISIBILITY_VALUES.includes(raw) ? raw : "public";
  const allowedUsers = visibility === "only" ? toIdList(body.allowedUsers) : [];
  // "only" with nobody selected would hide the post from everyone but the owner
  return { visibility, allowedUsers };
};

/**
 * Loads what we need to know about a viewer: who they follow, and which owners
 * have put them in their close-friends list. Cached for the request.
 */
const loadViewerContext = async (viewerId) => {
  if (!viewerId) return { viewerId: null, following: [], closeFriendOf: [] };
  // Lazy requires avoid circular imports with the models.
  const Friendship = require("../model/SocialMediaModels/friendshipModel");
  const User = require("../model/UserRegistrationModels/userModel");
  const vid = new mongoose.Types.ObjectId(String(viewerId));
  const [follows, owners] = await Promise.all([
    // 2.2.8: only accepted follows. A pending request used to count, so it
    // opened "followers" posts and stories before the owner accepted it.
    Friendship.find({ follower: vid, followStatus: ACCEPTED_FOLLOW })
      .select("following")
      .lean(),
    User.find({ closeFriends: vid }).select("_id").lean(),
  ]);
  return {
    viewerId: vid,
    following: follows.map((f) => f.following).filter(Boolean),
    closeFriendOf: owners.map((o) => o._id),
  };
};

/** Returns the viewer context for the current request (loads it once). */
const getRequestViewer = async () => {
  const store = als.getStore();
  if (!store) return undefined; // no request context → do not filter
  if (store.bypass) return undefined;
  if (!store.ctxPromise) store.ctxPromise = loadViewerContext(store.viewerId);
  return store.ctxPromise;
};

/** Mongo condition that keeps only posts the viewer may see (field = owner field). */
const postVisibilityFilter = (ctx, ownerField = "user") => {
  const or = [{ visibility: PUBLIC_MATCH }];
  if (ctx?.viewerId) {
    or.push({ [ownerField]: ctx.viewerId });
    if (ctx.following.length) {
      or.push({ visibility: "followers", [ownerField]: { $in: ctx.following } });
    }
    if (ctx.closeFriendOf.length) {
      or.push({
        visibility: "close_friends",
        [ownerField]: { $in: ctx.closeFriendOf },
      });
    }
    or.push({ visibility: "only", allowedUsers: ctx.viewerId });
    // 2.2.8 item 12: an invited (or accepted) collaborator can open the
    // post or mini from the invite, whoever else it is limited to
    or.push({
      collaborators: {
        $elemMatch: { user: ctx.viewerId, status: { $in: ["pending", "accepted"] } },
      },
    });
  }
  return { $or: or };
};

/** In-memory check for one item (story media, post object). */
const canViewItem = (item, ownerId, ctx) => {
  const vis = item?.visibility || "public";
  if (vis === "public") return true;
  const viewer = ctx?.viewerId ? String(ctx.viewerId) : null;
  if (!viewer) return false;
  const owner = String(ownerId?._id || ownerId || "");
  if (owner === viewer) return true;
  if (vis === "followers") return ctx.following.some((id) => String(id) === owner);
  if (vis === "close_friends") {
    return ctx.closeFriendOf.some((id) => String(id) === owner);
  }
  if (vis === "only") {
    return (item.allowedUsers || []).some(
      (id) => String(id?._id || id) === viewer,
    );
  }
  return true;
};

/** String ids of the given accounts whose profile is private. */
const loadPrivateOwnerIds = async (ownerIds) => {
  const ids = [
    ...new Set(
      (ownerIds || [])
        .map((v) => String(v?._id || v || ""))
        .filter((v) => mongoose.Types.ObjectId.isValid(v)),
    ),
  ];
  if (!ids.length) return new Set();
  const User = require("../model/UserRegistrationModels/userModel");
  const rows = await User.find({ _id: { $in: ids }, privacy: "private" })
    .select("_id")
    .lean();
  return new Set(rows.map((r) => String(r._id)));
};

/**
 * One story item. `story` is the Story (userId may be populated),
 * `privateOwners` a Set from loadPrivateOwnerIds. A Sangh story speaks for
 * the Sangh, not for the member who posted it, so the member's own privacy
 * does not apply to it (its item visibility still does).
 */
const canViewStoryItem = (item, story, ctx, privateOwners) => {
  const owner = String(story?.userId?._id || story?.userId || "");
  const viewer = ctx?.viewerId ? String(ctx.viewerId) : null;
  if (viewer && owner && owner === viewer) return true;
  if (!story?.isSanghStory && privateOwners && privateOwners.has(owner)) {
    if (!viewer) return false;
    const accepted = (ctx.following || []).some((id) => String(id) === owner);
    if (!accepted) return false;
  }
  // 2.2.8 item 15: a reshared story item also needs the ORIGINAL owner's
  // audience (as it was when it was reshared): it can narrow who sees the
  // reshare, never widen it.
  const rf = item && item.resharedFrom;
  const origOwner = rf && rf.user ? String(rf.user._id || rf.user) : "";
  if (origOwner && viewer !== origOwner) {
    if (!viewer && (rf.ownerPrivate || (rf.visibility && rf.visibility !== "public"))) {
      return false;
    }
    if (rf.ownerPrivate) {
      const followsOrig = (ctx.following || []).some((id) => String(id) === origOwner);
      if (!followsOrig) return false;
    }
    const orig = { visibility: rf.visibility || "public", allowedUsers: rf.allowedUsers || [] };
    if (!canViewItem(orig, origOwner, ctx)) return false;
  }
  return canViewItem(item, owner, ctx);
};

/**
 * Express middleware: remembers the logged-in viewer for this request so the
 * Post model can filter by privacy. Use after authMiddleware / optionalAuth.
 */
const visibilityContext = (req, res, next) => {
  const viewerId = req.user?._id || req.viewer?._id || null;
  // Admins moderate everything, so they are never filtered.
  const bypass = ["admin", "superadmin"].includes(req.user?.role);
  als.run({ viewerId, ctxPromise: null, bypass }, () => next());
};

/** Run fn without privacy filtering (e.g. owner-only checks, admin work). */
const withoutVisibility = (fn) => {
  const store = als.getStore();
  if (!store) return fn();
  return als.run({ ...store, bypass: true }, fn);
};

module.exports = {
  VISIBILITY_VALUES,
  PUBLIC_MATCH,
  ACCEPTED_FOLLOW,
  loadPrivateOwnerIds,
  canViewStoryItem,
  parseVisibility,
  loadViewerContext,
  getRequestViewer,
  postVisibilityFilter,
  canViewItem,
  visibilityContext,
  withoutVisibility,
};
