const Tirth = require("../../model/TirthModels/tirthModel");

/* ══════════════════════════════════════════════════════════════
   ✅ COUNTRY-WISE ADDRESS (Shravak / Matrimonial jaisa)
   Frontend `addressFields` JSON bhejta hai — countryConfig ke naam se:
     India  → { state, district, pincode, regionLabels }
     UK     → { county, town_borough, postcode, regionLabels }
     Canada → { province, region, postal_code, regionLabels }
   Model me ye keys likhi nahi hain, isliye doc.set(..., {strict:false})
   — model badalne ki zaroorat nahi. state/district/pincode pehle jaise
   bhi save hote hain (list, filter, search inhi par chalte hain).
   ══════════════════════════════════════════════════════════════ */
const BASE_ADDRESS_KEYS = [
  "country",
  "state",
  "district",
  "city",
  "fullAddress",
  "pincode",
  "mapLink",
];
const PROTECTED_ADDRESS_KEYS = [
  "country",
  "city",
  "fullAddress",
  "mapLink",
  "_id",
  "__proto__",
  "constructor",
  "prototype",
];

const parseCountryAddress = (raw) => {
  if (!raw) return {};
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};

  const clean = {};
  for (const [key, val] of Object.entries(obj)) {
    if (key === "regionLabels" && val && typeof val === "object") {
      clean.regionLabels = {
        region1: String(val.region1 || "").slice(0, 60),
        region2: String(val.region2 || "").slice(0, 60),
      };
      continue;
    }
    // sirf simple snake_case keys (province, town_borough, postal_code)
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) continue;
    if (PROTECTED_ADDRESS_KEYS.includes(key)) continue;
    if (val === null || val === undefined || typeof val === "object") continue;
    clean[key] = String(val).trim().slice(0, 200);
  }
  return clean;
};

const applyCountryAddress = (doc, fields) => {
  for (const [key, val] of Object.entries(fields || {})) {
    doc.set(`address.${key}`, val, { strict: false });
  }
};
const HierarchicalSangh = require("../../model/SanghModels/hierarchicalSanghModel");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
// ✅ FIX: s3Client "config/config" me export nahi hota tha (undefined aata tha).
// userController jaisa hi "config/s3Config" se lo.
const { s3Client, DeleteObjectCommand } = require("../../config/s3Config");
const {
  extractS3KeyFromUrl,
  convertS3UrlToCDN,
} = require("../../utils/s3Utils");
const {
  findTirthErrors,
  normalizeContactPhones,
} = require("../../utils/tirthRequired");

/* ==================================================================
   HELPERS
================================================================== */

/**
 * FormData se aane wale nested fields strings hote hain.
 * Agar string JSON hai to parse kar do, warna jaisa hai waisa.
 */
const parseMaybeJSON = (val, fallback) => {
  if (val === undefined || val === null || val === "") return fallback;
  if (typeof val === "object") return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
};

const toBool = (v, def = false) => {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  return v === "true" || v === "1" || v === 1;
};

/**
 * Zaroori boxes khaali ho to 400 — catch nayi uploaded files bhi hata deta hai.
 * `form` me sirf wahi parts do jinhe check karna hai.
 */
const requireComplete = (form) => {
  const missing = findTirthErrors(form);
  if (!missing.length) return;
  const shown = missing.slice(0, 5).map((e) => e.msg);
  if (missing.length > 5) shown.push(`${missing.length - 5} more`);
  const err = new Error(`Please complete the form: ${shown.join(", ")}`);
  err.statusCode = 400;
  throw err;
};

/**
 * req.body (JSON ya FormData) se naye structure ka object banao.
 * Sirf wahi keys return hoti hain jo body me aayi hain — partial update safe.
 */
const buildTirthPayload = (body = {}) => {
  const out = {};

  const objectFields = [
    "basic",
    "contact",
    "address",
    "temple",
    "acc",
    "bhoj",
    "school",
    "hostel",
    "nearbyInfo",
    "team",
  ];
  objectFields.forEach((k) => {
    if (body[k] !== undefined) {
      const parsed = parseMaybeJSON(body[k], null);
      if (parsed && typeof parsed === "object") out[k] = parsed;
    }
  });

  // facilities — Map<string, boolean>
  if (body.facilities !== undefined) {
    const f = parseMaybeJSON(body.facilities, null);
    if (f && typeof f === "object") {
      const clean = {};
      Object.keys(f).forEach((key) => {
        clean[key] = !!f[key];
      });
      out.facilities = clean;
    }
  }

  // transports — array of { type, timing, charges }
  if (body.transports !== undefined) {
    const t = parseMaybeJSON(body.transports, null);
    if (Array.isArray(t)) {
      out.transports = t
        .filter((x) => x && (x.type || x.timing || x.charges))
        .map((x) => ({
          type: x.type || "",
          timing: x.timing || "",
          charges: x.charges || "",
        }));
    }
  }

  // toggles
  ["accOn", "bhojOn", "schoolOn", "hostelOn", "transportOn"].forEach((k) => {
    if (body[k] !== undefined) out[k] = toBool(body[k]);
  });

  return out;
};

/** Card/list ke liye chhota shape */
const toCard = (t) => ({
  _id: t._id,
  name: t.basic?.name || "",
  trust: t.basic?.trust || "",
  sect: t.basic?.sect || "",
  type: t.basic?.type || "",
  kshetra: t.basic?.kshetra || "",
  city: t.address?.city || "",
  district: t.address?.district || "",
  state: t.address?.state || "",
  country: t.address?.country || "",
  photo: t.photos?.[0] || "",
  photos: t.photos || [],
  // TirthList shows a "Stay" tag when rooms are on (item.accOn); before this
  // the list never sent it, so the tag never showed.
  accOn: !!t.accOn,
  bhojOn: !!t.bhojOn,
  applicationStatus: t.applicationStatus,
  createdAt: t.createdAt,
});

// User text goes into a regex: escape it, so "(" or "*" can't crash the
// query (500) or match everything.
const escapeRx = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ==================================================================
   PUBLIC
================================================================== */

// Cities jinme active Sangh hai
const getAvailableCities = async (req, res) => {
  try {
    const cities = await HierarchicalSangh.find(
      { level: "city", status: "active" },
      "location.city location.state location.district _id",
    ).sort({ "location.city": 1 });

    return successResponse(res, cities);
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/**
 * Tirthlist.jsx — saare tirth (search + filter support)
 * GET /api/tirth/get?search=&sect=&state=&city=
 */
const getAllTirth = async (req, res) => {
  try {
    const { search, sect, state, city } = req.query;

    // CHANGED - status filter hata diya, ab list direct saara data laati hai
    // ✅ FIX: sirf deleted (inactive) tirth chhupao. $ne isliye ki purane records
    // jinme status field hi nahi hai, wo pehle ki tarah dikhte rahein.
    const filter = { status: { $ne: "inactive" } };
    if (sect) filter["basic.sect"] = sect;
    if (state) filter["address.state"] = state;
    if (city) filter["address.city"] = new RegExp(`^${escapeRx(city)}$`, "i");

    if (search && search.trim()) {
      const rx = new RegExp(escapeRx(search.trim()), "i");
      filter.$or = [
        { "basic.name": rx },
        { "basic.trust": rx },
        { "address.city": rx },
        { "address.district": rx },
        { "address.state": rx },
      ];
    }

    const tirths = await Tirth.find(filter).sort({ "basic.name": 1 }).lean();

    return successResponse(res, tirths.map(toCard));
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Approved tirths ki chhoti list
const getAllTirths = async (req, res) => {
  try {
    const tirths = await Tirth.find({
      status: "active",
      applicationStatus: "approved",
    })
      .select("basic address photos applicationStatus createdAt")
      .sort({ "basic.name": 1 })
      .lean();

    return successResponse(res, tirths.map(toCard));
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Ek city ke tirths
const getCityTirths = async (req, res) => {
  try {
    const { citySanghId } = req.params; // ab city ka naam bhi chal jayega

    const sangh = await HierarchicalSangh.findById(citySanghId)
      .select("location.city")
      .lean()
      .catch(() => null);

    const cityName = sangh?.location?.city || citySanghId;

    const tirths = await Tirth.find({
      "address.city": new RegExp(`^${escapeRx(cityName)}$`, "i"),
      status: "active",
      applicationStatus: "approved",
    })
      .sort({ "basic.name": 1 })
      .lean();

    return successResponse(res, tirths.map(toCard));
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Tirthfullprofile.jsx — poori detail
const getTirthDetails = async (req, res) => {
  try {
    const { tirthId } = req.params;

    // CHANGED - status filter hata diya, taaki list ka har card khul sake
    // ✅ FIX: delete (inactive) hua tirth ab nahi khulega — 404 aayega
    const tirth = await Tirth.findOne({
      _id: tirthId,
      status: { $ne: "inactive" },
    }).lean();
    if (!tirth) return errorResponse(res, "Tirth not found", 404);

    // Map → plain object (frontend ke liye)
    if (tirth.facilities instanceof Map) {
      tirth.facilities = Object.fromEntries(tirth.facilities);
    }

    return successResponse(res, tirth);
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/* ==================================================================
   CREATE / UPDATE
================================================================== */

// Tirthform.jsx — naya tirth submit
const submitTirthApplication = async (req, res) => {
  try {
    // photos (S3 → CDN url)
    let photos = [];
    if (req.files && req.files.tirthPhoto) {
      photos = req.files.tirthPhoto.map((file) =>
        convertS3UrlToCDN(file.location),
      );
    }

    const payload = buildTirthPayload(req.body);

    requireComplete({
      basic: payload.basic || {},
      contact: payload.contact || {},
      address: payload.address || {},
      nearbyInfo: payload.nearbyInfo || {},
      team: payload.team || {},
      photoCount: photos.length,
    });

    // one saved format for the Tirth numbers: +<code><number>
    if (payload.contact) {
      payload.contact = normalizeContactPhones(
        payload.contact,
        payload.address?.country,
      );
    }

    const tirth = new Tirth({
      ...payload,
      photos,
      submittedBy: req.user._id,
    });

    // ✅ Country ke naam wali address keys bhi (county / province / postcode)
    applyCountryAddress(tirth, parseCountryAddress(req.body.addressFields));

    await tirth.save();

    // user ko is tirth ka manager bana do
    const User = require("../../model/UserRegistrationModels/userModel");
    await User.findByIdAndUpdate(
      req.user._id,
      {
        $push: {
          tirthRoles: {
            tirthId: tirth._id,
            role: "manager",
            approvedAt: new Date(),
          },
        },
      },
      { new: true },
    );

    return successResponse(res, {
      message: "Tirth created successfully and role assigned",
      tirthId: tirth._id,
    });
  } catch (error) {
    console.error("❌ Error creating Tirth:", error);

    // error par uploaded files delete
    if (req.files && req.files.tirthPhoto) {
      await Promise.all(
        req.files.tirthPhoto.map((file) =>
          s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: file.key,
            }),
          ),
        ),
      ).catch(() => {});
    }

    return errorResponse(res, error.message, error.statusCode || 500);
  }
};

// TirthEdit.jsx — details update
const updateTirthDetails = async (req, res) => {
  try {
    const { tirthId } = req.params;

    const tirth = await Tirth.findOne({ _id: tirthId, status: "active" });
    if (!tirth) return errorResponse(res, "Tirth not found", 404);

    const payload = buildTirthPayload(req.body);

    // sensitive fields kabhi body se update na ho
    delete payload.applicationStatus;
    delete payload.reviewNotes;
    delete payload.status;
    delete payload.submittedBy;

    // ✅ address ki country-wise keys (county / province...) yaad rakho —
    // neeche naya object assign hote hi ye mit jaati thin
    const prevAddress = tirth.toObject().address || {};

    // nested objects merge karo (poora replace na ho)
    const mergeKeys = [
      "basic",
      "contact",
      "address",
      "temple",
      "acc",
      "bhoj",
      "school",
      "hostel",
      "nearbyInfo",
      "team",
    ];
    mergeKeys.forEach((k) => {
      if (payload[k]) {
        tirth[k] = {
          ...(tirth[k]?.toObject?.() || tirth[k] || {}),
          ...payload[k],
        };
      }
    });

    // purani country-wise keys wapas — par country badli ho to nahi
    // (UK ki "county" Canada wale address me na rahe)
    const countryChanged =
      payload.address?.country &&
      payload.address.country !== prevAddress.country;
    if (!countryChanged) {
      applyCountryAddress(
        tirth,
        Object.fromEntries(
          Object.entries(prevAddress).filter(
            ([k]) => !BASE_ADDRESS_KEYS.includes(k),
          ),
        ),
      );
    }
    // naye bheje gaye
    applyCountryAddress(tirth, parseCountryAddress(req.body.addressFields));

    if (payload.facilities) tirth.facilities = payload.facilities;
    if (payload.transports) tirth.transports = payload.transports;

    ["accOn", "bhojOn", "schoolOn", "hostelOn", "transportOn"].forEach((k) => {
      if (payload[k] !== undefined) tirth[k] = payload[k];
    });

    // photos — frontend jo list bhejta hai wahi final (removed hate hue)
    const kept =
      req.body.photos !== undefined
        ? parseMaybeJSON(req.body.photos, null)
        : null;

    // sirf jo parts bheje gaye wahi check (Property Info jaisi chhoti save chale)
    // — purani photos storage se hatane se PEHLE
    const check = { country: tirth.address?.country };
    ["basic", "contact", "address", "nearbyInfo", "team"].forEach((k) => {
      if (payload[k]) check[k] = tirth[k]?.toObject?.() || tirth[k];
    });
    if (Array.isArray(kept)) {
      check.photoCount = kept.length + (req.files?.tirthPhoto?.length || 0);
    }
    requireComplete(check);

    // one saved format for the Tirth numbers: +<code><number>
    if (payload.contact) {
      tirth.contact = normalizeContactPhones(
        tirth.contact?.toObject?.() || tirth.contact || {},
        tirth.address?.country,
      );
    }

    let removed = [];
    if (req.body.photos !== undefined) {
      if (Array.isArray(kept)) {
        removed = (tirth.photos || []).filter((p) => !kept.includes(p));
        tirth.photos = kept;
      }
    }

    // nayi photos add
    if (req.files && req.files.tirthPhoto) {
      const newPhotos = req.files.tirthPhoto.map((f) =>
        convertS3UrlToCDN(f.location),
      );
      tirth.photos.push(...newPhotos);
    }

    await tirth.save();

    // save ho gaya — ab hataye gaye photos S3 se delete
    await Promise.all(
      removed.map(async (url) => {
        try {
          const key = extractS3KeyFromUrl(url);
          if (key) {
            await s3Client.send(
              new DeleteObjectCommand({
                Bucket: process.env.AWS_BUCKET_NAME,
                Key: key,
              }),
            );
          }
        } catch (e) {
          console.error("S3 delete failed:", url, e.message);
        }
      }),
    );

    return successResponse(res, {
      message: "Tirth details updated successfully",
      tirth,
    });
  } catch (error) {
    // error par nayi uploaded files clean
    if (req.files && req.files.tirthPhoto) {
      await Promise.all(
        req.files.tirthPhoto.map((file) =>
          s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: file.key,
            }),
          ),
        ),
      ).catch(() => {});
    }
    return errorResponse(res, error.message, error.statusCode || 500);
  }
};

// Sirf images update
const updateTirthImages = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const { replaceIndex } = req.body;

    if (!tirthId) return errorResponse(res, "Tirth ID is required", 400);

    const tirth = await Tirth.findById(tirthId);
    if (!tirth) return errorResponse(res, "Tirth not found", 404);

    let newImages = [];
    if (
      req.files &&
      Array.isArray(req.files.tirthPhoto) &&
      req.files.tirthPhoto.length > 0
    ) {
      newImages = req.files.tirthPhoto
        .filter((file) => file?.location)
        .map((file) => convertS3UrlToCDN(file.location));
    }

    if (newImages.length === 0) {
      return errorResponse(res, "No valid images uploaded", 400);
    }

    const idx = Number(replaceIndex);
    if (
      replaceIndex !== undefined &&
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < tirth.photos.length
    ) {
      tirth.photos[idx] = newImages[0];
    } else {
      tirth.photos.push(...newImages);
    }

    await tirth.save();

    return successResponse(res, {
      message: "Tirth images updated successfully",
      photos: tirth.photos,
    });
  } catch (error) {
    console.error("❌ Error updating Tirth images:", error);

    if (req.files && Array.isArray(req.files.tirthPhoto)) {
      await Promise.all(
        req.files.tirthPhoto.map((file) =>
          s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: file.key,
            }),
          ),
        ),
      ).catch(() => {});
    }

    return errorResponse(res, error.message, 500);
  }
};

// HARD DELETE — tirth aur uska saara juda data database + S3 se hamesha ke liye
// hata deta hai. Wapas nahi aa sakta.
//
// Order (safe to retry): 1. linked data  2. users' tirthRoles  3. the Tirth.
// If a step fails, the Tirth stays and the app gets an honest error; the
// next try removes only what is still there. Donation records are kept
// (payments; they keep the Tirth name). The users' accounts stay.
const deleteTirth = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const mongoose = require("mongoose");

    if (!mongoose.Types.ObjectId.isValid(tirthId)) {
      return errorResponse(res, "Invalid tirth id", 400);
    }

    const User = require("../../model/UserRegistrationModels/userModel");
    const requesterId = req.user?._id;
    const myRoles = async () => {
      if (!requesterId) return undefined;
      const me = await User.findById(requesterId).select("tirthRoles").lean();
      return (me?.tirthRoles || []).map((r) => ({
        tirthId: String(r.tirthId),
        role: r.role,
      }));
    };

    const tirth = await Tirth.findById(tirthId);
    if (!tirth) {
      // already deleted (e.g. an earlier try that lost its answer): take a
      // role that still points to it off this account, so the menu is right
      if (requesterId) {
        const pulled = await User.updateOne(
          { _id: requesterId, "tirthRoles.tirthId": tirthId },
          { $pull: { tirthRoles: { tirthId } } },
        );
        if ((pulled?.modifiedCount ?? pulled?.nModified ?? 0) > 0) {
          return successResponse(res, {
            message: "Tirth deleted successfully",
            tirthId,
            alreadyDeleted: true,
            tirthRoles: await myRoles(),
          });
        }
      }
      return errorResponse(res, "Tirth not found", 404);
    }

    // sirf owner (submittedBy) ya jiske paas is tirth ka tirthRole hai
    // wahi delete kar sake. req.user na ho to purana behaviour.
    if (requesterId) {
      const isOwner = String(tirth.submittedBy || "") === String(requesterId);
      let hasRole = false;
      if (!isOwner) {
        const me = await User.findById(requesterId).select("tirthRoles").lean();
        hasRole = (me?.tirthRoles || []).some(
          (r) => String(r.tirthId) === String(tirthId),
        );
      }
      if (!isOwner && !hasRole) {
        return errorResponse(
          res,
          "You are not allowed to delete this Tirth",
          403,
        );
      }
    }

    const tirthObjId = tirth._id;
    const cleanup = require("../../services/tirthCleanup");

    /* ---------- 1. linked data (media links read first) ---------- */
    let imageUrls = [];
    let deleted;
    let rolesRemovedFrom;
    try {
      imageUrls = await cleanup.collectTirthMedia(tirthObjId, tirth);
      deleted = await cleanup.removeTirthData(tirthObjId);
      /* ---------- 2. sabhi users se tirthRoles hatao ---------- */
      rolesRemovedFrom = await cleanup.removeTirthRoles(tirthObjId);
      /* ---------- 3. tirth document hamesha ke liye delete ---------- */
      await Tirth.deleteOne({ _id: tirthObjId });
    } catch (e) {
      console.error(`[deleteTirth] ${tirthObjId} stopped:`, e.message);
      return errorResponse(
        res,
        "The Tirth could not be deleted completely. Nothing else was changed. Please try again.",
        500,
      );
    }

    /* ---------- 4. caches (feed / Tirth posts) ---------- */
    try {
      const { invalidatePattern } = require("../../utils/cache");
      await invalidatePattern("combinedFeed:*");
      await invalidatePattern(`tirthPosts:${tirthObjId}:*`);
    } catch (e) {
      console.error("[deleteTirth] cache clear failed:", e.message);
    }

    /* ---------- 5. S3 images (background — response nahi rukega) ---------- */
    const keys = [...new Set(imageUrls)]
      .map((url) => {
        try {
          return extractS3KeyFromUrl(url);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (keys.length && s3Client && typeof s3Client.send === "function") {
      Promise.allSettled(
        keys.map((Key) =>
          s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key,
            }),
          ),
        ),
      ).then((results) => {
        const bad = results.filter((r) => r.status === "rejected").length;
        if (bad) console.error(`[deleteTirth] ${bad} S3 image delete failed`);
      });
    } else if (keys.length) {
      // S3 setup na mile to bhi delete fail nahi hona chahiye
      console.error(
        "[deleteTirth] s3Client nahi mila — images S3 par reh gayi",
      );
    }

    console.log(
      `🗑️ [deleteTirth] ${tirthObjId} deleted. related=${JSON.stringify(
        deleted,
      )} roles=${rolesRemovedFrom} images=${keys.length}`,
    );

    return successResponse(res, {
      message: "Tirth deleted successfully",
      tirthId: tirthObjId,
      rolesRemovedFrom,
      deleted,
      imagesRemoved: keys.length,
      // the person's Tirth roles after the delete (app updates its menu)
      tirthRoles: await myRoles().catch(() => undefined),
    });
  } catch (error) {
    console.error("Delete Tirth Error:", error);
    return errorResponse(res, error.message, 500);
  }
};

/* ==================================================================
   REVIEW / ACCESS
================================================================== */

const getPendingApplications = async (req, res) => {
  try {
    const { citySanghId } = req.params;

    const sangh = await HierarchicalSangh.findById(citySanghId)
      .select("location.city")
      .lean()
      .catch(() => null);

    // ✅ FIX: owner ne pending tirth delete kar diya to review list me na aaye
    const filter = {
      applicationStatus: "pending",
      status: { $ne: "inactive" },
    };
    if (sangh?.location?.city) {
      filter["address.city"] = new RegExp(`^${escapeRx(sangh.location.city)}$`, "i");
    }

    const applications = await Tirth.find(filter)
      .sort({ createdAt: -1 })
      .lean();

    return successResponse(res, applications.map(toCard));
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

const reviewApplication = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const { status, notes } = req.body;

    if (!["approved", "rejected"].includes(status)) {
      return errorResponse(res, "Invalid review status", 400);
    }

    const tirth = await Tirth.findOneAndUpdate(
      { _id: tirthId, applicationStatus: "pending" },
      {
        applicationStatus: status,
        reviewNotes: {
          text: notes || "",
          reviewedBy: req.user?._id,
          reviewedAt: new Date(),
        },
      },
      { new: true },
    );

    if (!tirth) {
      return errorResponse(
        res,
        "Tirth application not found or already reviewed",
        404,
      );
    }

    // approve hone par submittedBy user ko manager role (agar pehle se na ho)
    if (status === "approved" && tirth.submittedBy) {
      const User = require("../../model/UserRegistrationModels/userModel");
      const user = await User.findById(tirth.submittedBy);

      if (user) {
        if (!Array.isArray(user.tirthRoles)) user.tirthRoles = [];

        const hasRole = user.tirthRoles.some(
          (r) => String(r.tirthId) === String(tirth._id),
        );

        if (!hasRole) {
          user.tirthRoles.push({
            tirthId: tirth._id,
            role: "manager",
            startDate: new Date(),
          });
          user.markModified("tirthRoles");
          await user.save();
        }
      }
    }

    return successResponse(res, {
      message: `Tirth application ${status}`,
      tirth,
    });
  } catch (error) {
    console.error("❌ Error in reviewApplication:", error);
    return errorResponse(res, error.message, 500);
  }
};

const tirthLogin = async (req, res) => {
  try {
    const userId = req.user._id;
    const { tirthId } = req.params;

    const User = require("../../model/UserRegistrationModels/userModel");
    const user = await User.findById(userId);
    if (!user) return errorResponse(res, "User not found", 404);

    const hasTirthRole =
      user.tirthRoles &&
      user.tirthRoles.some((r) => String(r.tirthId) === String(tirthId));

    if (!hasTirthRole) {
      return errorResponse(
        res,
        "You do not have permission to access this Tirth",
        403,
      );
    }

    const tirth = await Tirth.findOne({ _id: tirthId, status: "active" });
    if (!tirth) return errorResponse(res, "Tirth not found or not active", 404);

    return successResponse(res, { message: "Access granted", tirth });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

module.exports = {
  getAvailableCities,
  submitTirthApplication,
  getPendingApplications,
  reviewApplication,
  getTirthDetails,
  updateTirthDetails,
  getCityTirths,
  tirthLogin,
  getAllTirths,
  getAllTirth,
  deleteTirth,
  updateTirthImages,
};
