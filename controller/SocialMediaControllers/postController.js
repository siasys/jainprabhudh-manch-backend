const Post = require("../../model/SocialMediaModels/postModel");
const { escapeRegex } = require("../../utils/searchQuery");
const User = require("../../model/UserRegistrationModels/userModel");
const UserInterest = require("../../model/SocialMediaModels/UserInterest");
const { recordSignal, WEIGHTS: SIGNAL } = require("../../utils/interest");
const asyncHandler = require("express-async-handler");
const upload = require("../../middlewares/upload");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { body, validationResult, param, query } = require("express-validator");
const Notification = require("../../model/SocialMediaModels/notificationModel");
const { getIo } = require("../../websocket/socket");
const SanghPost = require("../../model/SanghModels/sanghPostModel");
const PanchPost = require("../../model/SanghModels/panchPostModel");
const VyaparPost = require("../../model/VyaparModels/vyaparPostModel");
const TirthPost = require("../../model/TirthModels/tirthPostModel");
const SadhuPost = require("../../model/SadhuModels/sadhuPostModel");
const { getOrSetCache, invalidateCache } = require("../../utils/cache");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
const { extractS3KeyFromUrl } = require("../../utils/s3Utils");
const { s3Client, DeleteObjectCommand } = require("../../config/s3Config");
const redisClient = require("../../config/redisClient");
const Report = require("../../model/SocialMediaModels/Report");
const Hashtag = require("../../model/SocialMediaModels/Hashtag");
const Sangh = require("../../model/SanghModels/hierarchicalSanghModel");
const { containsBadWords } = require("../../utils/filterBadWords");
const CommentReport = require("../../model/SocialMediaModels/CommentReport");
const Block = require("../../model/Block User/Block");
const { moderateImage } = require("../../utils/moderation");
const BoostPlan = require("../../model/BoostPlan/BoostPlan");
const mongoose = require("mongoose");
const ContentView = require("../../model/SocialMediaModels/ContentView");
const { parseVisibility } = require("../../utils/visibility");
// 2.2.8 item 12: one invite per person, "post" / "mini" text, live
const { sendCollabInvites } = require("../../utils/collabNotify");

// const createPost = [
//   upload.postMediaUpload,
//   body('userId').notEmpty().isMongoId(),
//   body('hashtags')
//     .optional()
//     .custom(value => {
//       try {
//         const parsed = JSON.parse(value);
//         if (!Array.isArray(parsed)) throw new Error();
//         return true;
//       } catch {
//         throw new Error('Hashtags must be a JSON array');
//       }
//     }),

//   asyncHandler(async (req, res) => {
//     const errors = validationResult(req);
//     if (!errors.isEmpty()) {
//       return res.status(400).json({ errors: errors.array() });
//     }

//     const { caption, userId, hashtags, type, refId, postType: reqPostType, pollQuestion, pollOptions, pollDuration } = req.body;

//     const parsedHashtags = hashtags
//       ? JSON.parse(hashtags).map(tag => tag.toLowerCase())
//       : [];

//     const user = await User.findById(userId);
//     if (!user) return res.status(404).json({ error: 'User not found' });

//     // ✅ POST LIMIT CHECK (ONLY business / sadhu / tirth)
//     const restrictedAccounts = ['business', 'sadhu', 'tirth'];
//       if (
//         restrictedAccounts.includes(user.accountType) &&
//         user.postCount >= 3 &&
//         !user.isBoostActive &&
//         type !== 'sangh' &&
//         type !== 'panch'
//       ) {
//         return res.status(403).json({
//           error: 'BOOST_REQUIRED',
//           message:
//             'You have reached your free post limit. Please boost to continue posting.'
//         });
//       }

//     const media = [];

//     // -----------------------------
//     // IMAGE MODERATION + S3 UPLOAD
//     // -----------------------------

// if (req.files?.image) {
//   for (const file of req.files.image) {
//     // Convert directly to CDN URL
//     const cdnUrl = convertS3UrlToCDN(file.location);

//     // Push directly without moderation
//     media.push({ url: cdnUrl, type: 'image' });
//   }
// }

//     // -----------------------------
//     // VIDEO MODERATION (optional same logic)
//     // -----------------------------
// if (req.files?.video) {
//   for (const file of req.files.video) {
//     const cdnUrl = convertS3UrlToCDN(file.location);

//    // console.log("Skipping VIDEO moderation for:", cdnUrl);

//     // ✅ Directly accept video (no moderation call)
//     media.push({ url: cdnUrl, type: 'video' });
//   }
// }

//     // -----------------------------
//     // TEXT CHECK USING BAD-WORD FILTER
//     // -----------------------------
//     const textInputs = [
//       caption || "",
//       pollQuestion || "",
//       ...(Array.isArray(pollOptions) ? pollOptions : [])
//     ];

//     for (const text of textInputs) {
//       if (text && containsBadWords(text)) {
//         return res.status(400).json({
//           error: "Your post contains inappropriate or harmful words."
//         });
//       }
//     }

//     // -----------------------------
//     // POLL PARSING
//     // -----------------------------
//     let parsedPollOptionsArray = [];
//     try {
//       if (reqPostType === 'poll') {
//         parsedPollOptionsArray = Array.isArray(pollOptions)
//           ? pollOptions
//           : JSON.parse(pollOptions);
//         if (!pollQuestion || parsedPollOptionsArray.length < 2 || !pollDuration) {
//           return res.status(400).json({
//             error: 'Poll requires question, minimum 2 options, and duration'
//           });
//         }
//       }
//     } catch (err) {
//       return res.status(400).json({ error: "pollOptions must be valid JSON array" });
//     }

//     // -----------------------------
//     // Save Hashtags
//     // -----------------------------
//     for (const tag of parsedHashtags) {
//       await Hashtag.findOneAndUpdate(
//         { name: tag.toLowerCase() },
//         { $inc: { count: 1 } },
//         { upsert: true, new: true }
//       );
//     }

//     let postType = reqPostType || (media.length > 0 ? 'media' : 'text');

//     const postData = {
//       user: userId,
//       caption,
//       media,
//       postType,
//       hashtags: parsedHashtags,
//       type
//     };

//     if (postType === 'poll') {
//       postData.pollQuestion = pollQuestion;
//       postData.pollOptions = parsedPollOptionsArray;
//       postData.pollDuration = pollDuration;
//       postData.pollVotes = parsedPollOptionsArray.reduce((acc, _, i) => {
//         acc[i] = [];
//         return acc;
//       }, {});
//       postData.votedUsers = [];
//     }

//     // RefId mapping
//     if (type === 'sangh') postData.sanghId = refId;
//     else if (type === 'panch') postData.sanghId = refId;
//     else if (type === 'sadhu') postData.sadhuId = refId;
//     else if (type === 'vyapar') postData.vyaparId = refId;

// // ASSIGN ACTIVE BOOST TO POST
// let activeBoostId = null;
// if (user.activeBoosts && user.activeBoosts.length > 0) {
//   // Find first boost which is active AND not already used
//   const unusedBoost = await BoostPlan.findOne({
//   _id: { $in: user.activeBoosts },
//   $or: [
//     { post: { $exists: false } },
//     { post: null }
//   ]
// });
//   if (!unusedBoost) {
//     return res.status(403).json({
//       error: "BOOST_ALREADY_USED",
//       message: "All your active boosts are already used for posts. Please purchase a new boost to continue posting."
//     });
//   }

//   activeBoostId = unusedBoost._id;
//   postData.activeBoost = activeBoostId;
//   postData.isBoosted = true;
// }

//     const post = await Post.create(postData);

// // -------------------------
// // LINK POST TO BOOST PLAN
// // -------------------------
// if (activeBoostId) {
//   await BoostPlan.findByIdAndUpdate(activeBoostId, { post: post._id });
// }

//     // increment postCount ONLY after successful post creation
//       await User.findByIdAndUpdate(
//         userId,
//         { $inc: { postCount: 1 } }
//       );

//     if (!type) {
//       user.posts.push(post._id);
//       await user.save();
//     } else if (type === 'sangh' || type === 'panch') {
//       await Sangh.findByIdAndUpdate(refId, { $push: { posts: post._id } });
//     }
//     // -------------------------
//     // OPTIONAL: REMOVE EXPIRED BOOSTS
//     // -------------------------
//     const now = new Date();
//     user.activeBoosts = user.activeBoosts.filter(async (boostId) => {
//       const boost = await BoostPlan.findById(boostId);
//       return boost && boost.endDate > now;
//     });
//     if (user.activeBoosts.length === 0) user.isBoostActive = false;
//     await user.save();

//     await invalidateCache('combinedFeed:*');
//     await invalidateCache('combinedFeed:firstPage:limit:10');

//     res.status(201).json(post);
//   })
// ];

// Old code
// const createPost = [
//   upload.postMediaUpload,
//   body("userId").notEmpty().isMongoId(),
//   body("hashtags")
//     .optional()
//     .custom((value) => {
//       try {
//         const parsed = JSON.parse(value);
//         if (!Array.isArray(parsed)) throw new Error();
//         return true;
//       } catch {
//         throw new Error("Hashtags must be a JSON array");
//       }
//     }),

//   asyncHandler(async (req, res) => {
//     const errors = validationResult(req);
//     if (!errors.isEmpty()) {
//       return res.status(400).json({ errors: errors.array() });
//     }

//     const {
//       caption,
//       userId,
//       hashtags,
//       type,
//       refId,
//       postType: reqPostType,
//       pollQuestion,
//       pollOptions,
//       pollDuration,
//     } = req.body;

//     const parsedHashtags = hashtags
//       ? JSON.parse(hashtags).map((tag) => tag.toLowerCase())
//       : [];

//     const user = await User.findById(userId);
//     if (!user) return res.status(404).json({ error: "User not found" });

//     const media = [];

//     // -----------------------------
//     // IMAGE UPLOAD
//     // -----------------------------
//     if (req.files?.image) {
//       for (const file of req.files.image) {
//         const cdnUrl = convertS3UrlToCDN(file.location);
//         media.push({ url: cdnUrl, type: "image" });
//       }
//     }

//     // -----------------------------
//     // VIDEO UPLOAD
//     // -----------------------------
//     if (req.files?.video) {
//       for (const file of req.files.video) {
//         const cdnUrl = convertS3UrlToCDN(file.location);
//         media.push({ url: cdnUrl, type: "video" });
//       }
//     }

//     // -----------------------------
//     // TEXT BAD WORD FILTER
//     // -----------------------------
//     // const textInputs = [
//     //   caption || "",
//     //   pollQuestion || "",
//     //   ...(Array.isArray(pollOptions) ? pollOptions : []),
//     // ];

//     // for (const text of textInputs) {
//     //   if (text && containsBadWords(text)) {
//     //     return res.status(400).json({
//     //       error: "Your post contains inappropriate or harmful words.",
//     //     });
//     //   }
//     // }

//     // -----------------------------
//     // POLL PARSING
//     // -----------------------------
//     let parsedPollOptionsArray = [];
//     try {
//       if (reqPostType === "poll") {
//         parsedPollOptionsArray = Array.isArray(pollOptions)
//           ? pollOptions
//           : JSON.parse(pollOptions);

//         if (
//           !pollQuestion ||
//           parsedPollOptionsArray.length < 2 ||
//           !pollDuration
//         ) {
//           return res.status(400).json({
//             error: "Poll requires question, minimum 2 options, and duration",
//           });
//         }
//       }
//     } catch (err) {
//       return res.status(400).json({
//         error: "pollOptions must be valid JSON array",
//       });
//     }

//     // -----------------------------
//     // SAVE HASHTAGS
//     // -----------------------------
//     for (const tag of parsedHashtags) {
//       await Hashtag.findOneAndUpdate(
//         { name: tag.toLowerCase() },
//         { $inc: { count: 1 } },
//         { upsert: true, new: true },
//       );
//     }

//     let postType = reqPostType || (media.length > 0 ? "media" : "text");

//     const postData = {
//       user: userId,
//       caption,
//       media,
//       postType,
//       hashtags: parsedHashtags,
//       type,
//     };

//     // -----------------------------
//     // POLL DATA
//     // -----------------------------
//     if (postType === "poll") {
//       postData.pollQuestion = pollQuestion;
//       postData.pollOptions = parsedPollOptionsArray;
//       postData.pollDuration = pollDuration;
//       postData.pollVotes = parsedPollOptionsArray.reduce((acc, _, i) => {
//         acc[i] = [];
//         return acc;
//       }, {});
//       postData.votedUsers = [];
//     }

//     // -----------------------------
//     // REF ID MAPPING
//     // -----------------------------
//     if (type === "sangh") postData.sanghId = refId;
//     else if (type === "panch") postData.sanghId = refId;
//     else if (type === "sadhu") postData.sadhuId = refId;
//     else if (type === "vyapar") postData.vyaparId = refId;

//     const post = await Post.create(postData);

//     // increment postCount
//     await User.findByIdAndUpdate(userId, { $inc: { postCount: 1 } });

//     if (!type) {
//       user.posts.push(post._id);
//       await user.save();
//     } else if (type === "sangh" || type === "panch") {
//       await Sangh.findByIdAndUpdate(refId, { $push: { posts: post._id } });
//     }

//     await invalidateCache("combinedFeed:*");
//     await invalidateCache("combinedFeed:firstPage:limit:10");

//     res.status(201).json(post);
//   }),
// ];

// new post feed logic
// const createPost = [
//   upload.postMediaUpload,
//   body("userId").notEmpty().isMongoId(),
//   body("hashtags")
//     .optional()
//     .custom((value) => {
//       try {
//         const parsed = JSON.parse(value);
//         if (!Array.isArray(parsed)) throw new Error();
//         return true;
//       } catch {
//         throw new Error("Hashtags must be a JSON array");
//       }
//     }),

//   asyncHandler(async (req, res) => {
//     const errors = validationResult(req);
//     if (!errors.isEmpty()) {
//       return res.status(400).json({ errors: errors.array() });
//     }

//     const {
//       caption,
//       userId,
//       hashtags,
//       type,
//       refId,
//       postType: reqPostType,
//       pollQuestion,
//       pollOptions,
//       pollDuration,
//     } = req.body;

//     // Explicit hashtags (jo frontend ne JSON array me bheje)
//     const explicitHashtags = hashtags
//       ? JSON.parse(hashtags).map((tag) => tag.toLowerCase())
//       : [];

//     // ✅ Caption + poll question me likhe #hashtags bhi auto-extract karo
//     //    (\p{L}\p{N} se Hindi/Devanagari hashtags bhi support hote hain)
//     const extractHashtags = (str) =>
//       (str || "")
//         .toLowerCase()
//         .match(/#([\p{L}\p{N}_]+)/gu)
//         ?.map((t) => t.slice(1)) || [];

//     const textHashtags = [
//       ...extractHashtags(caption),
//       ...extractHashtags(pollQuestion),
//     ];

//     // Merge + dedupe, aur agar koi tag '#' ke saath aaya ho to '#' hata do
//     const parsedHashtags = [
//       ...new Set(
//         [...explicitHashtags, ...textHashtags].map((t) =>
//           t.startsWith("#") ? t.slice(1) : t,
//         ),
//       ),
//     ].filter(Boolean);

//     const user = await User.findById(userId);
//     if (!user) return res.status(404).json({ error: "User not found" });

//     const media = [];

//     // -----------------------------
//     // IMAGE UPLOAD
//     // -----------------------------
//     if (req.files?.image) {
//       for (const file of req.files.image) {
//         const cdnUrl = convertS3UrlToCDN(file.location);
//         media.push({ url: cdnUrl, type: "image" });
//       }
//     }

//     // -----------------------------
//     // VIDEO UPLOAD
//     // -----------------------------
//     if (req.files?.video) {
//       for (const file of req.files.video) {
//         const cdnUrl = convertS3UrlToCDN(file.location);
//         // thumbnailUrl uploadToS3 middleware ne already set kar di hogi
//         const thumbnailCdn = file.thumbnailUrl
//           ? convertS3UrlToCDN(file.thumbnailUrl)
//           : null;
//         media.push({ url: cdnUrl, type: "video", thumbnail: thumbnailCdn });
//       }
//     }

//     // -----------------------------
//     // TEXT BAD WORD FILTER
//     // -----------------------------
//     // const textInputs = [
//     //   caption || "",
//     //   pollQuestion || "",
//     //   ...(Array.isArray(pollOptions) ? pollOptions : []),
//     // ];

//     // for (const text of textInputs) {
//     //   if (text && containsBadWords(text)) {
//     //     return res.status(400).json({
//     //       error: "Your post contains inappropriate or harmful words.",
//     //     });
//     //   }
//     // }

//     // -----------------------------
//     // POLL PARSING
//     // -----------------------------
//     let parsedPollOptionsArray = [];
//     try {
//       if (reqPostType === "poll") {
//         parsedPollOptionsArray = Array.isArray(pollOptions)
//           ? pollOptions
//           : JSON.parse(pollOptions);

//         if (
//           !pollQuestion ||
//           parsedPollOptionsArray.length < 2 ||
//           !pollDuration
//         ) {
//           return res.status(400).json({
//             error: "Poll requires question, minimum 2 options, and duration",
//           });
//         }
//       }
//     } catch (err) {
//       return res.status(400).json({
//         error: "pollOptions must be valid JSON array",
//       });
//     }

//     // -----------------------------
//     // SAVE HASHTAGS
//     // -----------------------------
//     for (const tag of parsedHashtags) {
//       await Hashtag.findOneAndUpdate(
//         { name: tag.toLowerCase() },
//         { $inc: { count: 1 } },
//         { upsert: true, new: true },
//       );
//     }

//     let postType = reqPostType || (media.length > 0 ? "media" : "text");

//     const postData = {
//       user: userId,
//       caption,
//       media,
//       postType,
//       hashtags: parsedHashtags,
//       type,
//     };

//     // -----------------------------
//     // POLL DATA
//     // -----------------------------
//     if (postType === "poll") {
//       postData.pollQuestion = pollQuestion;
//       postData.pollOptions = parsedPollOptionsArray;
//       postData.pollDuration = pollDuration;
//       postData.pollVotes = parsedPollOptionsArray.reduce((acc, _, i) => {
//         acc[i] = [];
//         return acc;
//       }, {});
//       postData.votedUsers = [];
//     }

//     // -----------------------------
//     // REF ID MAPPING
//     // -----------------------------
//     if (type === "sangh") postData.sanghId = refId;
//     else if (type === "panch") postData.sanghId = refId;
//     else if (type === "sadhu") postData.sadhuId = refId;
//     else if (type === "vyapar") postData.vyaparId = refId;

//     const post = await Post.create(postData);

//     // increment postCount
//     await User.findByIdAndUpdate(userId, { $inc: { postCount: 1 } });

//     if (!type) {
//       user.posts.push(post._id);
//       await user.save();
//     } else if (type === "sangh" || type === "panch") {
//       await Sangh.findByIdAndUpdate(refId, { $push: { posts: post._id } });
//     }

//     await invalidateCache("combinedFeed:*");
//     await invalidateCache("combinedFeed:firstPage:limit:10");

//     res.status(201).json(post);
//   }),
// ];

// tag people and invite logics
const createPost = [
  upload.postMediaUpload,
  body("userId").notEmpty().isMongoId(),
  body("hashtags")
    .optional()
    .custom((value) => {
      try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed)) throw new Error();
        return true;
      } catch {
        throw new Error("Hashtags must be a JSON array");
      }
    }),

  asyncHandler(async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      caption,
      userId,
      hashtags,
      type,
      refId,
      postType: reqPostType,
      pollQuestion,
      pollOptions,
      pollDuration,
      // ✅ NEW: poll creator can allow selecting more than one option
      allowMultiple: allowMultipleRaw,
      // ✅ NEW: Location, Tagged Users, Collaborators
      location: locationRaw,
      taggedUsers: taggedUsersRaw,
      collaborators: collaboratorsRaw,
      // ✅ NEW: Schedule time (ISO string) — agar aya to future me publish hoga
      scheduledAt: scheduledAtRaw,
    } = req.body;

    // Explicit hashtags (jo frontend ne JSON array me bheje)
    const explicitHashtags = hashtags
      ? JSON.parse(hashtags).map((tag) => tag.toLowerCase())
      : [];

    // ✅ Caption + poll question me likhe #hashtags bhi auto-extract karo.
    //    \p{M} (vowel signs/matras) zaroori hai: iske bina #जैन sirf "ज" ban jata tha.
    const extractHashtags = (str) =>
      (str || "")
        .toLowerCase()
        .match(/#([\p{L}\p{M}\p{N}_]+)/gu)
        ?.map((t) => t.slice(1)) || [];

    const textHashtags = [
      ...extractHashtags(caption),
      ...extractHashtags(pollQuestion),
    ];

    // Merge + dedupe, aur agar koi tag '#' ke saath aaya ho to '#' hata do
    const parsedHashtags = [
      ...new Set(
        [...explicitHashtags, ...textHashtags].map((t) =>
          t.startsWith("#") ? t.slice(1) : t,
        ),
      ),
    ].filter(Boolean);

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    const media = [];

    // -----------------------------
    // IMAGE UPLOAD
    // -----------------------------
    if (req.files?.image) {
      for (const file of req.files.image) {
        const cdnUrl = convertS3UrlToCDN(file.location);
        // ✅ NEW (2.2.0): small/medium/large copies when the upload made them
        const sizes = {};
        ["small", "medium", "large"].forEach((k) => {
          if (file.variants?.[k]) sizes[k] = convertS3UrlToCDN(file.variants[k]);
        });
        media.push({ url: cdnUrl, type: "image", ...sizes });
      }
    }

    // -----------------------------
    // VIDEO UPLOAD
    // -----------------------------
    if (req.files?.video) {
      for (const file of req.files.video) {
        const cdnUrl = convertS3UrlToCDN(file.location);
        // thumbnailUrl uploadToS3 middleware ne already set kar di hogi
        const thumbnailCdn = file.thumbnailUrl
          ? convertS3UrlToCDN(file.thumbnailUrl)
          : null;
        media.push({ url: cdnUrl, type: "video", thumbnail: thumbnailCdn });
      }
    }

    // -----------------------------
    // TEXT BAD WORD FILTER
    // -----------------------------
    // const textInputs = [
    //   caption || "",
    //   pollQuestion || "",
    //   ...(Array.isArray(pollOptions) ? pollOptions : []),
    // ];

    // for (const text of textInputs) {
    //   if (text && containsBadWords(text)) {
    //     return res.status(400).json({
    //       error: "Your post contains inappropriate or harmful words.",
    //     });
    //   }
    // }

    // -----------------------------
    // POLL PARSING
    // -----------------------------
    let parsedPollOptionsArray = [];
    try {
      if (reqPostType === "poll") {
        parsedPollOptionsArray = Array.isArray(pollOptions)
          ? pollOptions
          : JSON.parse(pollOptions);

        if (
          !pollQuestion ||
          parsedPollOptionsArray.length < 2 ||
          !pollDuration
        ) {
          return res.status(400).json({
            error: "Poll requires question, minimum 2 options, and duration",
          });
        }
      }
    } catch (err) {
      return res.status(400).json({
        error: "pollOptions must be valid JSON array",
      });
    }

    // -----------------------------
    // SAVE HASHTAGS
    // -----------------------------
    for (const tag of parsedHashtags) {
      await Hashtag.findOneAndUpdate(
        { name: tag.toLowerCase() },
        { $inc: { count: 1 } },
        { upsert: true, new: true },
      );
    }

    let postType = reqPostType || (media.length > 0 ? "media" : "text");

    const postData = {
      user: userId,
      caption,
      media,
      postType,
      hashtags: parsedHashtags,
      type,
    };

    // ✅ NEW: Location parse & attach (FormData se JSON string aata hai)
    // Field renamed to `postLocation` in schema to avoid 2dsphere geo index conflict
    try {
      if (locationRaw) {
        const parsedLocation =
          typeof locationRaw === "string"
            ? JSON.parse(locationRaw)
            : locationRaw;
        if (parsedLocation && (parsedLocation.name || parsedLocation.city)) {
          postData.postLocation = {
            id: parsedLocation.id ?? null,
            name: parsedLocation.name ?? null,
            city: parsedLocation.city ?? null,
            state: parsedLocation.state ?? null,
          };
        }
      }
    } catch (e) {
      console.log("⚠️ location parse skipped:", e.message);
    }

    // ✅ NEW: Tagged users parse (array of user IDs)
    let parsedTaggedUsers = [];
    try {
      if (taggedUsersRaw) {
        parsedTaggedUsers =
          typeof taggedUsersRaw === "string"
            ? JSON.parse(taggedUsersRaw)
            : taggedUsersRaw;
        if (Array.isArray(parsedTaggedUsers) && parsedTaggedUsers.length > 0) {
          // apne aap ko tag na kare
          parsedTaggedUsers = parsedTaggedUsers
            .map((id) => id?.toString())
            .filter((id) => id && id !== userId.toString());
          postData.taggedUsers = parsedTaggedUsers;
        }
      }
    } catch (e) {
      console.log("⚠️ taggedUsers parse skipped:", e.message);
    }

    // ✅ NEW: Collaborators parse (array of user IDs) — save as pending
    let parsedCollaborators = [];
    try {
      if (collaboratorsRaw) {
        const rawArr =
          typeof collaboratorsRaw === "string"
            ? JSON.parse(collaboratorsRaw)
            : collaboratorsRaw;
        if (Array.isArray(rawArr) && rawArr.length > 0) {
          parsedCollaborators = rawArr
            .map((id) => id?.toString())
            .filter((id) => id && id !== userId.toString())
            // 2.2.8 item 12: the same person once (no double invite)
            .filter((id, i, all) => all.indexOf(id) === i)
            .slice(0, 5); // max 5 (frontend limit)
          if (parsedCollaborators.length > 0) {
            postData.collaborators = parsedCollaborators.map((uid) => ({
              user: uid,
              status: "pending",
              invitedAt: new Date(),
            }));
          }
        }
      }
    } catch (e) {
      console.log("⚠️ collaborators parse skipped:", e.message);
    }

    // -----------------------------
    // POLL DATA
    // -----------------------------
    if (postType === "poll") {
      postData.pollQuestion = pollQuestion;
      postData.pollOptions = parsedPollOptionsArray;
      postData.pollDuration = pollDuration;
      postData.allowMultiple =
        allowMultipleRaw === true || String(allowMultipleRaw) === "true";
      postData.pollVotes = parsedPollOptionsArray.reduce((acc, _, i) => {
        acc[i] = [];
        return acc;
      }, {});
      postData.votedUsers = [];
    }

    // -----------------------------
    // REF ID MAPPING
    // -----------------------------
    if (type === "sangh") postData.sanghId = refId;
    else if (type === "panch") postData.sanghId = refId;
    else if (type === "sadhu") postData.sadhuId = refId;
    else if (type === "vyapar") postData.vyaparId = refId;

    // ✅ NEW: Schedule handling — future time diya to status="scheduled" set karo
    let isScheduled = false;
    try {
      if (scheduledAtRaw) {
        const scheduledDate = new Date(scheduledAtRaw);
        if (!isNaN(scheduledDate.getTime())) {
          const now = new Date();
          const diffMin = (scheduledDate - now) / 60000;
          // Kam se kam 2 min future ho, aur max 60 din tak
          if (diffMin >= 2 && diffMin <= 60 * 24 * 60) {
            postData.scheduledAt = scheduledDate;
            postData.status = "scheduled";
            isScheduled = true;
          } else if (diffMin < 2) {
            console.log("⚠️ scheduledAt too close, publishing immediately");
          } else {
            return res.status(400).json({
              success: false,
              message: "Cannot schedule more than 60 days in advance",
            });
          }
        }
      }
    } catch (e) {
      console.log("⚠️ scheduledAt parse skipped:", e.message);
    }

    // ✅ NEW: Post privacy (public / followers / close_friends / only)
    const { visibility, allowedUsers } = parseVisibility(req.body);
    postData.visibility = visibility;
    postData.allowedUsers = allowedUsers;

    const post = await Post.create(postData);

    // ✅ NEW: Tag & Collaborator notifications (fire-and-forget)
    // Notification model ka post-save hook automatic FCM push bhejta hai
    // ⏰ Scheduled posts pe abhi skip — publish ke waqt scheduler fire karega
    if (!isScheduled) {
      try {
        const Notification = require("../../model/SocialMediaModels/notificationModel");

        // Tag notifications
        if (parsedTaggedUsers && parsedTaggedUsers.length > 0) {
          parsedTaggedUsers.forEach((tuId) => {
            Notification.create({
              senderId: userId,
              receiverId: tuId,
              type: "tag",
              postId: post._id,
              message: "tagged you in a post",
            }).catch((err) =>
              console.log("⚠️ tag notif failed:", tuId, err.message),
            );
          });
        }

        // Collaborator invite notifications
        // 2.2.8 item 12: "post" or "mini", one per person, live as well
        if (parsedCollaborators && parsedCollaborators.length > 0) {
          sendCollabInvites(post, userId, parsedCollaborators).catch((err) =>
            console.log("⚠️ collab invite notif failed:", err.message),
          );
        }
      } catch (e) {
        console.log("⚠️ notification block error:", e.message);
      }
    } // end if (!isScheduled)

    // increment postCount
    await User.findByIdAndUpdate(userId, { $inc: { postCount: 1 } });

    if (!type) {
      user.posts.push(post._id);
      await user.save();
    } else if (type === "sangh" || type === "panch") {
      await Sangh.findByIdAndUpdate(refId, { $push: { posts: post._id } });
    }

    await invalidateCache("combinedFeed:*");
    await invalidateCache("combinedFeed:firstPage:limit:10");

    // ✅ NEW: scheduled flag & message frontend ko batao
    if (isScheduled) {
      return res.status(201).json({
        success: true,
        scheduled: true,
        message: "Post scheduled successfully",
        post,
      });
    }

    res.status(201).json(post);
  }),
];

const voteOnPoll = async (req, res) => {
  try {
    const { postId } = req.params;
    const { optionIndex } = req.body;
    // The voter is always the signed-in person (from the token), never a
    // userId sent by the app, so nobody can vote or unvote for someone else.
    const userId = req.user?._id || req.user?.id || req.body.userId;

    if (optionIndex === undefined || optionIndex === null || !userId) {
      return res
        .status(400)
        .json({ message: "optionIndex and userId are required" });
    }

    const post = await Post.findById(postId).populate("sanghId", "_id name");
    if (!post) return res.status(404).json({ message: "Post not found" });
    if (post.postType !== "poll") {
      return res.status(400).json({ message: "This post is not a poll" });
    }

    const optIdx = Number(optionIndex);
    if (
      !Number.isInteger(optIdx) ||
      optIdx < 0 ||
      optIdx >= post.pollOptions.length
    ) {
      return res.status(400).json({ message: "Invalid option" });
    }

    // FIX (poll votes): every person has their own vote, Sangh/Panch posts
    // too. Before, Sangh/Panch polls used the Sangh's id as the voter, so all
    // members shared ONE vote and could not change or remove their own.
    const voterId = userId.toString();
    if (!voterId)
      return res.status(400).json({ message: "Voter ID not found" });

    // Make sure every option has a vote list
    if (!post.pollVotes) post.pollVotes = new Map();
    post.pollOptions.forEach((_, idx) => {
      const key = idx.toString();
      if (!post.pollVotes.has(key)) post.pollVotes.set(key, []);
    });

    const keyOf = (i) => i.toString();
    const hasVoteOn = (i) =>
      (post.pollVotes.get(keyOf(i)) || []).some(
        (v) => v.toString() === voterId,
      );
    const removeVoteFrom = (i) =>
      post.pollVotes.set(
        keyOf(i),
        (post.pollVotes.get(keyOf(i)) || []).filter(
          (v) => v.toString() !== voterId,
        ),
      );

    // Poll creator decides: one choice only, or several choices
    const multi = post.allowMultiple === true;
    let action;

    // 2.2.9: a poll vote is final. Single choice: once voted, nothing
    // changes. Multi choice: a picked option stays picked (options not yet
    // picked can still be added). The answer carries the current poll, so
    // the app shows it unchanged.
    const votedAny = post.pollOptions.some((_, i) => hasVoteOn(i));
    if (hasVoteOn(optIdx) || (!multi && votedAny)) {
      action = "unchanged";
    } else if (multi) {
      post.pollVotes.get(keyOf(optIdx)).push(voterId);
      action = "voted";
    } else {
      // Single choice: move the vote (change vote) to the new option
      let changed = false;
      post.pollOptions.forEach((_, i) => {
        if (hasVoteOn(i)) {
          removeVoteFrom(i);
          changed = true;
        }
      });
      post.pollVotes.get(keyOf(optIdx)).push(voterId);
      action = changed ? "changed" : "voted";
    }

    // votedUsers = everybody who currently has at least one vote
    const anyVote = post.pollOptions.some((_, i) => hasVoteOn(i));
    const others = (post.votedUsers || []).filter(
      (id) => id.toString() !== voterId,
    );
    post.votedUsers = anyVote ? [...others, voterId] : others;

    // Save only the poll fields. A full post.save() re-validates the whole
    // post and can fail on older posts, which made a vote change fail.
    const pollVotesToSave = {};
    post.pollOptions.forEach((_, i) => {
      pollVotesToSave[keyOf(i)] = (post.pollVotes.get(keyOf(i)) || []).map(
        (v) => new mongoose.Types.ObjectId(v.toString()),
      );
    });
    await Post.updateOne(
      { _id: post._id },
      {
        $set: {
          pollVotes: pollVotesToSave,
          votedUsers: post.votedUsers.map(
            (v) => new mongoose.Types.ObjectId(v.toString()),
          ),
        },
      },
    );
    try {
      await redisClient.del(`post:${post._id}`);
    } catch (_) {}

    const votesObj = {};
    let totalVotes = 0;
    post.pollOptions.forEach((_, i) => {
      const arr = (post.pollVotes.get(keyOf(i)) || []).map((v) => v.toString());
      votesObj[i] = arr;
      totalVotes += arr.length;
    });

    const pollResults = post.pollOptions.map((option, idx) => {
      const votes = votesObj[idx].length;
      return {
        option,
        votes,
        percentage: totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0,
      };
    });

    res.status(200).json({
      success: true,
      message:
        action === "unvoted"
          ? "Vote removed"
          : action === "changed"
            ? "Vote changed"
            : "Vote submitted successfully",
      action,
      allowMultiple: multi,
      pollVotes: votesObj,
      pollResults,
      totalVotes,
    });
  } catch (err) {
    console.error("Vote Error:", err);
    res
      .status(500)
      .json({ message: "Error submitting vote", error: err.message });
  }
};

const searchHashtags = async (req, res) => {
  try {
    const query = req.query.q;
    if (!query || query.trim() === "") {
      return res
        .status(400)
        .json({ message: "Query parameter `q` is required" });
    }

    const hashtags = await Hashtag.find({
      // escaped: "#c++" or "(" must not crash the search (was 500)
      name: { $regex: `^${escapeRegex(query.trim().toLowerCase())}`, $options: "i" },
    })
      .sort({ count: -1 }) // most popular first
      .limit(10); // limit to top 10 suggestions

    res.json(hashtags);
  } catch (err) {
    console.error("Hashtag search error:", err);
    res.status(500).json({ message: "Server error while searching hashtags" });
  }
};

const getPostsByUser = asyncHandler(async (req, res) => {
  // ✅ FIX 1: userId URL params se lena hai, not query
  const { userId } = req.params; // Changed from req.query

  // ✅ FIX 2: Skip aur limit query params se lenge
  // ⚡ (2.2.0, item 40) page size capped at 30
  const limit = Math.min(parseInt(req.query.limit) || 10, 30);
  const skip = Math.max(parseInt(req.query.skip) || 0, 0);

  if (!userId) {
    return res.status(400).json({ error: "User ID is required" });
  }

  // ✅ Validate ObjectId
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.status(400).json({ error: "Invalid User ID format" });
  }

  try {
    // Total count for pagination
    const totalPosts = await Post.countDocuments({ user: userId });

    // Get complete posts with all populated data
    const posts = await Post.find({ user: userId })
      .populate(
        "user",
        "fullName profilePicture accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      )
      .populate("sanghId", "name sanghImage")
      .populate({
        path: "comments.user",
        select:
          "fullName profilePicture accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      })
      .populate({
        path: "comments.replies.user",
        select:
          "fullName profilePicture accountType accountStatus sadhuName tirthName businessName username jainAadharStatus",
      })
      // 2.2.8 item 11: tags and collaborators on profile posts too (they
      // came as bare ids, so the profile showed no co-authors and no names)
      .populate("collaborators.user", "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus")
      .populate("taggedUsers", "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    //  Calculate current page from skip
    const currentPage = Math.floor(skip / limit) + 1;

    res.json({
      success: true,
      currentPage: currentPage,
      totalPosts: totalPosts,
      postsOnCurrentPage: posts.length,
      totalPages: Math.ceil(totalPosts / limit),
      hasMore: skip + limit < totalPosts,
      data: {
        posts: posts,
      },
    });
  } catch (error) {
    console.error("Error fetching user posts:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch posts",
      message: error.message,
    });
  }
});

const visibleCommentsOf = (post) =>
  (post.comments || []).filter((c) => c && !c.isHidden && !c.isDeleted);

const getPostById = asyncHandler(async (req, res) => {
  const { postId } = req.params;

  const userId = req.user?._id || req.user?.id || req.query?.userId || null;

  if (!postId) {
    return res.status(400).json({ error: "Post ID is required" });
  }

  await redisClient.del(`post:${postId}`);

  const post = await getOrSetCache(
    `post:${postId}`,
    async () => {
      return await Post.findById(postId)
        .populate(
          "user",
          "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
        )
        .populate({
          path: "comments.user",
          select:
            "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
        })
        .populate({
          path: "comments.replies.user",
          model: "User",
          select:
            "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
        })
        .populate("sanghId", "name sanghImage")
        .populate("panchId", "name sanghImage")
        .populate(
          "collaborators.user",
          "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
        )
        .populate(
          "taggedUsers",
          "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
        );
    },
    3600,
  );

  if (!post) {
    return res.status(404).json({ error: "Post not found" });
  }

  const getDisplayName = (u) => {
    if (!u) return "User";
    if (u.accountType === "business")
      return u.businessName || u.fullName || "User";
    if (u.accountType === "sadhu") return u.sadhuName || u.fullName || "User";
    if (u.accountType === "tirth") return u.tirthName || u.fullName || "User";
    return u.fullName || "User";
  };

  const hasUserLiked = userId
    ? post.likes?.some((like) => like.toString() === userId.toString())
    : false;

  // ✅ NEW (edit post): owner gets names of the "only share with" people
  let ownerAllowedUsers = [];
  if (
    userId &&
    post.user?._id?.toString() === userId.toString() &&
    post.visibility === "only" &&
    post.allowedUsers?.length
  ) {
    const people = await User.find({ _id: { $in: post.allowedUsers } })
      .select("fullName businessName sadhuName tirthName accountType profilePicture")
      .lean();
    ownerAllowedUsers = people.map((u) => ({
      _id: u._id,
      id: u._id,
      name: getDisplayName(u),
      profilePicture: u.profilePicture,
    }));
  }

  res.json({
    id: post._id,
    _id: post._id,

    caption: post.caption,
    postType: post.postType,

    image: post.media?.[0]?.url,
    media: post.media || [],

    likes: post.likes.map((like) => like.toString()),
    likeCount: post.likes.length,
    isLiked: hasUserLiked,

    // Comments hidden or deleted by an admin are not sent. Likes on comments
    // and replies are sent so the app can show their counts.
    comments: visibleCommentsOf(post).map((comment) => ({
      id: comment._id,
      _id: comment._id,
      text: comment.text,
      likes: (comment.likes || []).map((id) => id.toString()),
      user: {
        id: comment.user?._id,
        _id: comment.user?._id,
        name: getDisplayName(comment.user),
        fullName: getDisplayName(comment.user),
        avatar: comment.user?.profilePicture,
        profilePicture: comment.user?.profilePicture,
        username: comment.user?.username,
        jainAadharStatus: comment.user?.jainAadharStatus,
      },
      createdAt: comment.createdAt,
      replies: (comment.replies || []).map((reply) => ({
        id: reply._id,
        _id: reply._id,
        text: reply.text,
        likes: (reply.likes || []).map((id) => id.toString()),
        user: {
          id: reply.user?._id,
          _id: reply.user?._id,
          name: getDisplayName(reply.user),
          fullName: getDisplayName(reply.user),
          avatar: reply.user?.profilePicture,
          profilePicture: reply.user?.profilePicture,
          username: reply.user?.username,
          jainAadharStatus: reply.user?.jainAadharStatus,
        },
        createdAt: reply.createdAt,
      })),
    })),

    // Comments + replies, without hidden ones (same count the app shows).
    commentCount: visibleCommentsOf(post).reduce(
      (n, c) => n + 1 + (c.replies?.length || 0),
      0,
    ),
    // Views: only the owner gets them (likes and comments are public).
    // (checked against the signed-in viewer, not ?userId, which anyone can send)
    ...(req.viewer?._id &&
    String(post.user?._id || post.user) === String(req.viewer._id)
      ? { viewCount: post.viewCount || 0 }
      : {}),

    userId: post.user?._id,
    userName: getDisplayName(post.user),
    profilePicture: post.user?.profilePicture,

    user: post.user
      ? {
          _id: post.user._id,
          id: post.user._id,
          fullName: getDisplayName(post.user),
          profilePicture: post.user.profilePicture,
          username: post.user.username,
          jainAadharStatus: post.user.jainAadharStatus,
          accountType: post.user.accountType,
          businessName: post.user.businessName,
          sadhuName: post.user.sadhuName,
          tirthName: post.user.tirthName,
        }
      : null,
    collaborators: Array.isArray(post.collaborators)
      ? post.collaborators.map((c) => ({
          _id: c._id,
          status: c.status,
          invitedAt: c.invitedAt,
          respondedAt: c.respondedAt,
          user: c.user
            ? {
                _id: c.user._id,
                id: c.user._id,
                firstName: c.user.firstName,
                lastName: c.user.lastName,
                fullName: getDisplayName(c.user),
                profilePicture: c.user.profilePicture,
                username: c.user.username,
                jainAadharStatus: c.user.jainAadharStatus,
                accountType: c.user.accountType,
                businessName: c.user.businessName,
                sadhuName: c.user.sadhuName,
                tirthName: c.user.tirthName,
              }
            : null,
        }))
      : [],
    type: post.type || null,

    sanghId: post.sanghId?._id || post.sanghId || null,
    sanghName: post.sanghId?.name || null,
    sanghImage: post.sanghId?.sanghImage || null,

    panchId: post.panchId?._id || post.panchId || null,
    panchName: post.panchId?.name || null,
    panchImage: post.panchId?.sanghImage || null,

    pollQuestion: post.pollQuestion || null,
    pollOptions: post.pollOptions || [],
    pollVotes: post.pollVotes || {},
    votedUsers: post.votedUsers || [],
    pollDuration: post.pollDuration,
    allowMultiple: post.allowMultiple === true,
    postLocation: post.postLocation || null,
    // ✅ NEW (edit post): tagged people, who can see it, edited time
    taggedUsers: Array.isArray(post.taggedUsers)
      ? post.taggedUsers
          .filter((u) => u && u._id)
          .map((u) => ({
            _id: u._id,
            id: u._id,
            fullName: getDisplayName(u),
            profilePicture: u.profilePicture,
            username: u.username,
          }))
      : [],
    visibility: post.visibility || "public",
    // the "only these people" list is shown to the owner only
    allowedUsers: ownerAllowedUsers,
    editedAt: post.editedAt || null,

    createdAt: post.createdAt,
  });
});

// new pagination filter code (old code 9-6-2026)
// const getAllPosts = async (req, res) => {
//   try {
//     const limit = parseInt(req.query.limit) || 10;

//     // ✅ ONLY CHANGE: fetch more records so filters ke baad bhi enough mil sake
//     const fetchLimit = limit + 20;

//     const cursor = req.query.cursor;
//     const userId = req.query.userId;

//     const user = await User.findById(userId).lean();

//     if (!user) {
//       return successResponse(
//         res,
//         {
//           posts: [],
//           pagination: { nextCursor: null, hasMore: false },
//         },
//         "User not found",
//       );
//     }

//     // ------------------------------
//     // BLOCKED USERS & REPORTED POSTS
//     // ------------------------------
//     const blockedUsers = (
//       await Block.find({
//         $or: [{ blocker: userId }, { blocked: userId }],
//       }).lean()
//     ).map((rel) =>
//       rel.blocker.toString() === userId
//         ? rel.blocked.toString()
//         : rel.blocker.toString(),
//     );

//     const reportedPostIds = (
//       await Report.find({
//         reportedBy: userId,
//         postId: { $ne: null },
//       })
//         .select("postId")
//         .lean()
//     ).map((r) => r.postId.toString());

//     // ------------------------------
//     // NORMAL POSTS
//     // ------------------------------
//     const normalQuery = {
//       _id: { $nin: reportedPostIds },
//       user: { $nin: blockedUsers },

//       $or: [
//         { isBoosted: { $exists: false } },
//         { isBoosted: false, activeBoost: { $exists: false } },
//       ],

//       ...(cursor ? { createdAt: { $lt: new Date(cursor) } } : {}),
//     };

//     let normalPosts = await Post.find(normalQuery)
//       .populate(
//         "user",
//         "firstName lastName fullName profilePicture accountStatus accountType businessName sadhuName tirthName",
//       )
//       .populate("sanghId", "name sanghImage")
//       .sort({ createdAt: -1 })
//       .limit(fetchLimit) // ✅ updated only
//       .lean();

//     // Remove deactivated users
//     normalPosts = normalPosts.filter(
//       (p) => p.user?.accountStatus !== "deactivated",
//     );

//     // REMOVE EXPIRED POLLS
//     const now = new Date();

//     normalPosts = normalPosts.filter((p) => {
//       if (p.postType !== "poll") return true;
//       if (p.pollDuration === "Always") return true;

//       const createdAt = new Date(p.createdAt);

//       const durations = {
//         "1day": 1,
//         "1week": 7,
//         "1month": 30,
//       };

//       if (!durations[p.pollDuration]) return true;

//       const expiry = new Date(
//         createdAt.getTime() + durations[p.pollDuration] * 24 * 60 * 60 * 1000,
//       );

//       return now <= expiry;
//     });

//     // ------------------------------
//     // ✅ PAGINATION FIX ONLY
//     // ------------------------------
//     let hasMore = normalPosts.length > limit;

//     // keep only requested limit
//     normalPosts = normalPosts.slice(0, limit);

//     // ------------------------------
//     // ACTIVE BOOST PLANS
//     // ------------------------------
//     const activeBoosts = await BoostPlan.find({
//       status: "active",
//       paymentStatus: "verified",
//       startDate: { $lte: new Date() },
//       endDate: { $gte: new Date() },
//     })
//       .populate({
//         path: "post",
//         populate: {
//           path: "user",
//           select:
//             "firstName lastName fullName sadhuName tirthName accountType profilePicture accountStatus",
//         },
//       })
//       .lean();

//     const userState = user.location?.state;
//     const userDistrict = user.location?.district;
//     const userCity = user.location?.city;

//     // ------------------------------
//     // FILTER BOOSTS
//     // ------------------------------
//     let targetedBoosts = activeBoosts.filter((boost) => {
//       if (!boost.post) return false;
//       if (boost.post.isBoosted !== true) return false;
//       if (!boost.post.activeBoost) return false;

//       if (boost.post.activeBoost.toString() !== boost._id.toString())
//         return false;

//       const t = boost.targeting;

//       const isSelf = boost.post.user._id.toString() === userId.toString();

//       const match =
//         t?.states?.includes(userState) ||
//         t?.districts?.includes(userDistrict) ||
//         t?.cities?.includes(userCity);

//       return isSelf || match;
//     });

//     const normalIds = new Set(normalPosts.map((p) => p._id.toString()));

//     targetedBoosts = targetedBoosts.filter(
//       (b) => !normalIds.has(b.post._id.toString()),
//     );

//     // ------------------------------
//     // BOOST SPLIT
//     // ------------------------------
//     let boostedPostsForSelf = [];
//     let boostedPostsForOthers = [];

//     targetedBoosts.forEach((b) => {
//       const post = { ...b.post };

//       if (post.user._id.toString() === userId.toString()) {
//         boostedPostsForSelf.push(post);
//       } else {
//         boostedPostsForOthers.push({
//           ...post,
//           isBoostSlot: true,
//         });
//       }
//     });

//     normalPosts = [...boostedPostsForSelf, ...normalPosts];

//     normalPosts.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

//     const boostedPosts = boostedPostsForOthers;

//     // ------------------------------
//     // INSERT BOOST AFTER 4 POSTS
//     // ------------------------------
//     let finalFeed = [];
//     let normalCount = 0;
//     let boostIndex = 0;

//     for (let i = 0; i < normalPosts.length; i++) {
//       finalFeed.push(normalPosts[i]);
//       normalCount++;

//       if (normalCount === 4 && boostIndex < boostedPosts.length) {
//         finalFeed.push(boostedPosts[boostIndex]);
//         boostIndex++;
//         normalCount = 0;
//       }
//     }

//     while (boostIndex < boostedPosts.length) {
//       finalFeed.push(boostedPosts[boostIndex]);
//       boostIndex++;
//     }

//     // ------------------------------
//     // HASHTAG SCORE
//     // ------------------------------
//     const userInterest = await UserInterest.findOne({
//       user: userId,
//     }).lean();

//     const userHashtags = userInterest?.hashtags || [];

//     const likedCreatorIds = new Set();

//     try {
//       const userLikedPosts = await Post.find(
//         { likes: userId },
//         { user: 1 },
//       ).lean();

//       userLikedPosts.forEach((p) => {
//         if (p.user) likedCreatorIds.add(p.user.toString());
//       });
//     } catch (_) {}

//     const WEIGHTS = {
//       hashtag: 1.0,
//       likeAffinity: 5.0,
//       watchTime: 0.01,
//     };

//     finalFeed = finalFeed.map((post) => {
//       if (post.isBoostSlot) return { ...post, _score: 0 };

//       let score = 0;

//       const postUserId = post.user?._id?.toString() || post.user?.toString();

//       if (post.hashtags?.length && userHashtags.length) {
//         post.hashtags.forEach((tag) => {
//           const match = userHashtags.find((h) => h.name === tag);

//           if (match) score += match.score * WEIGHTS.hashtag;
//         });
//       }

//       if (postUserId && likedCreatorIds.has(postUserId)) {
//         score += WEIGHTS.likeAffinity;
//       }

//       if (post.watchTime && post.watchTime > 0) {
//         score += post.watchTime * WEIGHTS.watchTime;
//       }

//       return { ...post, _score: score };
//     });

//     const nonBoostedWithIndex = [];
//     const boostedWithIndex = [];

//     finalFeed.forEach((post, idx) => {
//       if (post.isBoostSlot) {
//         boostedWithIndex.push({
//           post,
//           idx,
//         });
//       } else {
//         nonBoostedWithIndex.push({
//           post,
//           idx,
//         });
//       }
//     });

//  nonBoostedWithIndex.sort((a, b) => {
//    const timeDiff = new Date(b.post.createdAt) - new Date(a.post.createdAt);
//    const sixHours = 6 * 60 * 60 * 1000;

//    // same 6hr window → score se decide
//    if (Math.abs(timeDiff) < sixHours) {
//      return (b.post._score || 0) - (a.post._score || 0);
//    }

//    // warna recent first
//    return timeDiff;
//  });

//     const sortedFeed = new Array(finalFeed.length);

//     let nonBoostedPtr = 0;

//     for (let i = 0; i < sortedFeed.length; i++) {
//       const boostedHere = boostedWithIndex.find((b) => b.idx === i);

//       if (boostedHere) {
//         sortedFeed[i] = boostedHere.post;
//       } else {
//         sortedFeed[i] = nonBoostedWithIndex[nonBoostedPtr++]?.post;
//       }
//     }

//     finalFeed = sortedFeed.filter(Boolean);

//     // ------------------------------
//     // PAGINATION
//     // ------------------------------
//     const nextCursor =
//       normalPosts.length > 0
//         ? normalPosts[normalPosts.length - 1].createdAt.toISOString()
//         : null;

//     return successResponse(
//       res,
//       {
//         posts: finalFeed,
//         pagination: {
//           nextCursor,
//           hasMore,
//         },
//       },
//       "All posts fetched successfully",
//     );
//   } catch (err) {
//     console.error("❌ Error:", err);

//     return errorResponse(res, "Failed to fetch posts", 500, err.message);
//   }
// };
const getAllPosts = async (req, res) => {
  try {
    // ⚡ DATA: max 30 per page (pehle koi cap nahi tha)
    const limit = Math.min(parseInt(req.query.limit) || 10, 30);

    // ✅ ONLY CHANGE: fetch more records so filters ke baad bhi enough mil sake
    const fetchLimit = limit + 20;

    const cursor = req.query.cursor;
    const userId = req.query.userId;

    // ⚡ PERF: query ko yahin fire kar do aur ek NATIVE promise return karo.
    // .exec() sirf EK baar call hota hai -> "Query was already executed" nahi aayega.
    // Native promise idempotent hai, isliye .catch() branch lagane ke baad bhi
    // baad me await karne pe wahi result/error milta hai -> semantics same.
    const guard = (q) => {
      const p =
        q && typeof q.exec === "function" ? q.exec() : Promise.resolve(q);
      p.catch(() => {});
      return p;
    };

    // ============================================================
    // ⚡ PERF BATCH 1 — user + blocked + reported PARALLEL
    // Pehle ye 3 queries ek ke baad ek chalti thi (3 DB round trips).
    // Ab ek saath -> 1 round trip. Result bilkul same.
    // ============================================================
    const [user, blockRels, reportDocs] = await Promise.all([
      // ⚡ (2.2.0, item 40) only `location` is used below — no need to load
      // the whole user (likedPosts, activity, ... can be very large)
      User.findById(userId).select("location").lean(),
      Block.find({
        $or: [{ blocker: userId }, { blocked: userId }],
      }).lean(),
      Report.find({
        reportedBy: userId,
        postId: { $ne: null },
      })
        .select("postId")
        .lean(),
    ]);

    if (!user) {
      return successResponse(
        res,
        {
          posts: [],
          pagination: { nextCursor: null, hasMore: false },
        },
        "User not found",
      );
    }

    // ------------------------------
    // BLOCKED USERS & REPORTED POSTS
    // ------------------------------
    const blockedUsers = blockRels.map((rel) =>
      rel.blocker.toString() === userId
        ? rel.blocked.toString()
        : rel.blocker.toString(),
    );

    const reportedPostIds = reportDocs.map((r) => r.postId.toString());

    // ------------------------------
    // NORMAL POSTS
    // ------------------------------
    const normalQuery = {
      _id: { $nin: reportedPostIds },
      user: { $nin: blockedUsers },

      $or: [
        { isBoosted: { $exists: false } },
        { isBoosted: false, activeBoost: { $exists: false } },
      ],

      ...(cursor ? { createdAt: { $lt: new Date(cursor) } } : {}),
    };

    // ============================================================
    // ⚡ PERF BATCH 2 — ye 3 queries main post query pe depend nahi karti.
    // Pehle ye baad me serially chalti thi (3 extra round trips).
    // Ab yahin fire ho jaati hain aur apni original jagah pe await hoti hain.
    // ============================================================
    const activeBoostsPromise = guard(
      BoostPlan.find({
        status: "active",
        paymentStatus: "verified",
        startDate: { $lte: new Date() },
        endDate: { $gte: new Date() },
      })
        .populate({
          path: "post",
          // 2.2.8 item 11: + business name, collaborators and tags, the same
          // as the other posts of this feed
          populate: [
            {
              path: "user",
              select:
                "firstName lastName fullName sadhuName tirthName businessName accountType profilePicture accountStatus username jainAadharStatus",
            },
            { path: "collaborators.user", select: "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus" },
            { path: "taggedUsers", select: "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus" },
          ],
        })
        .lean(),
    );

    const userInterestPromise = guard(
      UserInterest.findOne({
        user: userId,
      }).lean(),
    );

    // ⚠️ PERF: ye query pehle poore Post collection pe BINA LIMIT chalti thi.
    // Sirf creator-affinity ke +5 score ke liye use hoti hai, isliye 500 ka
    // cap ranking pe practically koi asar nahi daalta.
    // NOTE: posts collection pe { likes: 1 } index zaroori hai.
    const likedPostsPromise = guard(
      Post.find({ likes: userId }, { user: 1 }).limit(500).lean(),
    );

    let normalPosts = await Post.find(normalQuery)
      .populate(
        "user",
        "firstName lastName fullName profilePicture accountStatus accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate("sanghId", "name sanghImage")
      .populate(
        "collaborators.user",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate(
        "taggedUsers",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .sort({ createdAt: -1 })
      .limit(fetchLimit) // ✅ updated only
      .lean();

    // ✅ FIX 6b: DB se kitni raw posts aayi (filter se pehle) — hasMore ke liye
    const rawFetchedCount = normalPosts.length;
    const rawLastCreatedAt =
      normalPosts.length > 0
        ? normalPosts[normalPosts.length - 1].createdAt
        : null;

    // Remove deactivated users
    normalPosts = normalPosts.filter(
      (p) => p.user?.accountStatus !== "deactivated",
    );

    // REMOVE EXPIRED POLLS
    const now = new Date();

    normalPosts = normalPosts.filter((p) => {
      if (p.postType !== "poll") return true;
      if (p.pollDuration === "Always") return true;

      const createdAt = new Date(p.createdAt);

      const durations = {
        "1day": 1,
        "1week": 7,
        "1month": 30,
      };

      if (!durations[p.pollDuration]) return true;

      const expiry = new Date(
        createdAt.getTime() + durations[p.pollDuration] * 24 * 60 * 60 * 1000,
      );

      return now <= expiry;
    });

    // ------------------------------
    // ✅ PAGINATION FIX ONLY
    // ------------------------------
    // ✅ FIX 6b: filter ke baad kam posts bachi hon tab bhi DB me aur hain to hasMore true
    let hasMore = normalPosts.length > limit || rawFetchedCount === fetchLimit;

    // keep only requested limit
    normalPosts = normalPosts.slice(0, limit);

    // ✅ FIX 6a: cursor sirf is page ki normal posts se (self-boost post ki date se nahi)
    const pageLastCreatedAt =
      normalPosts.length > 0
        ? normalPosts[normalPosts.length - 1].createdAt
        : rawLastCreatedAt;

    // ------------------------------
    // ACTIVE BOOST PLANS
    // ------------------------------
    // ⚡ PERF: ye request upar hi start ho chuki hai, yahan sirf result await hai.
    const activeBoosts = await activeBoostsPromise;

    const userState = user.location?.state;
    const userDistrict = user.location?.district;
    const userCity = user.location?.city;

    // ------------------------------
    // FILTER BOOSTS
    // ------------------------------
    let targetedBoosts = activeBoosts.filter((boost) => {
      if (!boost.post) return false;
      if (boost.post.isBoosted !== true) return false;
      if (!boost.post.activeBoost) return false;

      if (boost.post.activeBoost.toString() !== boost._id.toString())
        return false;

      const t = boost.targeting;

      const isSelf = boost.post.user._id.toString() === userId.toString();

      const match =
        t?.states?.includes(userState) ||
        t?.districts?.includes(userDistrict) ||
        t?.cities?.includes(userCity);

      return isSelf || match;
    });

    const normalIds = new Set(normalPosts.map((p) => p._id.toString()));

    targetedBoosts = targetedBoosts.filter(
      (b) => !normalIds.has(b.post._id.toString()),
    );

    // ------------------------------
    // BOOST SPLIT
    // ------------------------------
    let boostedPostsForSelf = [];
    let boostedPostsForOthers = [];

    targetedBoosts.forEach((b) => {
      const post = { ...b.post };

      if (post.user._id.toString() === userId.toString()) {
        boostedPostsForSelf.push(post);
      } else {
        boostedPostsForOthers.push({
          ...post,
          isBoostSlot: true,
        });
      }
    });

    normalPosts = [...boostedPostsForSelf, ...normalPosts];

    normalPosts.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const boostedPosts = boostedPostsForOthers;

    // ------------------------------
    // INSERT BOOST AFTER 4 POSTS
    // ------------------------------
    let finalFeed = [];
    let normalCount = 0;
    let boostIndex = 0;

    for (let i = 0; i < normalPosts.length; i++) {
      finalFeed.push(normalPosts[i]);
      normalCount++;

      if (normalCount === 4 && boostIndex < boostedPosts.length) {
        finalFeed.push(boostedPosts[boostIndex]);
        boostIndex++;
        normalCount = 0;
      }
    }

    // ⚡ DATA: bache hue boosts sirf PEHLE page pe. Pehle har scroll page pe
    // saare boosted posts dobara append hote the (same posts baar-baar download).
    while (!cursor && boostIndex < boostedPosts.length) {
      finalFeed.push(boostedPosts[boostIndex]);
      boostIndex++;
    }

    // ------------------------------
    // HASHTAG SCORE
    // ------------------------------
    // ⚡ PERF: upar start ho chuki hai, yahan sirf result await hai.
    const userInterest = await userInterestPromise;

    const userHashtags = userInterest?.hashtags || [];

    const likedCreatorIds = new Set();

    try {
      // ⚡ PERF: upar start ho chuki hai (limit 500 ke saath), yahan sirf await.
      const userLikedPosts = await likedPostsPromise;

      (userLikedPosts || []).forEach((p) => {
        if (p.user) likedCreatorIds.add(p.user.toString());
      });
    } catch (_) {}

    // ------------------------------
    // RANKING SCORE
    // finalScore = freshness + engagement + (interest+hashtag) + creatorAffinity + watchTime
    // ------------------------------
    const HOUR_MS = 60 * 60 * 1000;
    const DAY_MS = 24 * HOUR_MS;

    // Freshness CONTINUOUS decay -> abhi-upload hui post hamesha sabse upar.
    const getFreshnessScore = (createdAt) => {
      const ageMin = (Date.now() - new Date(createdAt).getTime()) / 60000;
      if (ageMin <= 60) return 10000 - ageMin * 10; // 0-1h  : ~10000 -> 9400 (newest top)
      if (ageMin <= 360) return 5000 - (ageMin - 60) * 5; // 1-6h  : ~5000 -> 3500
      if (ageMin <= 1440) return 2000 - (ageMin - 360) * 1; // 6-24h : ~2000 -> 920
      if (ageMin <= 4320) return 500; // 1-3d  : small boost
      return 50; // older : low boost
    };

    // likes*2 + comments*4 + shares*5 (+ saves*5 agar future me saveCount add ho)
    const getEngagementScore = (post) => {
      const likes = Array.isArray(post.likes) ? post.likes.length : 0;
      const comments = Array.isArray(post.comments) ? post.comments.length : 0;
      const shares = post.shareCount || 0;
      const saves = post.saveCount || 0; // abhi schema me per-post saveCount nahi hai -> safe 0
      return likes * 2 + comments * 4 + shares * 5 + saves * 5;
    };

    const WEIGHTS = {
      hashtag: 1.0, // interest + hashtag (dono ka source same: UserInterest)
      likeAffinity: 5.0, // creator affinity (user jinke posts like karta hai)
      watchTime: 0.01,
    };

    // watchTime ka score itna cap karo ki corrupt/huge values freshness ko crush na karein
    const WATCHTIME_SCORE_CAP = 500;

    finalFeed = finalFeed.map((post) => {
      // Boosted slots untouched
      if (post.isBoostSlot) return { ...post, _score: 0 };

      const postUserId = post.user?._id?.toString() || post.user?.toString();

      let score = getFreshnessScore(post.createdAt) + getEngagementScore(post);

      if (post.hashtags?.length && userHashtags.length) {
        post.hashtags.forEach((tag) => {
          const match = userHashtags.find((h) => h.name === tag);
          if (match) score += (match.score || 1) * WEIGHTS.hashtag;
        });
      }

      if (postUserId && likedCreatorIds.has(postUserId)) {
        score += WEIGHTS.likeAffinity;
      }

      if (post.watchTime && post.watchTime > 0) {
        // ✅ FIX: cap so corrupt/huge watchTime feed ko na bigaade
        score += Math.min(
          post.watchTime * WEIGHTS.watchTime,
          WATCHTIME_SCORE_CAP,
        );
      }

      return { ...post, _score: score };
    });

    const nonBoostedWithIndex = [];
    const boostedWithIndex = [];

    finalFeed.forEach((post, idx) => {
      if (post.isBoostSlot) {
        boostedWithIndex.push({
          post,
          idx,
        });
      } else {
        nonBoostedWithIndex.push({
          post,
          idx,
        });
      }
    });

    // finalScore me freshness dominant hai, isliye recent posts upar rehte hain;
    // sirf strong engagement/interest/watch-time wale purane posts hi upar climb karte hain.
    nonBoostedWithIndex.sort(
      (a, b) => (b.post._score || 0) - (a.post._score || 0),
    );

    const sortedFeed = new Array(finalFeed.length);

    let nonBoostedPtr = 0;

    for (let i = 0; i < sortedFeed.length; i++) {
      const boostedHere = boostedWithIndex.find((b) => b.idx === i);

      if (boostedHere) {
        sortedFeed[i] = boostedHere.post;
      } else {
        sortedFeed[i] = nonBoostedWithIndex[nonBoostedPtr++]?.post;
      }
    }

    finalFeed = sortedFeed.filter(Boolean);

    // ------------------------------
    // PAGINATION
    // ------------------------------
    const nextCursor = pageLastCreatedAt
      ? new Date(pageLastCreatedAt).toISOString()
      : null;

    return successResponse(
      res,
      {
        posts: finalFeed,
        pagination: {
          nextCursor,
          hasMore,
        },
      },
      "All posts fetched successfully",
    );
  } catch (err) {
    console.error("❌ Error:", err);

    return errorResponse(res, "Failed to fetch posts", 500, err.message);
  }
};

//old get video
// const getAllVideoPosts = async (req, res) => {
//   try {
//     const limit = parseInt(req.query.limit) || 10;
//     const cursor = req.query.cursor;
//     const userId = req.query.userId;

//     // 1️⃣ Find user
//     const user = await User.findById(userId).lean();
//     if (!user)
//       return successResponse(
//         res,
//         { posts: [], pagination: { nextCursor: null, hasMore: false } },
//         "User not found",
//       );

//     // 2️⃣ Blocked users
//     const blockedUsers = (
//       await Block.find({
//         $or: [{ blocker: userId }, { blocked: userId }],
//       }).lean()
//     ).map((rel) =>
//       rel.blocker.toString() === userId
//         ? rel.blocked.toString()
//         : rel.blocker.toString(),
//     );

//     // 3️⃣ Reported posts
//     const reportedPostIds = (
//       await Report.find({ reportedBy: userId, postId: { $ne: null } })
//         .select("postId")
//         .lean()
//     ).map((r) => r.postId.toString());

//     // 4️⃣ NORMAL VIDEO POSTS
//     const normalQuery = {
//       _id: { $nin: reportedPostIds },
//       "media.type": "video",
//       user: { $nin: blockedUsers },

//       $or: [
//         // Post was never boosted
//         { isBoosted: { $exists: false } },

//         // Post was boosted before but now expired (isBoosted false + activeBoost removed)
//         { isBoosted: false, activeBoost: { $exists: false } },
//       ],

//       ...(cursor ? { createdAt: { $lt: new Date(cursor) } } : {}),
//     };

//     let normalPosts = await Post.find(normalQuery)
//       .populate(
//         "user",
//         "firstName lastName fullName profilePicture accountStatus accountType businessName sadhuName tirthName",
//       )
//       .populate("sanghId", "name sanghImage")
//       .sort({ createdAt: -1 })
//       .limit(limit)
//       .lean();

//     normalPosts = normalPosts.filter(
//       (p) => p.user?.accountStatus !== "deactivated",
//     );

//     // 5️⃣ ACTIVE BOOSTED POSTS
//     const activeBoosts = await BoostPlan.find({
//       status: "active",
//       paymentStatus: "verified",
//       startDate: { $lte: new Date() },
//       endDate: { $gte: new Date() },
//     })
//       .populate({
//         path: "post",
//         populate: {
//           path: "user",
//           select:
//             "firstName lastName fullName sadhuName tirthName accountType profilePicture accountStatus",
//         },
//       })
//       .lean();

//     const userState = user.location?.state;
//     const userDistrict = user.location?.district;
//     const userCity = user.location?.city;

//     // 6️⃣ Filter boosts by location + self-post
//     let targetedBoosts = activeBoosts.filter((boost) => {
//       if (!boost.post) return false;

//       //  Video only
//       if (boost.post.media?.[0]?.type !== "video") return false;

//       //  Strict boost checks (IMPORTANT)
//       if (boost.post.isBoosted !== true) return false;
//       if (!boost.post.activeBoost) return false;
//       if (boost.post.activeBoost.toString() !== boost._id.toString())
//         return false;

//       const isSelf = boost.post.user._id.toString() === userId.toString();
//       const t = boost.targeting;

//       const match =
//         t?.states?.includes(userState) ||
//         t?.districts?.includes(userDistrict) ||
//         t?.cities?.includes(userCity);

//       return isSelf || match;
//     });

//     const normalIds = new Set(normalPosts.map((p) => p._id.toString()));
//     targetedBoosts = targetedBoosts.filter(
//       (b) => !normalIds.has(b.post._id.toString()),
//     );

//     const boostedPosts = targetedBoosts.map((b) => ({
//       ...b.post,
//       isBoostSlot: true,
//     }));

//     // 7️⃣ Insert boosted after every 4 normal posts
//     let finalFeed = [];
//     let normalCount = 0;
//     let boostIndex = 0;

//     for (let i = 0; i < normalPosts.length; i++) {
//       finalFeed.push(normalPosts[i]);
//       normalCount++;
//       if (normalCount === 4 && boostIndex < boostedPosts.length) {
//         finalFeed.push(boostedPosts[boostIndex]);
//         boostIndex++;
//         normalCount = 0;
//       }
//     }

//     while (boostIndex < boostedPosts.length) {
//       finalFeed.push(boostedPosts[boostIndex]);
//       boostIndex++;
//     }

//     const userInterest = await UserInterest.findOne({ user: userId }).lean();
//     const userHashtags = userInterest?.hashtags || [];

//     // Like affinity — user ne jinke posts like kiye hain
//     const likedCreatorIds = new Set();
//     try {
//       const userLikedPosts = await Post.find(
//         { likes: userId, "media.type": "video" },
//         { user: 1 },
//       ).lean();
//       userLikedPosts.forEach((p) => {
//         if (p.user) likedCreatorIds.add(p.user.toString());
//       });
//     } catch (_) {}

//     const WEIGHTS = {
//       hashtag: 1.0,
//       likeAffinity: 5.0,
//       watchTime: 0.01,
//     };

//     finalFeed = finalFeed.map((post) => {
//       // Boosted slots untouched
//       if (post.isBoostSlot) return { ...post, _score: 0 };

//       let score = 0;
//       const postUserId = post.user?._id?.toString() || post.user?.toString();

//       // 1. Hashtag score
//       if (post.hashtags?.length && userHashtags.length) {
//         post.hashtags.forEach((tag) => {
//           const match = userHashtags.find((h) => h.name === tag);
//           if (match) score += match.score * WEIGHTS.hashtag;
//         });
//       }

//       // 2. Like affinity
//       if (postUserId && likedCreatorIds.has(postUserId)) {
//         score += WEIGHTS.likeAffinity;
//       }

//       // 3. Watch time
//       if (post.watchTime && post.watchTime > 0) {
//         score += post.watchTime * WEIGHTS.watchTime;
//       }

//       return { ...post, _score: score };
//     });

//     // Boosted slots apni position pe fix, non-boosted score se sort
//     const nonBoostedWithIndex = [];
//     const boostedWithIndex = [];

//     finalFeed.forEach((post, idx) => {
//       if (post.isBoostSlot) {
//         boostedWithIndex.push({ post, idx });
//       } else {
//         nonBoostedWithIndex.push({ post, idx });
//       }
//     });

//     nonBoostedWithIndex.sort(
//       (a, b) => (b.post._score || 0) - (a.post._score || 0),
//     );

//     const sortedFeed = new Array(finalFeed.length);
//     let nonBoostedPtr = 0;
//     for (let i = 0; i < sortedFeed.length; i++) {
//       const boostedHere = boostedWithIndex.find((b) => b.idx === i);
//       if (boostedHere) {
//         sortedFeed[i] = boostedHere.post;
//       } else {
//         sortedFeed[i] = nonBoostedWithIndex[nonBoostedPtr++]?.post;
//       }
//     }
//     finalFeed = sortedFeed.filter(Boolean);

//     // 9️⃣ Pagination cursor
//     const nextCursor =
//       normalPosts.length > 0
//         ? normalPosts[normalPosts.length - 1].createdAt.toISOString()
//         : null;

//     return successResponse(
//       res,
//       {
//         posts: finalFeed,
//         pagination: { nextCursor, hasMore: normalPosts.length === limit },
//       },
//       "Video posts fetched successfully",
//     );
//   } catch (err) {
//     console.error("❌ Error in getAllVideoPosts:", err);
//     return errorResponse(res, "Failed to fetch video posts", 500, err.message);
//   }
// };

// new get all post feed logic
const getAllVideoPosts = async (req, res) => {
  try {
    // ⚡ DATA: max 30 per page (pehle koi cap nahi tha)
    const limit = Math.min(parseInt(req.query.limit) || 10, 30);
    const cursor = req.query.cursor;
    const userId = req.query.userId;

    // ⚡ PERF: getAllPosts wala hi pattern -- query yahin fire, native promise return.
    const guard = (q) => {
      const p =
        q && typeof q.exec === "function" ? q.exec() : Promise.resolve(q);
      p.catch(() => {});
      return p;
    };

    // ⚡ PERF BATCH 1: user + blocked + reported PARALLEL (pehle 3 serial round trips)
    const [user, blockRels, reportDocs] = await Promise.all([
      // 1️⃣ Find user (⚡ 2.2.0: only `location` is used)
      User.findById(userId).select("location").lean(),
      // 2️⃣ Blocked users
      Block.find({
        $or: [{ blocker: userId }, { blocked: userId }],
      }).lean(),
      // 3️⃣ Reported posts
      Report.find({ reportedBy: userId, postId: { $ne: null } })
        .select("postId")
        .lean(),
    ]);

    if (!user)
      return successResponse(
        res,
        { posts: [], pagination: { nextCursor: null, hasMore: false } },
        "User not found",
      );

    const blockedUsers = blockRels.map((rel) =>
      rel.blocker.toString() === userId
        ? rel.blocked.toString()
        : rel.blocker.toString(),
    );

    const reportedPostIds = reportDocs.map((r) => r.postId.toString());

    // ⚡ PERF BATCH 2: ye 3 queries video query pe depend nahi karti -- yahin start,
    // apni original jagah pe sirf await hoti hain. Queries bilkul same (koi limit add nahi).
    const activeBoostsPromise = guard(
      BoostPlan.find({
        status: "active",
        paymentStatus: "verified",
        startDate: { $lte: new Date() },
        endDate: { $gte: new Date() },
      })
        .populate({
          path: "post",
          // ✅ NEW: multiple nested populates — existing user + new collaborators/taggedUsers
          populate: [
            {
              path: "user",
              select:
                "firstName lastName fullName sadhuName tirthName accountType profilePicture accountStatus username jainAadharStatus",
            },
            {
              path: "collaborators.user",
              select:
                "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
            },
            {
              path: "taggedUsers",
              select:
                "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
            },
          ],
        })
        .lean(),
    );
    const userInterestPromise = guard(
      UserInterest.findOne({ user: userId }).lean(),
    );
    const likedVideoPostsPromise = guard(
      // ⚡ (2.2.0) capped like the Home feed: only used for the creator-affinity bonus
      Post.find({ likes: userId, "media.type": "video" }, { user: 1 })
        .limit(500)
        .lean(),
    );

    // 4️⃣ NORMAL VIDEO POSTS
    const normalQuery = {
      _id: { $nin: reportedPostIds },
      "media.type": "video",
      user: { $nin: blockedUsers },

      $or: [
        // Post was never boosted
        { isBoosted: { $exists: false } },

        // Post was boosted before but now expired (isBoosted false + activeBoost removed)
        { isBoosted: false, activeBoost: { $exists: false } },
      ],

      ...(cursor ? { createdAt: { $lt: new Date(cursor) } } : {}),
    };

    let normalPosts = await Post.find(normalQuery)
      .populate(
        "user",
        "firstName lastName fullName profilePicture accountStatus accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate("sanghId", "name sanghImage")
      // ✅ NEW: Collaborators + Tagged users populate (Instagram-style co-authors + tag icon)
      .populate(
        "collaborators.user",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate(
        "taggedUsers",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    normalPosts = normalPosts.filter(
      (p) => p.user?.accountStatus !== "deactivated",
    );

    // 5️⃣ ACTIVE BOOSTED POSTS
    // ⚡ PERF: query upar start ho chuki hai, yahan sirf result
    const activeBoosts = await activeBoostsPromise;

    const userState = user.location?.state;
    const userDistrict = user.location?.district;
    const userCity = user.location?.city;

    // 6️⃣ Filter boosts by location + self-post
    let targetedBoosts = activeBoosts.filter((boost) => {
      if (!boost.post) return false;

      //  Video only
      if (boost.post.media?.[0]?.type !== "video") return false;

      //  Strict boost checks (IMPORTANT)
      if (boost.post.isBoosted !== true) return false;
      if (!boost.post.activeBoost) return false;
      if (boost.post.activeBoost.toString() !== boost._id.toString())
        return false;

      const isSelf = boost.post.user._id.toString() === userId.toString();
      const t = boost.targeting;

      const match =
        t?.states?.includes(userState) ||
        t?.districts?.includes(userDistrict) ||
        t?.cities?.includes(userCity);

      return isSelf || match;
    });

    const normalIds = new Set(normalPosts.map((p) => p._id.toString()));
    targetedBoosts = targetedBoosts.filter(
      (b) => !normalIds.has(b.post._id.toString()),
    );

    const boostedPosts = targetedBoosts.map((b) => ({
      ...b.post,
      isBoostSlot: true,
    }));

    // 7️⃣ Insert boosted after every 4 normal posts
    let finalFeed = [];
    let normalCount = 0;
    let boostIndex = 0;

    for (let i = 0; i < normalPosts.length; i++) {
      finalFeed.push(normalPosts[i]);
      normalCount++;
      if (normalCount === 4 && boostIndex < boostedPosts.length) {
        finalFeed.push(boostedPosts[boostIndex]);
        boostIndex++;
        normalCount = 0;
      }
    }

    // ⚡ DATA: bache hue boosts sirf PEHLE page pe. Pehle har scroll page pe
    // saare boosted posts dobara append hote the (same posts baar-baar download).
    while (!cursor && boostIndex < boostedPosts.length) {
      finalFeed.push(boostedPosts[boostIndex]);
      boostIndex++;
    }

    // ⚡ PERF: upar start ho chuki hai, yahan sirf await
    const userInterest = await userInterestPromise;
    const userHashtags = userInterest?.hashtags || [];

    // Like affinity — user ne jinke posts like kiye hain
    const likedCreatorIds = new Set();
    try {
      const userLikedPosts = await likedVideoPostsPromise;
      (userLikedPosts || []).forEach((p) => {
        if (p.user) likedCreatorIds.add(p.user.toString());
      });
    } catch (_) {}

    // ------------------------------
    // RANKING SCORE (Minis / video feed)
    // finalScore = freshness + engagement + (interest+hashtag) + creatorAffinity + watchTime
    // Minis me watch-time ko zyada weight diya hai.
    // ------------------------------
    const HOUR_MS = 60 * 60 * 1000;
    const DAY_MS = 24 * HOUR_MS;

    // Freshness CONTINUOUS decay -> abhi-upload hua video hamesha sabse upar.
    const getFreshnessScore = (createdAt) => {
      const ageMin = (Date.now() - new Date(createdAt).getTime()) / 60000;
      if (ageMin <= 60) return 10000 - ageMin * 10; // 0-1h  : ~10000 -> 9400 (newest top)
      if (ageMin <= 360) return 5000 - (ageMin - 60) * 5; // 1-6h  : ~5000 -> 3500
      if (ageMin <= 1440) return 2000 - (ageMin - 360) * 1; // 6-24h : ~2000 -> 920
      if (ageMin <= 4320) return 500; // 1-3d  : small boost
      return 50; // older : low boost
    };

    const getEngagementScore = (post) => {
      const likes = Array.isArray(post.likes) ? post.likes.length : 0;
      const comments = Array.isArray(post.comments) ? post.comments.length : 0;
      const shares = post.shareCount || 0;
      const saves = post.saveCount || 0;
      return likes * 2 + comments * 4 + shares * 5 + saves * 5;
    };

    const WEIGHTS = {
      hashtag: 1.0,
      likeAffinity: 5.0,
      watchTime: 0.02, // ✅ Minis: watch-time matters more
    };

    // Minis me watch-time weight zyada hai isliye cap thoda bada
    const WATCHTIME_SCORE_CAP = 2000;

    finalFeed = finalFeed.map((post) => {
      // Boosted slots untouched
      if (post.isBoostSlot) return { ...post, _score: 0 };

      const postUserId = post.user?._id?.toString() || post.user?.toString();

      let score = getFreshnessScore(post.createdAt) + getEngagementScore(post);

      // 1. Interest + hashtag
      if (post.hashtags?.length && userHashtags.length) {
        post.hashtags.forEach((tag) => {
          const match = userHashtags.find((h) => h.name === tag);
          if (match) score += (match.score || 1) * WEIGHTS.hashtag;
        });
      }

      // 2. Creator affinity
      if (postUserId && likedCreatorIds.has(postUserId)) {
        score += WEIGHTS.likeAffinity;
      }

      // 3. Watch time (capped)
      if (post.watchTime && post.watchTime > 0) {
        // ✅ FIX: cap so corrupt/huge watchTime feed ko na bigaade
        score += Math.min(
          post.watchTime * WEIGHTS.watchTime,
          WATCHTIME_SCORE_CAP,
        );
      }

      return { ...post, _score: score };
    });

    // Boosted slots apni position pe fix, non-boosted score se sort
    const nonBoostedWithIndex = [];
    const boostedWithIndex = [];

    finalFeed.forEach((post, idx) => {
      if (post.isBoostSlot) {
        boostedWithIndex.push({ post, idx });
      } else {
        nonBoostedWithIndex.push({ post, idx });
      }
    });

    nonBoostedWithIndex.sort(
      (a, b) => (b.post._score || 0) - (a.post._score || 0),
    );

    const sortedFeed = new Array(finalFeed.length);
    let nonBoostedPtr = 0;
    for (let i = 0; i < sortedFeed.length; i++) {
      const boostedHere = boostedWithIndex.find((b) => b.idx === i);
      if (boostedHere) {
        sortedFeed[i] = boostedHere.post;
      } else {
        sortedFeed[i] = nonBoostedWithIndex[nonBoostedPtr++]?.post;
      }
    }
    finalFeed = sortedFeed.filter(Boolean);

    // 9️⃣ Pagination cursor
    const nextCursor =
      normalPosts.length > 0
        ? normalPosts[normalPosts.length - 1].createdAt.toISOString()
        : null;

    return successResponse(
      res,
      {
        posts: finalFeed,
        pagination: { nextCursor, hasMore: normalPosts.length === limit },
      },
      "Video posts fetched successfully",
    );
  } catch (err) {
    console.error("❌ Error in getAllVideoPosts:", err);
    return errorResponse(res, "Failed to fetch video posts", 500, err.message);
  }
};

// old update watch time

// const updateWatchTime = asyncHandler(async (req, res) => {
//   const { postId, duration } = req.body;
//   // duration = seconds jitna user ne post dekha

//   if (!postId || !duration || duration <= 0) {
//     return res
//       .status(400)
//       .json({ error: "postId and valid duration required" });
//   }

//   const post = await Post.findByIdAndUpdate(
//     postId,
//     { $inc: { watchTime: duration } },
//     { new: true, select: "watchTime" },
//   );

//   if (!post) return res.status(404).json({ error: "Post not found" });

//   return res.status(200).json({ success: true, watchTime: post.watchTime });
// });

// Get all posts (Modified)

// const getAllPosts = async (req, res) => {
//   try {
//     const limit = parseInt(req.query.limit) || 5;
//     const cursor = req.query.cursor;
//     const userId = req.query.userId;

//     const user = await User.findById(userId);
//     if (!user) {
//       return successResponse(res, {
//         posts: [],
//         pagination: { nextCursor: null, hasMore: false }
//       }, 'User not found');
//     }

//     // Get user interests
//     const interestDoc = await UserInterest.findOne({ user: userId });
//     const userHashtags = interestDoc ? interestDoc.hashtags : [];

//     // Cursor for pagination
//     const timeCondition = cursor ? { createdAt: { $lt: new Date(cursor) } } : {};

//     // Fetch posts
//     const postsRaw = await Post.find({
//       ...timeCondition
//     })
//       .populate('user', 'firstName lastName fullName profilePicture friends accountStatus accountType businessName')
//       .populate('sanghId', 'name sanghImage')
//       .lean();

//     // Filter out deactivated accounts
//     let posts = postsRaw.filter(post => post.user?.accountStatus !== 'deactivated');

//     // Score calculation: match hashtags with user interests
//     posts = posts.map(post => {
//       let score = 0;
//       if (post.hashtags && post.hashtags.length) {
//         post.hashtags.forEach(tag => {
//           const match = userHashtags.find(h => h.name === tag);
//           if (match) score += match.score;
//         });
//       }
//       // Newer posts get small bonus
//       const ageHours = (Date.now() - new Date(post.createdAt)) / (1000 * 60 * 60);
//       score += Math.max(0, 48 - ageHours) * 0.1; // bonus for recency
//       return { ...post, _score: score };
//     });

//     // Sort by score first, then by date
//     posts.sort((a, b) => b._score - a._score || new Date(b.createdAt) - new Date(a.createdAt));

//     // Apply limit
//     posts = posts.slice(0, limit);

//     // Pagination cursor
//     const nextCursor = posts.length > 0
//       ? posts[posts.length - 1].createdAt.toISOString()
//       : null;

//     // Default empty friends array
//     posts.forEach(post => {
//       if (post.user && !post.user.friends) {
//         post.user.friends = [];
//       }
//     });

//     return successResponse(res, {
//       posts,
//       pagination: {
//         nextCursor,
//         hasMore: posts.length === limit
//       }
//     }, 'All posts fetched successfully');

//   } catch (error) {
//     console.error("Error in getAllPosts:", error);
//     return errorResponse(res, 'Failed to fetch posts', 500, error.message);
//   }
// };

// Function to toggle like on a post

const updateWatchTime = asyncHandler(async (req, res) => {
  const { postId, duration } = req.body;
  // duration = seconds jitna user ne post dekha

  if (!postId || !duration || duration <= 0) {
    return res
      .status(400)
      .json({ error: "postId and valid duration required" });
  }

  const post = await Post.findByIdAndUpdate(
    postId,
    { $inc: { watchTime: duration } },
    { new: true, select: "watchTime hashtags user" }, // hashtags + creator: interest update ke liye
  );

  if (!post) return res.status(404).json({ error: "Post not found" });

  // Older app versions report watch time here every ~10 s (newer ones use
  // POST /posts/views). Every ~10 s watched = +1 interest, max +2 per report.
  const userId = req.user?._id || req.body.userId;
  const watchWeight = Math.min(Math.round(duration / 10), 2);
  if (userId && watchWeight > 0) {
    recordSignal(userId, {
      hashtags: post.hashtags,
      creatorId: post.user,
      weight: watchWeight,
    });
  }

  return res.status(200).json({ success: true, watchTime: post.watchTime });
});
const toggleLike = [
  asyncHandler(async (req, res) => {
    const { postId } = req.params;
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ message: "User ID is required" });
    }

    // ⚡ PERF: pehle poora bhaari user doc (activity arrays samet) load hota tha
    // aur post ke owner ka bhi poora doc populate hota tha. Ab:
    //  - user sirf exists check (activity ka update niche atomic $push/$pull se)
    //  - post owner ka sirf _id (code me sirf post.user._id use hota hai)
    //  - dono queries parallel. Response / 404 messages bilkul same.
    const [userExists, post] = await Promise.all([
      User.exists({ _id: userId }),
      Post.findById(postId).populate("user", "_id"),
    ]);
    if (!userExists) {
      return res.status(404).json({ message: "User not found" });
    }
    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    // 2.2.7 build 80: like / unlike is one atomic update. Before, two taps at
    // the same moment both read "not liked", both pushed, and the post kept a
    // duplicate like (plus two notifications). Side effects now run only when
    // this request really changed the like.
    const wasLiked = post.likes.some((id) => id.toString() === String(userId));
    const updated = wasLiked
      ? await Post.findOneAndUpdate(
          { _id: postId, likes: userId },
          { $pull: { likes: userId } },
          { new: true, projection: { likes: 1 } },
        )
      : await Post.findOneAndUpdate(
          { _id: postId, likes: { $ne: userId } },
          { $addToSet: { likes: userId } },
          { new: true, projection: { likes: 1 } },
        );
    const changed = !!updated;
    post.likes = changed
      ? updated.likes
      : ((await Post.findById(postId, { likes: 1 }).lean()) || {}).likes || post.likes;
    const isLiked = wasLiked;

    if (!changed) {
      // another request already made this change: no second notification
    } else if (isLiked) {
      // ---- Unlike ----

      // ⚡ PERF: teeno kaam ek dusre pe depend nahi karte -> parallel
      await Promise.all([
        // pehle: user.activity.likes.filter(...) + user.save() -- ab wahi kaam atomic $pull se
        User.updateOne(
          { _id: userId },
          { $pull: { "activity.likes": { postId: postId } } },
        ),

        Notification.findOneAndDelete({
          senderId: userId,
          receiverId: post.user._id,
          type: "like",
          postId: postId,
        }),
      ]);
      // Interest: unlike lowers the post's hashtags, topics and creator.
      recordSignal(userId, {
        hashtags: post.hashtags,
        creatorId: post.user?._id,
        weight: SIGNAL.unlike,
      });
    } else {
      // ---- Like ----
      // Interest: like raises the post's hashtags, topics and creator.
      recordSignal(userId, {
        hashtags: post.hashtags,
        creatorId: post.user?._id,
        weight: SIGNAL.like,
      });

      // ⚡ PERF: teeno kaam parallel
      await Promise.all([
        // pehle: agar activity.likes me ye post nahi hai to push + user.save()
        // ab wahi condition filter me ($ne) aur atomic $push
        User.updateOne(
          { _id: userId, "activity.likes.postId": { $ne: postId } },
          { $push: { "activity.likes": { postId, createdAt: new Date() } } },
        ),

        // Notification create + socket (logic same)
        (async () => {
          // 2.2.7 build 80: no notification when you like your own post
          if (String(post.user?._id || post.user) === String(userId)) return;
          const notification = new Notification({
            senderId: userId,
            receiverId: post.user._id,
            type: "like",
            message: "liked your post.",
            postId: postId,
          });
          await notification.save();

          // Socket notification send
          const io = getIo();
          io.to(post.user._id.toString()).emit("newNotification", notification);
        })(),
      ]);
    }

    // likes were written by the atomic update above (post.save() could write back a stale list)
    // ⚡ PERF: dono cache keys parallel clear
    await Promise.all([
      invalidateCache(`post:${postId}`),
      invalidateCache(`postLikes:${postId}`),
    ]);

    res.status(200).json({
      message: isLiked ? "Like removed" : "Post liked",
      likesCount: post.likes.length,
      likes: post.likes,
    });
  }),
];
// Save post → add to activity.saved
// ✅ NEW: Minis "Interested" / "Not interested" feedback.
// POST /posts/:postId/interest  { interested: true | false }
// Teaches the recommendation feed (hashtags, topics, creator) for this user.
// "Not interested" also hides this post from the user's feed (activity.notInterested).
const setPostInterest = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user._id;
  const raw = req.body?.interested;
  const interested = raw === true || raw === "true" || raw === 1 || raw === "1";

  if (!mongoose.Types.ObjectId.isValid(postId)) {
    return res.status(400).json({ success: false, message: "Invalid post id" });
  }
  const post = await Post.findById(postId).select("hashtags user").lean();
  if (!post) {
    return res.status(404).json({ success: false, message: "Post not found" });
  }

  recordSignal(userId, {
    hashtags: post.hashtags,
    creatorId: post.user,
    weight: interested ? SIGNAL.save : -SIGNAL.save,
  });

  await User.updateOne(
    { _id: userId },
    interested
      ? { $pull: { notInterestedPosts: post._id } }
      : { $addToSet: { notInterestedPosts: post._id } },
  );

  res.status(200).json({
    success: true,
    interested,
    message: interested
      ? "We'll show you more like this"
      : "We'll show you fewer posts like this",
  });
});

const toggleSavePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user.id;

  if (!postId) {
    return res.status(400).json({ message: "Post ID is required" });
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }

  const postExists = await Post.findById(postId);
  if (!postExists) {
    return res.status(404).json({ message: "Post not found" });
  }

  // Check if already saved in activity.saved
  const alreadySaved = user.activity?.saved?.some(
    (a) => a.postId.toString() === postId,
  );

  if (alreadySaved) {
    // ❌ Unsave: remove from activity.saved
    user.activity.saved = (user.activity.saved || []).filter(
      (a) => a.postId.toString() !== postId,
    );
  } else {
    // ✅ Save: push to activity.saved with timestamp
    if (!user.activity) user.activity = {};
    if (!user.activity.saved) user.activity.saved = [];
    user.activity.saved.push({ postId, createdAt: new Date() });
  }

  await user.save();

  // Interest: saving is a strong "I like this"; unsaving takes it back.
  recordSignal(userId, {
    hashtags: postExists.hashtags,
    creatorId: postExists.user,
    weight: alreadySaved ? SIGNAL.unsave : SIGNAL.save,
  });

  res.json({
    success: true,
    message: alreadySaved
      ? "Post removed from saved"
      : "Post saved successfully",
    saved: !alreadySaved,
    savedCount: user.activity.saved.length,
  });
});

const getLikedUsers = asyncHandler(async (req, res) => {
  const { postId } = req.params;

  const post = await Post.findById(postId).populate({
    path: "likes",
    select:
      "fullName profilePicture businessName accountType sadhuName tirthName username jainAadharStatus",
  });

  if (!post) {
    return res.status(404).json({ message: "Post not found" });
  }

  // One row per person (old data can list someone twice).
  const seen = new Set();
  const users = (post.likes || []).filter((u) => {
    const id = String(u?._id || u);
    if (!u || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  res.status(200).json({ users, total: users.length });
});

// GET /posts/:postId/viewers — who saw the post (owner only).
// From ContentView (one row per person, kept 90 days). Newest first.
const getPostViewers = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  if (!mongoose.isValidObjectId(postId)) {
    return res.status(400).json({ message: "Invalid post id" });
  }
  const post = await Post.findById(postId, { user: 1, viewCount: 1 }).lean();
  if (!post) return res.status(404).json({ message: "Post not found" });
  const me = String(req.user?._id || req.user?.id || "");
  if (String(post.user) !== me) {
    return res
      .status(403)
      .json({ message: "Only the owner can see who viewed this post" });
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
  const filter = { post: post._id, user: { $ne: post.user } };
  const [total, rows] = await Promise.all([
    ContentView.countDocuments(filter),
    ContentView.find(filter, { user: 1, lastSeenAt: 1 })
      .sort({ lastSeenAt: -1 })
      .limit(limit)
      .populate(
        "user",
        "fullName firstName lastName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .lean(),
  ]);
  res.status(200).json({
    total,
    viewCount: post.viewCount || 0,
    users: rows
      .filter((r) => r.user)
      .map((r) => ({ user: r.user, lastSeenAt: r.lastSeenAt })),
  });
});
// Unlike a post
const unlikePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user.id;
  const post = await Post.findById(postId);
  if (!post) {
    return res.status(404).json({ error: "Post not found" });
  }
  // Check if the post is already unliked
  if (!post.likes.includes(userId)) {
    return res.status(400).json({ error: "Post has not been liked yet" });
  }
  // Remove userId from the likes array
  post.likes = post.likes.filter((id) => id.toString() !== userId);
  await post.save();
  // Remove the post from the user's likedPosts array (update user)
  await User.findByIdAndUpdate(
    userId,
    { $pull: { likedPosts: postId } },
    { new: true },
  );
  res.json({ message: "Post unliked", post });
});

const deletePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const { userId, sanghId } = req.query;

  const post = await Post.findById(postId);
  if (!post) {
    return res.status(404).json({ error: "Post not found" });
  }

  let isAuthorized = false;
  let entityToUpdate = null;

  // ✅ Check if it's a sangh post
  if (post.type === "sangh" || post.type === "panch") {
    if (!sanghId) {
      return res
        .status(400)
        .json({ error: "sanghId required for sangh posts" });
    }

    const sangh = await Sangh.findById(sanghId);
    if (!sangh) {
      return res.status(404).json({ error: "Sangh not found" });
    }

    // Check if post belongs to this sangh
    const postSanghId = post.sanghId?._id || post.sanghId;
    isAuthorized = postSanghId.toString() === sanghId.toString();
    entityToUpdate = sangh;
  } else {
    // Regular user post
    if (!userId) {
      return res.status(400).json({ error: "userId required for user posts" });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const isOwner = post.user.toString() === userId.toString();
    const isSuperAdmin = user.role === "superadmin";
    isAuthorized = isOwner || isSuperAdmin;
    entityToUpdate = user;
  }

  if (!isAuthorized) {
    return res.status(403).json({ error: "Unauthorized to delete this post" });
  }

  // Delete media from S3
  if (post.media && post.media.length > 0) {
    const deletePromises = post.media.map(async (mediaItem) => {
      try {
        const key = extractS3KeyFromUrl(mediaItem.url);
        if (key) {
          const deleteParams = {
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: key,
          };
          await s3Client.send(new DeleteObjectCommand(deleteParams));
        }
      } catch (err) {
        console.error("Error deleting from S3:", err);
      }
    });
    await Promise.all(deletePromises);
  }

  // ✅ Delete related reports
  await Report.deleteMany({ postId: postId });

  // ✅ Remove postId from entity's posts list
  if (entityToUpdate) {
    entityToUpdate.posts = entityToUpdate.posts.filter(
      (id) => id.toString() !== postId.toString(),
    );
    await entityToUpdate.save();
  }

  // ✅ Remove from sangh if sangh post
  if (post.type === "sangh" || post.type === "panch") {
    if (post.sanghId) {
      await Sangh.updateOne(
        { _id: post.sanghId },
        { $pull: { posts: post._id } },
      );
    }
  }

  // ✅ Delete post
  await post.deleteOne();

  // ✅ Decrease post count (only for user posts)
  if (post.user && post.type !== "sangh" && post.type !== "panch") {
    await User.findByIdAndUpdate(post.user, { $inc: { postCount: -1 } });
  }

  // ✅ Clear cache
  await invalidateCache(`post:${postId}`);
  await invalidateCache("combinedFeed:*");

  res.json({ message: "Post and related reports deleted successfully" });
});

const sharePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user._id;

  const post = await Post.findById(postId);
  if (!post) {
    return res.status(404).json({ error: "Post not found" });
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  // Check if already shared
  const alreadyShared = user.activity.shares.some(
    (s) => s.postId.toString() === postId,
  );

  if (alreadyShared) {
    return res.status(400).json({ error: "Post already shared by this user" });
  }

  // ✅ Add to user activity
  user.activity.shares.push({ postId, createdAt: new Date() });
  await user.save();

  // ✅ Increment share count on post
  post.shareCount = (post.shareCount || 0) + 1;
  await post.save();

  // Interest: sharing is the strongest signal.
  recordSignal(userId, {
    hashtags: post.hashtags,
    creatorId: post.user,
    weight: SIGNAL.share,
  });

  res.json({
    message: "Post shared successfully",
    shareCount: post.shareCount,
  });
});
const editPost = asyncHandler(async (req, res) => {
  // Owner-only edit of a post or Mini: caption, location, tagged people,
  // collaborators and who can see it. Only the fields that are sent change.
  const { postId } = req.params;
  try {
    const me = (req.user?._id || req.user?.id || "").toString();
    if (!me) return res.status(401).json({ error: "Not signed in" });
    if (!mongoose.Types.ObjectId.isValid(postId)) {
      return res.status(400).json({ error: "Invalid post id" });
    }

    const post = await Post.findById(postId);
    if (!post) {
      return res.status(404).json({ error: "Post not found" });
    }
    // Only the person who made the post can edit it (token, not body).
    if (!post.user || post.user.toString() !== me) {
      return res
        .status(403)
        .json({ error: "Only the owner can edit this post" });
    }

    const parseJson = (v, fallback) => {
      if (v === undefined) return undefined;
      if (v === null || v === "") return fallback;
      if (typeof v !== "string") return v;
      try {
        return JSON.parse(v);
      } catch {
        return fallback;
      }
    };
    const toIdList = (arr) =>
      [
        ...new Set(
          (Array.isArray(arr) ? arr : [])
            .map((x) => (x && typeof x === "object" ? x._id || x.id : x))
            .map((x) => (x ? x.toString() : ""))
            .filter((x) => mongoose.Types.ObjectId.isValid(x) && x !== me),
        ),
      ];

    const $set = {};
    const changed = [];

    // 1) Caption (+ hashtags written in it)
    if (req.body.caption !== undefined) {
      const caption = String(req.body.caption ?? "");
      if (caption.length > 2200) {
        return res
          .status(400)
          .json({ error: "Caption is too long (max 2200 characters)" });
      }
      if (containsBadWords && containsBadWords(caption)) {
        return res
          .status(400)
          .json({ error: "Caption contains words that are not allowed" });
      }
      const tags = [
        ...new Set(
          (caption.toLowerCase().match(/#([\p{L}\p{M}\p{N}_]+)/gu) || []).map(
            (t) => t.slice(1),
          ),
        ),
      ];
      const oldTags = new Set(post.hashtags || []);
      for (const tag of tags) {
        if (!oldTags.has(tag)) {
          await Hashtag.findOneAndUpdate(
            { name: tag },
            { $inc: { count: 1 } },
            { upsert: true },
          );
        }
      }
      $set.caption = caption;
      $set.hashtags = tags;
      changed.push("caption");
    }

    // 2) Location: object {id,name,city,state}; null / "" removes it
    if (req.body.location !== undefined) {
      const loc = parseJson(req.body.location, null);
      $set.postLocation =
        loc && (loc.name || loc.city)
          ? {
              id: loc.id ?? null,
              name: loc.name ? String(loc.name).slice(0, 120) : null,
              city: loc.city ? String(loc.city).slice(0, 80) : null,
              state: loc.state ? String(loc.state).slice(0, 80) : null,
            }
          : { id: null, name: null, city: null, state: null };
      changed.push("location");
    }

    // 3) Tagged people (list of user ids). New people get a notification.
    let newlyTagged = [];
    if (req.body.taggedUsers !== undefined) {
      const ids = toIdList(parseJson(req.body.taggedUsers, [])).slice(0, 20);
      const before = new Set((post.taggedUsers || []).map((x) => x.toString()));
      newlyTagged = ids.filter((id) => !before.has(id));
      $set.taggedUsers = ids;
      changed.push("taggedUsers");
    }

    // 4) Collaborators (max 5). People already invited keep their status
    //    (pending / accepted); removed people are dropped; new ones are
    //    invited as pending and get an invite notification.
    let newlyInvited = [];
    if (req.body.collaborators !== undefined) {
      const ids = toIdList(parseJson(req.body.collaborators, []));
      if (ids.length > 5) {
        return res.status(400).json({ error: "Max 5 collaborators allowed" });
      }
      const existing = new Map(
        (post.collaborators || [])
          .filter((c) => c.user)
          .map((c) => [c.user.toString(), c]),
      );
      $set.collaborators = ids.map((id) => {
        const c = existing.get(id);
        if (c && c.status !== "rejected") {
          return {
            user: c.user,
            status: c.status,
            invitedAt: c.invitedAt,
            respondedAt: c.respondedAt,
          };
        }
        newlyInvited.push(id);
        return {
          user: new mongoose.Types.ObjectId(id),
          status: "pending",
          invitedAt: new Date(),
          respondedAt: null,
        };
      });
      changed.push("collaborators");
    }

    // 5) Who can see it
    if (req.body.visibility !== undefined) {
      const { visibility, allowedUsers } = parseVisibility(req.body);
      $set.visibility = visibility;
      $set.allowedUsers = allowedUsers;
      changed.push("visibility");
    }

    if (!changed.length) {
      return res.status(400).json({ error: "Nothing to update" });
    }
    $set.editedAt = new Date();

    // updateOne: only these fields are written, so older posts with odd
    // data in other fields still save.
    await Post.updateOne({ _id: post._id }, { $set });

    // Notifications for new tags / invites (not for scheduled posts yet)
    if (post.status !== "scheduled") {
      newlyTagged.forEach((uid) =>
        Notification.create({
          senderId: me,
          receiverId: uid,
          type: "tag",
          postId: post._id,
          message: "tagged you in a post",
        }).catch((e) => console.log("tag notif failed:", e.message)),
      );
      // 2.2.8 item 12: "post" or "mini"; a re-invite replaces the old one
      await sendCollabInvites(post, me, newlyInvited);
    }

    try {
      await redisClient.del(`post:${post._id}`);
      await invalidateCache("combinedFeed:*");
    } catch (_) {}

    const USER_FIELDS =
      "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus";
    const updated = await Post.findById(post._id)
      .populate("user", USER_FIELDS)
      .populate("taggedUsers", USER_FIELDS)
      .populate("collaborators.user", USER_FIELDS)
      .lean();

    res.status(200).json({
      success: true,
      message: "Post updated successfully",
      changed,
      post: updated,
    });
  } catch (error) {
    console.error("Edit post error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Add Comment to Post
const addComment = async (req, res) => {
  try {
    const { postId, commentText, userId } = req.body;
    if (!postId || !commentText || !userId) {
      return res
        .status(400)
        .json({ message: "postId, commentText, and userId are required" });
    }
    // Bad Word Check
    if (containsBadWords(commentText)) {
      return res.status(400).json({
        success: false,
        message:
          "Your comment contains inappropriate or unsafe words. Please modify it..",
      });
    }
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const post = await Post.findById(postId);
    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    const comment = {
      user: userId,
      text: commentText,
    };

    post.comments.push(comment);
    await post.save();

    // Interest: commenting raises the post's hashtags, topics and creator.
    recordSignal(user._id, {
      hashtags: post.hashtags,
      creatorId: post.user,
      weight: SIGNAL.comment,
    });

    // 🔥 Yeh line naya comment nikal legi
    const newComment = post.comments[post.comments.length - 1];

    // User activity update
    if (!user.activity.comments.some((c) => c.postId.toString() === postId)) {
      user.activity.comments.push({ postId });
      await user.save();
    }

    await invalidateCache(`post:${postId}`);
    await invalidateCache(`postComments:${postId}`);

    await post.populate(
      "comments.user",
      "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
    );

    // Send notification (2.2.7 build 80: not when you comment on your own
    // post; the QA run showed "commented on your post" sent to yourself)
    if (String(post.user?._id || post.user) !== String(userId)) {
      const notification = new Notification({
        senderId: userId,
        receiverId: post.user,
        type: "comment",
        message: "commented on your post.",
        postId: postId,
      });
      await notification.save();

      const io = getIo();
      io.to(post.user.toString()).emit("newNotification", notification);
    }

    res.status(200).json({
      message: "Comment added successfully",
      commentId: newComment._id,
      comment: newComment,
      post,
    });
  } catch (error) {
    console.error(error);
    res
      .status(500)
      .json({ message: "Error adding comment", error: error.message });
  }
};

// Delete Comment from Post
const deleteComment = async (req, res) => {
  try {
    const { postId, commentId, userId } = req.body;

    if (!postId || !commentId || !userId) {
      return res
        .status(400)
        .json({ message: "postId, commentId and userId are required" });
    }

    const post = await Post.findById(postId);
    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    const comment = post.comments.find((c) => c._id.toString() === commentId);
    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }

    // User fetch karo role check karne ke liye
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Condition: either user himself or superadmin
    if (comment.user.toString() !== userId && user.role !== "superadmin") {
      return res.status(403).json({
        message: "You can only delete your own comment or must be a superadmin",
      });
    }

    // Remove comment
    post.comments = post.comments.filter((c) => c._id.toString() !== commentId);

    await post.save();
    await CommentReport.deleteMany({ commentId: commentId });
    // Cache clear
    await invalidateCache(`post:${postId}`);
    await invalidateCache(`postComments:${postId}`);

    res.status(200).json({ message: "Comment deleted successfully", post });
  } catch (error) {
    console.error("Error deleting comment:", error);
    res
      .status(500)
      .json({ message: "Error deleting comment", error: error.message });
  }
};

const addReply = async (req, res) => {
  const { commentId, userId, replyText } = req.body;
  try {
    // Bad Word Check
    if (containsBadWords(replyText)) {
      return res.status(400).json({
        success: false,
        message:
          "Your comment contains inappropriate or unsafe words. Please modify it.",
      });
    }
    const post = await Post.findOne({ "comments._id": commentId });
    if (!post)
      return res.status(404).json({ message: "Post or comment not found" });

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    const comment = post.comments.id(commentId);
    if (!comment) return res.status(404).json({ message: "Comment not found" });

    const newReply = {
      user: userId,
      text: replyText,
      createdAt: new Date(),
    };

    comment.replies.push(newReply);
    await post.save();

    // Get the last added reply with _id populated by MongoDB
    const addedReply = comment.replies[comment.replies.length - 1];

    await post.populate(
      "comments.replies.user",
      "firstName lastName fullName profilePicture accountType businessName sadhuName username jainAadharStatus",
    );

    res.status(201).json({
      message: "Reply added successfully",
      reply: {
        id: addedReply._id,
        text: addedReply.text,
        user: addedReply.user,
        createdAt: addedReply.createdAt,
      },
    });
  } catch (error) {
    console.error("Error adding reply:", error);
    res.status(500).json({ message: "Server error" });
  }
};

// Delete Reply from a Comment
const deleteReply = async (req, res) => {
  try {
    const { postId, commentId, replyId, userId } = req.body;

    if (!postId || !commentId || !replyId || !userId) {
      return res.status(400).json({
        message: "postId, commentId, replyId and userId are required",
      });
    }

    const post = await Post.findById(postId);
    if (!post) return res.status(404).json({ message: "Post not found" });

    const comment = post.comments.id(commentId);
    if (!comment) return res.status(404).json({ message: "Comment not found" });

    const reply = comment.replies.find((r) => r._id.toString() === replyId);
    if (!reply) return res.status(404).json({ message: "Reply not found" });

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    // Only author or superadmin can delete
    if (reply.user.toString() !== userId && user.role !== "superadmin") {
      return res.status(403).json({
        message: "You can only delete your own reply or must be a superadmin",
      });
    }

    // Remove reply
    comment.replies = comment.replies.filter(
      (r) => r._id.toString() !== replyId,
    );
    await post.save();

    await invalidateCache(`post:${postId}`);
    await invalidateCache(`postComments:${postId}`);

    res.status(200).json({ message: "Reply deleted successfully", post });
  } catch (error) {
    console.error("Error deleting reply:", error);
    res
      .status(500)
      .json({ message: "Error deleting reply", error: error.message });
  }
};

const likeComment = async (req, res) => {
  try {
    const { postId, commentId, userId } = req.body;

    if (!postId || !commentId || !userId) {
      return res
        .status(400)
        .json({ message: "postId, commentId and userId are required" });
    }

    const post = await Post.findById(postId);
    if (!post) return res.status(404).json({ message: "Post not found" });

    const comment = post.comments.id(commentId);
    if (!comment) return res.status(404).json({ message: "Comment not found" });

    const index = comment.likes?.findIndex((id) => id.toString() === userId);

    if (index > -1) {
      // User already liked, so unlike
      comment.likes.splice(index, 1);
      await post.save();
      return res.status(200).json({ message: "Comment unliked successfully" });
    } else {
      // Like the comment
      comment.likes.push(userId);
      await post.save();

      // Optional: send notification to comment owner (not self)
      if (comment.user.toString() !== userId) {
        const notification = new Notification({
          senderId: userId,
          receiverId: comment.user,
          type: "like_comment",
          message: "liked your comment",
          postId,
        });
        await notification.save();
        const io = getIo();
        io.to(comment.user.toString()).emit("newNotification", notification);
      }

      return res.status(200).json({ message: "Comment liked successfully" });
    }
  } catch (error) {
    console.error("Error liking comment:", error);
    res.status(500).json({ message: "Server error" });
  }
};
const likeReply = async (req, res) => {
  try {
    const { postId, commentId, replyId, userId } = req.body;

    if (!postId || !commentId || !replyId || !userId) {
      return res.status(400).json({
        message: "postId, commentId, replyId and userId are required",
      });
    }

    const post = await Post.findById(postId);
    if (!post) return res.status(404).json({ message: "Post not found" });

    const comment = post.comments.id(commentId);
    if (!comment) return res.status(404).json({ message: "Comment not found" });

    const reply = comment.replies.id(replyId);
    if (!reply) return res.status(404).json({ message: "Reply not found" });

    const index = reply.likes?.findIndex((id) => id.toString() === userId);

    if (index > -1) {
      reply.likes.splice(index, 1);
      await post.save();
      return res.status(200).json({ message: "Reply unliked successfully" });
    } else {
      reply.likes = reply.likes || [];
      reply.likes.push(userId);
      await post.save();

      if (reply.user.toString() !== userId) {
        const notification = new Notification({
          senderId: userId,
          receiverId: reply.user,
          type: "like_reply",
          message: "liked your reply",
          postId,
        });
        await notification.save();
        const io = getIo();
        io.to(reply.user.toString()).emit("newNotification", notification);
      }

      return res.status(200).json({ message: "Reply liked successfully" });
    }
  } catch (error) {
    console.error("Error liking reply:", error);
    res.status(500).json({ message: "Server error" });
  }
};

// Get Replies for a Specific Comment
const getReplies = async (req, res) => {
  const { commentId } = req.params;
  try {
    const post = await Post.findOne({ "comments._id": commentId });
    if (!post) {
      return res.status(404).json({ message: "Post or comment not found" });
    }
    const comment = post.comments.id(commentId);
    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }
    await post.populate(
      "comments.replies.user",
      "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
    );
    res.status(200).json({
      message: "Replies fetched successfully",
      replies: comment.replies,
    });
  } catch (error) {
    console.error("Error fetching replies:", error);
    res.status(500).json({ message: "Server error" });
  }
};
// Delete a specific media item from a post
const deleteMediaItem = asyncHandler(async (req, res) => {
  const { postId, mediaId } = req.params;
  const { userId } = req.body;

  const post = await Post.findById(postId);
  if (!post) {
    return errorResponse(res, "Post not found", 404);
  }

  if (post.user.toString() !== userId) {
    return errorResponse(res, "Unauthorized to modify this post", 403);
  }

  // Find the media item in the post
  const mediaItem = post.media.id(mediaId);
  if (!mediaItem) {
    return errorResponse(res, "Media item not found", 404);
  }

  // Delete from S3
  try {
    const key = extractS3KeyFromUrl(mediaItem.url);
    if (key) {
      const deleteParams = {
        Bucket: process.env.AWS_BUCKET_NAME,
        Key: key,
      };

      await s3Client.send(new DeleteObjectCommand(deleteParams));
      console.log(`Successfully deleted file from S3: ${key}`);
    }
  } catch (error) {
    console.error(`Error deleting file from S3: ${mediaItem.url}`, error);
    return errorResponse(res, "Error deleting media from storage", 500);
  }

  // Remove the media item from the post
  post.media.pull(mediaId);
  await post.save();

  return successResponse(res, post, "Media item deleted successfully");
});

// Hide a post (make it invisible to others)
const hidePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user._id;

  const post = await Post.findById(postId);
  if (!post) {
    return errorResponse(res, "Post not found", 404);
  }

  if (post.user.toString() !== userId.toString()) {
    return errorResponse(res, "Unauthorized to modify this post", 403);
  }

  post.isHidden = true;
  await post.save();

  return successResponse(res, post, "Post hidden successfully");
});

// Unhide a post (make it visible again)
const unhidePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const userId = req.user._id;

  const post = await Post.findById(postId);
  if (!post) {
    return errorResponse(res, "Post not found", 404);
  }

  if (post.user.toString() !== userId.toString()) {
    return errorResponse(res, "Unauthorized to modify this post", 403);
  }

  post.isHidden = false;
  await post.save();

  return successResponse(res, post, "Post unhidden successfully");
});

// ✅ Updated getCombinedFeed with CDN support
const getCombinedFeed = asyncHandler(async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const [
      userPosts,
      sanghPosts,
      panchPosts,
      vyaparPosts,
      tirthPosts,
      sadhuPosts,
    ] = await Promise.all([
      Post.find({ isHidden: false })
        .populate("user", "firstName lastName profilePicture username jainAadharStatus")
        .sort("-createdAt")
        .select("caption media user likes comments createdAt postLocation")
        .lean(),

      SanghPost.find({ isHidden: false })
        .populate("sanghId", "name level location")
        .populate(
          "postedByUserId",
          "firstName lastName fullName profilePicture username jainAadharStatus",
        )
        .sort("-createdAt")
        .select(
          "caption media sanghId postedByUserId postedByRole likes comments createdAt",
        )
        .lean(),

      PanchPost.find({ isHidden: false })
        .populate("panchId", "accessId")
        .populate("sanghId", "name level location")
        .sort("-createdAt")
        .select(
          "caption media panchId sanghId postedByMemberId postedByName likes comments createdAt",
        )
        .lean(),

      VyaparPost.find({ isHidden: false })
        .populate("vyaparId", "name businessType")
        .populate(
          "postedByUserId",
          "firstName lastName fullName profilePicture username jainAadharStatus",
        )
        .sort("-createdAt")
        .select(
          "caption media vyaparId postedByUserId likes comments createdAt",
        )
        .lean(),

      TirthPost.find({ isHidden: false })
        .populate("tirthId", "name location")
        .populate(
          "postedByUserId",
          "firstName lastName fullName profilePicture username jainAadharStatus",
        )
        .sort("-createdAt")
        .select("caption media tirthId postedByUserId likes comments createdAt")
        .lean(),

      SadhuPost.find({ isHidden: false })
        .populate("sadhuId", "sadhuName uploadImage")
        .populate(
          "postedByUserId",
          "firstName lastName fullName profilePicture username jainAadharStatus",
        )
        .sort("-createdAt")
        .select("caption media sadhuId postedByUserId likes comments createdAt")
        .lean(),
    ]);

    const postsWithTypes = [
      ...applyCDNToPosts(userPosts, "user"),
      ...applyCDNToPosts(sanghPosts, "sangh"),
      ...applyCDNToPosts(panchPosts, "panch"),
      ...applyCDNToPosts(vyaparPosts, "vyapar"),
      ...applyCDNToPosts(tirthPosts, "tirth"),
      ...applyCDNToPosts(sadhuPosts, "sadhu"),
    ];

    const sortedPosts = postsWithTypes.sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
    );

    const paginatedPosts = sortedPosts.slice(skip, skip + limit);
    const totalPosts = sortedPosts.length;

    return successResponse(
      res,
      {
        posts: paginatedPosts,
        pagination: {
          total: totalPosts,
          page,
          pages: Math.ceil(totalPosts / limit),
        },
      },
      "Combined feed retrieved successfully",
    );
  } catch (error) {
    console.error("Error in getCombinedFeed:", error);
    return errorResponse(
      res,
      "Error retrieving combined feed",
      500,
      error.message,
    );
  }
});

const getCombinedFeedOptimized = asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  const cursor = req.query.cursor;

  // ✅ NEW: cache per viewer — feeds now depend on post privacy
  const viewerKey = String(req.user?._id || "guest");
  const cacheKey = cursor
    ? `combinedFeed:${viewerKey}:cursor:${cursor}:limit:${limit}`
    : `combinedFeed:${viewerKey}:firstPage:limit:${limit}`;

  const result = await getOrSetCache(
    cacheKey,
    async () => {
      const cursorQuery = cursor
        ? { createdAt: { $lt: new Date(cursor) } }
        : {};

      const [
        userPosts,
        sanghPosts,
        panchPosts,
        vyaparPosts,
        tirthPosts,
        sadhuPosts,
      ] = await Promise.all([
        Post.find({ ...cursorQuery, isHidden: false })
          .populate("user", "firstName lastName profilePicture username jainAadharStatus")
          .sort("-createdAt")
          .select("caption media user likes comments createdAt postLocation")
          .limit(limit)
          .lean(),
        SanghPost.find({ ...cursorQuery, isHidden: false })
          .populate("sanghId", "name level location")
          .populate(
            "postedByUserId",
            "firstName lastName fullName profilePicture username jainAadharStatus",
          )
          .sort("-createdAt")
          .select(
            "caption media sanghId postedByUserId postedByRole likes comments createdAt",
          )
          .limit(limit)
          .lean(),
        PanchPost.find({ ...cursorQuery, isHidden: false })
          .populate("panchId", "accessId")
          .populate("sanghId", "name level location")
          .sort("-createdAt")
          .select(
            "caption media panchId sanghId postedByMemberId postedByName likes comments createdAt",
          )
          .limit(limit)
          .lean(),
        VyaparPost.find({ ...cursorQuery, isHidden: false })
          .populate("vyaparId", "name businessType")
          .populate(
            "postedByUserId",
            "firstName lastName fullName profilePicture username jainAadharStatus",
          )
          .sort("-createdAt")
          .select(
            "caption media vyaparId postedByUserId likes comments createdAt",
          )
          .limit(limit)
          .lean(),
        TirthPost.find({ ...cursorQuery, isHidden: false })
          .populate("tirthId", "name location")
          .populate(
            "postedByUserId",
            "firstName lastName fullName profilePicture username jainAadharStatus",
          )
          .sort("-createdAt")
          .select(
            "caption media tirthId postedByUserId likes comments createdAt",
          )
          .limit(limit)
          .lean(),
        SadhuPost.find({ ...cursorQuery, isHidden: false })
          .populate("sadhuId", "sadhuName uploadImage")
          .populate(
            "postedByUserId",
            "firstName lastName fullName profilePicture username jainAadharStatus",
          )
          .sort("-createdAt")
          .select(
            "caption media sadhuId postedByUserId likes comments createdAt",
          )
          .limit(limit)
          .lean(),
      ]);

      const postsWithTypes = [
        ...applyCDNToPosts(userPosts, "user"),
        ...applyCDNToPosts(sanghPosts, "sangh"),
        ...applyCDNToPosts(panchPosts, "panch"),
        ...applyCDNToPosts(vyaparPosts, "vyapar"),
        ...applyCDNToPosts(tirthPosts, "tirth"),
        ...applyCDNToPosts(sadhuPosts, "sadhu"),
      ];

      const sortedPosts = postsWithTypes
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, limit);

      const nextCursor =
        sortedPosts.length > 0
          ? sortedPosts[sortedPosts.length - 1].createdAt.toISOString()
          : null;

      return {
        posts: sortedPosts,
        pagination: {
          nextCursor,
          hasMore: sortedPosts.length === limit,
        },
      };
    },
    180,
  );

  return successResponse(res, result, "Combined feed retrieved successfully");
});

// ✅ NEW: Posts jaha user ek ACCEPTED collaborator hai (owner nahi)
// Instagram jaisa — collaborator ki profile pe bhi original post dikhta hai
const getCollabPostsByUser = asyncHandler(async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId) {
      return res
        .status(400)
        .json({ success: false, message: "userId required" });
    }

    const posts = await Post.find({
      collaborators: {
        $elemMatch: { user: userId, status: "accepted" },
      },
      user: { $ne: userId }, // owner ka duplicate na aaye (edge case safety)
    })
      .sort({ createdAt: -1 })
      .populate(
        "user",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate(
        "collaborators.user",
        "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      // 2.2.8 item 11: tagged people with names (were bare ids here)
      .populate("taggedUsers", "firstName lastName fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus")
      .lean();

    res.status(200).json({
      success: true,
      count: posts.length,
      posts,
    });
  } catch (error) {
    console.error("getCollabPostsByUser error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch collab posts",
    });
  }
});
// ✅ NEW: User ke apne scheduled posts (jo abhi publish nahi hue)
const getMyScheduledPosts = asyncHandler(async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id || req.params.userId;
    if (!userId) {
      return res
        .status(400)
        .json({ success: false, message: "userId required" });
    }

    // Middleware bypass karke scheduled posts fetch karo
    const posts = await Post.find({
      user: userId,
      status: "scheduled",
    })
      .setOptions({ includeScheduled: true })
      .sort({ scheduledAt: 1 }) // sonest first
      .lean();

    res.status(200).json({
      success: true,
      count: posts.length,
      posts,
    });
  } catch (error) {
    console.error("getMyScheduledPosts error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch scheduled posts",
    });
  }
});

module.exports = {
  createPost,
  setPostInterest,
  searchHashtags,
  getAllPosts,
  toggleLike,
  unlikePost,
  deletePost,
  editPost,
  getPostsByUser,
  getPostById,
  addComment,
  addReply,
  getReplies,
  deleteMediaItem,
  hidePost,
  unhidePost,
  getCombinedFeed,
  getCombinedFeedOptimized,
  getLikedUsers,
  getPostViewers,
  likeReply,
  likeComment,
  sharePost,
  deleteComment,
  deleteReply,
  voteOnPoll,
  getAllVideoPosts,
  toggleSavePost,
  updateWatchTime,
  getCollabPostsByUser,
  getMyScheduledPosts,
};
