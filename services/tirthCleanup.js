/**
 * Everything that belongs to one Tirth, in one place.
 * Used by deleteTirth (tirthController) and by scripts/cleanupDeletedTirths.js.
 *
 * Kept on purpose:
 *  - Donation records (payments): they store the Tirth name, so donation
 *    history still reads after the Tirth is gone.
 *  - The users themselves: only the Tirth's entry in their tirthRoles goes.
 */
const mongoose = require("mongoose");

const loadTirthModel = (file) => require(`../model/TirthModels/${file}`);

/* [label, () => Model] — every collection whose rows carry this tirthId */
const linkedCollections = () => {
  const Bhojan = loadTirthModel("tirthBhojanModel");
  const Inventory = loadTirthModel("tirthInventoryModel");
  const Puja = loadTirthModel("tirthPujaModel");
  return [
    ["accounting", loadTirthModel("Tirthaccountingmodel")],
    ["announcements", loadTirthModel("tirthAnnouncementModel")],
    ["attendance", loadTirthModel("tirthAttendanceModel")],
    ["bhojanSettings", Bhojan.TirthBhojanSetting],
    ["bhojanMenus", Bhojan.TirthMenu],
    ["foodOrders", Bhojan.TirthFoodOrder],
    ["roomBookings", loadTirthModel("Tirthbookingmodel")],
    ["complaints", loadTirthModel("tirthComplaintModel")],
    ["employees", loadTirthModel("tirthEmployeeModel")],
    ["inventoryMovements", Inventory.TirthMovement],
    ["inventoryItems", Inventory.TirthItem],
    ["inventoryCategories", Inventory.TirthCategory],
    ["pujaBookings", Puja.TirthPujaBooking],
    ["pujaTypes", Puja.TirthPujaType],
    ["rooms", loadTirthModel("Tirthroommodel")],
    ["tirthPosts", loadTirthModel("tirthPostModel")],
  ];
};

const Post = () => require("../model/SocialMediaModels/postModel");
const Notification = () =>
  require("../model/SocialMediaModels/notificationModel");
const Report = () => require("../model/SocialMediaModels/Report");
const User = () => require("../model/UserRegistrationModels/userModel");

const toId = (v) => new mongoose.Types.ObjectId(String(v));

const mediaUrls = (media) =>
  (media || []).flatMap((m) =>
    m
      ? [m.url, m.thumbnail, m.small, m.medium, m.large, m.url720].filter(
          Boolean
        )
      : []
  );

/**
 * Picture / video links of this Tirth's data (to delete from storage after
 * the database rows are gone). Read BEFORE removing anything.
 */
async function collectTirthMedia(tirthId, tirthDoc) {
  const id = toId(tirthId);
  const urls = [...(tirthDoc?.photos || [])];
  const Ann = loadTirthModel("tirthAnnouncementModel");
  const Emp = loadTirthModel("tirthEmployeeModel");
  const TPost = loadTirthModel("tirthPostModel");
  const [anns, emps, tposts, posts] = await Promise.all([
    Ann.find({ tirthId: id }).select("image").lean(),
    Emp.find({ tirthId: id }).select("photo").lean(),
    TPost.find({ tirthId: id }).select("media").lean(),
    Post().find({ tirthId: id }).select("media").lean(),
  ]);
  anns.forEach((a) => a.image && urls.push(a.image));
  emps.forEach((e) => e.photo && urls.push(e.photo));
  tposts.forEach((p) => urls.push(...mediaUrls(p.media)));
  posts.forEach((p) => urls.push(...mediaUrls(p.media)));
  return [...new Set(urls.filter((u) => typeof u === "string" && u))];
}

/**
 * Counts what is linked to this Tirth (nothing is changed).
 */
async function countTirthData(tirthId) {
  const id = toId(tirthId);
  const out = {};
  for (const [label, Model] of linkedCollections()) {
    out[label] = await Model.countDocuments({ tirthId: id });
  }
  out.posts = await Post().countDocuments({ tirthId: id });
  out.notifications = await Notification().countDocuments({ tirthId: id });
  out.userRoles = await User().countDocuments({ "tirthRoles.tirthId": id });
  return out;
}

/**
 * Removes every row linked to this Tirth, but NOT the Tirth itself.
 * Throws on the first failure: run it again to finish (each step only
 * removes what is still there, so a second run is safe).
 */
async function removeTirthData(tirthId) {
  const id = toId(tirthId);
  const removed = {};

  // posts on the main feed that belong to the Tirth: also their reports,
  // notifications, and the post count / list of the person who posted
  const posts = await Post().find({ tirthId: id }).select("_id user").lean();
  const TPost = loadTirthModel("tirthPostModel");
  const tposts = await TPost.find({ tirthId: id }).select("_id").lean();
  const postIds = posts.map((p) => p._id);
  const anyPostIds = [...postIds, ...tposts.map((p) => p._id)];

  if (anyPostIds.length) {
    await Report().deleteMany({ postId: { $in: anyPostIds } });
  }
  const notif = await Notification().deleteMany({
    $or: [
      { tirthId: id },
      ...(postIds.length ? [{ postId: { $in: postIds } }] : []),
    ],
  });
  removed.notifications = notif?.deletedCount ?? 0;

  if (postIds.length) {
    const perUser = {};
    posts.forEach((p) => {
      if (!p.user) return;
      const k = String(p.user);
      (perUser[k] = perUser[k] || []).push(p._id);
    });
    for (const [userId, ids] of Object.entries(perUser)) {
      // only what is still in the list is counted down (safe to run again)
      const u = await User().findById(userId).select("posts").lean();
      const still = (u?.posts || []).filter((x) =>
        ids.some((i) => String(i) === String(x))
      ).length;
      await User().updateOne(
        { _id: userId },
        {
          $pull: { posts: { $in: ids } },
          ...(still ? { $inc: { postCount: -still } } : {}),
        }
      );
    }
    const r = await Post().deleteMany({ _id: { $in: postIds } });
    removed.posts = r?.deletedCount ?? 0;
  } else {
    removed.posts = 0;
  }

  for (const [label, Model] of linkedCollections()) {
    const r = await Model.deleteMany({ tirthId: id });
    removed[label] = r?.deletedCount ?? 0;
  }
  return removed;
}

/** Takes this Tirth out of every user's tirthRoles (the users stay) */
async function removeTirthRoles(tirthId) {
  const id = toId(tirthId);
  const r = await User().updateMany(
    { "tirthRoles.tirthId": id },
    { $pull: { tirthRoles: { tirthId: id } } }
  );
  return r?.modifiedCount ?? r?.nModified ?? 0;
}

module.exports = {
  linkedCollections,
  collectTirthMedia,
  countTirthData,
  removeTirthData,
  removeTirthRoles,
};
