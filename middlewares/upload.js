const multer = require("multer");
const multerS3 = require("multer-s3");
const { s3Client, PutObjectCommand } = require("../config/s3Config");
const { queueVideoShrink } = require("../utils/videoShrink");
const { createAndUploadVariants } = require("../utils/imageVariants");
const path = require("path");
const sharp = require("sharp");
const ffmpeg = require("fluent-ffmpeg");
const { PDFDocument } = require("pdf-lib");
const fs = require("fs").promises;
const os = require("os");

// ✅ FIX 1: sharp.concurrency(1) add kiya - ek waqt ek image process (RAM bachata hai)
sharp.cache(false);
sharp.concurrency(1);

// Set FFmpeg path from npm package
try {
  const ffmpegPath = require("@ffmpeg-installer/ffmpeg").path;
  ffmpeg.setFfmpegPath(ffmpegPath);
} catch (error) {
  console.warn(
    "⚠️ @ffmpeg-installer/ffmpeg not found. Video compression may not work.",
  );
}

// File type validation
const allowedTypes = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "application/pdf",
  "video/mp4",
  "video/quicktime",
  "video/x-msvideo",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/x-m4a",
  "audio/flac",
]);

const fileFilter = (req, file, cb) => {
  if (file.fieldname === "groupIcon") {
    if (["image/jpeg", "image/png"].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only JPEG and PNG files are allowed for group icons"));
    }
    return;
  }
  if (allowedTypes.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error(`Unsupported file type: ${file.mimetype}`));
  }
};

// Determine folder based on file field name
const getS3Folder = (fieldname, req) => {
  switch (fieldname) {
    case "profilePicture":
      return "profile-pictures/";
    case "coverPicture":
      return "cover-pictures/";
    case "bailorImage":
      return "bailors/images/";
    case "jainPrathibha":
      return "jainPrathibha/images/";
    case "jainHostal":
      return "jainHostal/images/";
    case "jainFood":
      return "jainFood/images/";
    case "aadharCard":
      return "documents/aadhar-cards/";
    case "userProfile":
      return "documents/user-profiles/";
    case "chatImage":
      return "chat-media/images/";
    case "groupImage":
      return "groups/images/";
    case "image":
      return "posts/images/";
    case "video":
      return "posts/videos/";
    case "media":
      if (req && req.baseUrl) {
        if (req.baseUrl.includes("sangh-posts")) {
          return "sanghs/posts/media/";
        } else if (req.baseUrl.includes("panch-posts")) {
          return "panch/posts/media/";
        } else if (req.baseUrl.includes("tirth-posts")) {
          return "tirth/posts/media/";
        } else if (req.baseUrl.includes("vyapar/posts")) {
          return "vyapar/posts/media/";
        }
      }
      return "stories/";
    case "presidentJainAadhar":
      return "sangathan/documents/president/";
    case "secretaryJainAadhar":
      return "sangathan/documents/secretary/";
    case "treasurerJainAadhar":
      return "sangathan/documents/treasurer/";
    case "presidentPhoto":
      return "sangathan/photos/president/";
    case "secretaryPhoto":
      return "sangathan/photos/secretary/";
    case "treasurerPhoto":
      return "sangathan/photos/treasurer/";
    case "jainAadharPhoto":
      return "sangathan/panch/documents/";
    case "profilePhoto":
      return "sangathan/panch/photos/";
    case "memberPhoto":
      return "sangathan/members/photos/";
    case "sanghImage":
      return "sangathan/photos/";
    case "coverImage":
      return "sangathan/photos/";
    case "biodataImage":
      return "biodata/images/";
    case "jobPost":
      return "jobs/posts/";
    case "candidateResume":
      return "resumeUploads/";
    case "jainItihas":
      return "jainItihas/image/";
    case "jainGranth":
      return "jainGranth/";
    case "jainBhajan":
    case "jainBhajanImage":
      return "jainBhajan/";
    case "govtYojana":
      return "govtYojana/image/";
    case "tirthPhoto":
      return "tirth/photos/";
    case "tirthDocument":
      return "tirth/documents/";
    case "businessPhotos":
      return "vyapar/photos/";
    case "businessDocuments":
      return "vyapar/documents/";
    case "uploadImage":
      return "sadhu/profile-images/";
    case "documents":
      return "sadhu/documents/";
    case "uploadActivity":
      return "activity/uploads/";
    case "uploadFeeStructure":
      return "scholarship/fee-structure/";
    case "principalLetter":
      return "scholarship/principal-letter/";
    case "schoolAccountDocument":
      return "scholarship/school-account/";
    case "gstImage":
      return "vyapar/gst/";
    case "panFront":
    case "panBack":
      return "vyapar/pan/";
    case "udyamImage":
      return "vyapar/udyam/";
    case "meeting_0_image_0":
    case "meeting_0_image_1":
    case "meeting_1_image_0":
    case "meeting_1_image_1":
    case "meeting_2_image_0":
    case "meeting_2_image_1":
    case "meeting_3_image_0":
    case "meeting_3_image_1":
    case "meeting_4_image_0":
    case "meeting_4_image_1":
      return "reporting/meetings/";

    case "event_0_image_0":
    case "event_0_image_1":
    case "event_1_image_0":
    case "event_1_image_1":
    case "event_2_image_0":
    case "event_2_image_1":
    case "event_3_image_0":
    case "event_3_image_1":
    case "event_4_image_0":
    case "event_4_image_1":
      return "reporting/events/";

    case "visit_0_image_0":
    case "visit_0_image_1":
    case "visit_1_image_0":
    case "visit_1_image_1":
    case "visit_2_image_0":
    case "visit_2_image_1":
    case "visit_3_image_0":
    case "visit_3_image_1":
    case "visit_4_image_0":
    case "visit_4_image_1":
      return "reporting/visits/images/";

    case "visit_0_pdf":
    case "visit_1_pdf":
    case "visit_2_pdf":
    case "visit_3_pdf":
    case "visit_4_pdf":
      return "reporting/visits/pdfs/";
    case "training_image_0":
    case "training_image_1":
      return "reporting/trainings/";
    case "entityPhoto":
      if (req && req.baseUrl) {
        if (req.baseUrl.includes("sadhu")) {
          return "sadhu/photos/";
        } else if (req.baseUrl.includes("tirth")) {
          return "tirth/photos/";
        } else if (req.baseUrl.includes("vyapar")) {
          return "vyapar/photos/";
        }
      }
      return "others/";
    case "entityDocuments":
      if (req && req.baseUrl) {
        if (req.baseUrl.includes("sadhu")) {
          return "sadhu/documents/";
        } else if (req.baseUrl.includes("tirth")) {
          return "tirth/documents/";
        } else if (req.baseUrl.includes("vyapar")) {
          return "vyapar/documents/";
        }
      }
      return "others/";
    case "audio":
      return "music/";
    case "niyamMedia":
      return "sadhu/niyam/";
    case "productPhotos":
      return "products/photos/";
    default:
      return "others/";
  }
};

// Memory storage (purana wala - jo kaam karta tha)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 15,
  },
  fileFilter: fileFilter,
});

// FIX 2: flatten() add kiya - PNG transparency white blank issue fix
const compressImage = async (buffer) => {
  try {
    return await sharp(buffer)
      .rotate() // EXIF से auto-orient, फिर pixels में पक्का कर देता है (resize से पहले ज़रूरी)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 70, mozjpeg: true })
      .toBuffer();
  } catch (error) {
    console.error("Image compression error:", error);
    return buffer;
  }
};
const compressVideo = async (inputBuffer) => {
  //  Presigned URL flow mein video server pe aati hi nahi
  // Yeh function ab sirf backup hai — directly original return karo
  console.warn("⚠️ compressVideo called — presigned URL flow use karo");
  return inputBuffer;
};
// 🎬 VIDEO THUMBNAIL GENERATOR
// ffmpeg se video ka 1st frame extract karke S3 pe upload karta hai
// Existing compressVideo / compressFiles logic bilkul unchanged hai
const generateVideoThumbnail = async (videoBuffer) => {
  const tmpDir = os.tmpdir();
  const inputPath = path.join(
    tmpDir,
    `vid_${Date.now()}_${Math.round(Math.random() * 1e6)}.mp4`,
  );
  const outputPath = path.join(
    tmpDir,
    `thumb_${Date.now()}_${Math.round(Math.random() * 1e6)}.jpg`,
  );

  try {
    await fs.writeFile(inputPath, videoBuffer);

    await new Promise((resolve, reject) => {
      ffmpeg(inputPath)
        .screenshots({
          timestamps: ["00:00:01"],
          filename: path.basename(outputPath),
          folder: path.dirname(outputPath),
          size: "480x?",
        })
        .on("end", resolve)
        .on("error", (err) => {
          // 1 sec pe frame nahi mila to 0 sec try karo
          ffmpeg(inputPath)
            .screenshots({
              timestamps: ["00:00:00"],
              filename: path.basename(outputPath),
              folder: path.dirname(outputPath),
              size: "480x?",
            })
            .on("end", resolve)
            .on("error", reject);
        });
    });

    const thumbBuffer = await fs.readFile(outputPath);

    // compressImage jaise hi compress karo
    const compressed = await sharp(thumbBuffer)
      .flatten({ background: { r: 0, g: 0, b: 0 } })
      .resize(480, 480, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 70, mozjpeg: true })
      .toBuffer();

    return compressed;
  } catch (err) {
    console.warn("⚠️ generateVideoThumbnail failed:", err.message);
    return null; // fail hone par null — post create hoti rahegi
  } finally {
    await fs.unlink(inputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
  }
};

const compressPDF = async (buffer) => {
  try {
    const pdfDoc = await PDFDocument.load(buffer);
    const compressedPdf = await pdfDoc.save({
      useObjectStreams: true,
      addDefaultPage: false,
    });
    return Buffer.from(compressedPdf);
  } catch (error) {
    return buffer;
  }
};

// Universal Compression Middleware
const compressFiles = async (req, res, next) => {
  try {
    const processFile = async (file) => {
      if (!file.buffer) return;

      if (file.mimetype.startsWith("image/")) {
        file.buffer = await compressImage(file.buffer);
      } else if (file.mimetype.startsWith("video/")) {
        // Video compression BAND kiya — Presigned URL se direct S3 pe jaayegi
        // Server pe video aayegi hi nahi ab, isliye yahan kuch nahi karna
        // console.log(`📹 Video skipped in compressFiles — using presigned URL`);
      } else if (file.mimetype === "application/pdf") {
        file.buffer = await compressPDF(file.buffer);
      }
    };

    if (req.file) await processFile(req.file);

    if (req.files) {
      const allFiles = Array.isArray(req.files)
        ? req.files
        : Object.values(req.files).flat();

      for (const file of allFiles) {
        await processFile(file);
      }
    }
    next();
  } catch (error) {
    console.error("Compression Middleware Error:", error);
    next();
  }
};

// ✅ NEW (2.2.0, items 30/45): which uploads also get small/medium/large
// photo copies. Only social post and story photos (where the app shows
// grids / feed sizes); every other module uploads exactly as before.
const wantsImageVariants = (file, req, folder) => {
  if (!file.mimetype?.startsWith("image/")) return false;
  if (String(process.env.IMAGE_VARIANTS || "").toLowerCase() === "off") return false;
  const base = String(req?.baseUrl || "");
  if (["image", "image1", "image2", "image3"].includes(file.fieldname)) {
    return base.startsWith("/api/posts");
  }
  if (file.fieldname === "media") {
    return base.startsWith("/api/stories") && folder === "stories/";
  }
  return false;
};

// Upload to S3 and CLEANUP
const uploadToS3 = async (req, res, next) => {
  try {
    const performUpload = async (file) => {
      if (file.location) return;

      const folder = getS3Folder(file.fieldname, req);
      const filename = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`;
      const key = folder + filename;

      // ✅ ADD THIS - buffer check
      if (!file.buffer || file.buffer.length === 0) {
        throw new Error(`Empty buffer for file: ${file.fieldname}`);
      }

      console.log(
        `Uploading: ${file.fieldname} → ${key} (${file.buffer.length} bytes)`,
      );

      await s3Client.send(
        new PutObjectCommand({
          Bucket: process.env.AWS_BUCKET_NAME,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
          // ACL: "public-read", // ← REMOVED
        }),
      );

      file.location = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`;
      file.key = key;

      // 🎬 VIDEO: buffer delete se PEHLE thumbnail generate + S3 pe upload karo
      if (file.mimetype?.startsWith("video/") && file.buffer) {
        try {
          const thumbBuffer = await generateVideoThumbnail(file.buffer);
          if (thumbBuffer) {
            const thumbKey = `${folder}thumb_${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
            await s3Client.send(
              new PutObjectCommand({
                Bucket: process.env.AWS_BUCKET_NAME,
                Key: thumbKey,
                Body: thumbBuffer,
                ContentType: "image/jpeg",
              }),
            );
            file.thumbnailUrl = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${thumbKey}`;
            console.log("✅ Video thumbnail uploaded:", file.thumbnailUrl);
          }
        } catch (thumbErr) {
          console.warn("⚠️ Thumbnail upload skipped:", thumbErr.message);
          // thumbnail fail ho toh post create hoti rahegi — koi dikkat nahi
        }
      }

      // ✅ NEW (2.2.0): photo copies for post / story photos. Never fails the
      // upload: on any error only the original is kept (file.variants unset).
      if (wantsImageVariants(file, req, folder) && file.buffer) {
        const variants = await createAndUploadVariants(
          file.buffer,
          key,
          async (variantKeyName, body) => {
            await s3Client.send(
              new PutObjectCommand({
                Bucket: process.env.AWS_BUCKET_NAME,
                Key: variantKeyName,
                Body: body,
                ContentType: "image/jpeg",
                CacheControl: "public, max-age=31536000, immutable",
              }),
            );
            return `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${variantKeyName}`;
          },
        );
        if (variants) file.variants = variants;
      }

      // Post videos: a background job makes a smaller copy (up to 1080p, plus a 720p url720 copy since 2.2.0) and points
      // the post at it (utils/videoShrink.js). The upload doesn't wait for it.
      if (file.fieldname === "video" && file.mimetype?.startsWith("video/")) {
        queueVideoShrink(file.buffer, { location: file.location, key });
      }

      delete file.buffer;

      // console.log(`✅ Uploaded: ${file.fieldname} → ${file.location}`);
    };

    if (req.file) await performUpload(req.file);

    if (req.files) {
      const filesToUpload = Array.isArray(req.files)
        ? req.files
        : Object.values(req.files).flat();
      for (let file of filesToUpload) await performUpload(file);
    }

    next();
  } catch (error) {
    // ✅ EXACT error print karo
    console.error("S3 Upload Error DETAILS:", {
      message: error.message,
      code: error.Code || error.code,
      statusCode: error.$metadata?.httpStatusCode,
      stack: error.stack,
    });
    return res.status(500).json({
      error: "File upload failed",
      detail: error.message, // dev mode mein rakhna, prod mein hatana
    });
  }
};

const handleMulterError = (err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.message });
  }
  next(err);
};

// Export configurations with compression and S3 upload
module.exports = upload;
module.exports.handleMulterError = handleMulterError;
module.exports.compressFiles = compressFiles;
module.exports.uploadToS3 = uploadToS3;

// Specific upload configurations
module.exports.chatImageUpload = [
  upload.single("chatImage"),
  compressFiles,
  uploadToS3,
];
module.exports.jainAadharDocs = [
  upload.fields([
    { name: "aadharCard", maxCount: 1 },
    { name: "userProfile", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.storyUpload = [
  upload.array("media", 10),
  compressFiles,
  uploadToS3,
];
module.exports.postMediaUpload = [
  upload.fields([
    { name: "image", maxCount: 10 },
    { name: "video", maxCount: 10 },
    { name: "image1", maxCount: 1 },
    { name: "image2", maxCount: 1 },
    { name: "image3", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.jobPostUpload = [
  upload.fields([
    { name: "jobPost", maxCount: 10 },
    { name: "jobPdf", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.donationUpload = [
  upload.fields([
    { name: "paymentScreenshot", maxCount: 1 },
    { name: "donationPhoto", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
// Employment profile cover photo (folder: cover-pictures/)
module.exports.profileCoverUpload = [
  upload.fields([{ name: "coverPicture", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
// NEW: Employment profile photo (folder: profile-pictures/)
module.exports.employmentPhotoUpload = [
  upload.fields([{ name: "profilePicture", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
module.exports.candidateResumeUpload = [
  upload.fields([{ name: "candidateResume", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
module.exports.jaintihasUpload = [
  upload.single("image"),
  compressFiles,
  uploadToS3,
];
module.exports.jainGranthUpload = [
  upload.fields([
    { name: "jainGranth", maxCount: 1 },
    { name: "jainGranthImage", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.jainBhajanUpload = [
  upload.fields([
    { name: "jainBhajan", maxCount: 1 },
    { name: "jainBhajanImage", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.trainingMaterialUpload = [
  upload.fields([
    { name: "trainingPdf", maxCount: 5 },
    { name: "trainingVideo", maxCount: 5 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.govtYojanaUpload = [
  upload.single("file"),
  compressFiles,
  uploadToS3,
];
module.exports.certificateUpload = [
  upload.single("certificate"),
  compressFiles,
  uploadToS3,
];
module.exports.sangathanDocs = [
  upload.fields([
    { name: "presidentJainAadhar", maxCount: 1 },
    { name: "secretaryJainAadhar", maxCount: 1 },
    { name: "treasurerJainAadhar", maxCount: 1 },
    { name: "presidentPhoto", maxCount: 1 },
    { name: "secretaryPhoto", maxCount: 1 },
    { name: "treasurerPhoto", maxCount: 1 },
    { name: "coverImage", maxCount: 1 },
    { name: "sanghImage", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.memberUploads = [
  upload.fields([
    { name: "memberPhoto", maxCount: 1 },
    { name: "memberScreenshot", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.boostUploads = [
  upload.fields([{ name: "paymentScreenshot", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
module.exports.panchGroupDocs = [
  upload.fields([
    { name: "members[0].jainAadharPhoto", maxCount: 1 },
    { name: "members[0].profilePhoto", maxCount: 1 },
    { name: "members[1].jainAadharPhoto", maxCount: 1 },
    { name: "members[1].profilePhoto", maxCount: 1 },
    { name: "members[2].jainAadharPhoto", maxCount: 1 },
    { name: "members[2].profilePhoto", maxCount: 1 },
    { name: "members[3].jainAadharPhoto", maxCount: 1 },
    { name: "members[3].profilePhoto", maxCount: 1 },
    { name: "members[4].jainAadharPhoto", maxCount: 1 },
    { name: "members[4].profilePhoto", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.biodataImageUpload = [
  upload.fields([
    { name: "passportPhoto", maxCount: 1 },
    { name: "fullPhoto", maxCount: 1 },
    { name: "familyPhoto", maxCount: 1 },
    { name: "extraPhotos", maxCount: 7 },
    { name: "educationCertificate", maxCount: 1 },
    { name: "divorceCertificate", maxCount: 1 },
    { name: "healthCertificate", maxCount: 1 },
    { name: "paymentScreenshot", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];

// module.exports.biodataImageUpload = [
//   upload.fields([
//     { name: "uploadedPhotos", maxCount: 10 },
//     { name: "educationCertificate", maxCount: 1 },
//     { name: "divorceCertificate", maxCount: 1 },
//     { name: "paymentScreenshot", maxCount: 1 },
//   ]),
//   compressFiles,
//   uploadToS3,
// ];

module.exports.reportingUpload = [
  upload.fields([
    // Meetings - 5 meetings × 2 images
    { name: "meeting_0_image_0", maxCount: 1 },
    { name: "meeting_0_image_1", maxCount: 1 },
    { name: "meeting_1_image_0", maxCount: 1 },
    { name: "meeting_1_image_1", maxCount: 1 },
    { name: "meeting_2_image_0", maxCount: 1 },
    { name: "meeting_2_image_1", maxCount: 1 },
    { name: "meeting_3_image_0", maxCount: 1 },
    { name: "meeting_3_image_1", maxCount: 1 },
    { name: "meeting_4_image_0", maxCount: 1 },
    { name: "meeting_4_image_1", maxCount: 1 },
    // Events - 5 × 2
    { name: "event_0_image_0", maxCount: 1 },
    { name: "event_0_image_1", maxCount: 1 },
    { name: "event_1_image_0", maxCount: 1 },
    { name: "event_1_image_1", maxCount: 1 },
    { name: "event_2_image_0", maxCount: 1 },
    { name: "event_2_image_1", maxCount: 1 },
    { name: "event_3_image_0", maxCount: 1 },
    { name: "event_3_image_1", maxCount: 1 },
    { name: "event_4_image_0", maxCount: 1 },
    { name: "event_4_image_1", maxCount: 1 },
    // Visits - 5 × 2 images + 1 pdf
    { name: "visit_0_image_0", maxCount: 1 },
    { name: "visit_0_image_1", maxCount: 1 },
    { name: "visit_0_pdf", maxCount: 1 },
    { name: "visit_1_image_0", maxCount: 1 },
    { name: "visit_1_image_1", maxCount: 1 },
    { name: "visit_1_pdf", maxCount: 1 },
    { name: "visit_2_image_0", maxCount: 1 },
    { name: "visit_2_image_1", maxCount: 1 },
    { name: "visit_2_pdf", maxCount: 1 },
    { name: "visit_3_image_0", maxCount: 1 },
    { name: "visit_3_image_1", maxCount: 1 },
    { name: "visit_3_pdf", maxCount: 1 },
    { name: "visit_4_image_0", maxCount: 1 },
    { name: "visit_4_image_1", maxCount: 1 },
    { name: "visit_4_pdf", maxCount: 1 },
    { name: "training_image_0", maxCount: 1 },
    { name: "training_image_1", maxCount: 1 },
  ]),
  compressFiles,
  uploadToS3,
];
// ── NEW: draft upload — upload.any() (koi bhi image field accept, hang na ho) ──
module.exports.reportingDraftUpload = [upload.any(), compressFiles, uploadToS3];
module.exports.sadhuNiyamMedia = [
  upload.fields([{ name: "niyamMedia", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];

module.exports.sadhuDocs = [
  upload.fields([
    { name: "entityPhoto", maxCount: 5 },
    { name: "entityDocuments", maxCount: 5 },
    { name: "uploadImage", maxCount: 10 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.tirthDocs = [
  upload.fields([{ name: "tirthPhoto", maxCount: 10 }]),
  compressFiles,
  uploadToS3,
];
module.exports.expenseBillUpload = [
  upload.fields([{ name: "uploadBill", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
module.exports.vyaparDocs = [
  upload.fields([
    { name: "entityPhoto", maxCount: 5 },
    { name: "businessLogo", maxCount: 1 },
    { name: "entityDocuments", maxCount: 5 },
    { name: "gstImage", maxCount: 1 },
    { name: "panFront", maxCount: 1 },
    { name: "panBack", maxCount: 1 },
    { name: "udyamImage", maxCount: 1 },
    { name: "countryDocImages", maxCount: 10 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.uploadActivityFiles = [
  upload.fields([{ name: "uploadActivity", maxCount: 5 }]),
  compressFiles,
  uploadToS3,
];
module.exports.scholarshipUpload = [
  upload.fields([
    { name: "lastYearMarksheet", maxCount: 5 },
    { name: "uploadFeeStructure", maxCount: 3 },
    { name: "principalLetter", maxCount: 1 },
    { name: "schoolAccountDocument", maxCount: 2 },
  ]),
  compressFiles,
  uploadToS3,
];
module.exports.sponsorUpload = [
  upload.fields([{ name: "sponserImage", maxCount: 1 }]),
  compressFiles,
  uploadToS3,
];
module.exports.entityPostUpload = [
  upload.array("media", 10),
  compressFiles,
  uploadToS3,
];
// ✅ Product photos upload (for VyaparProduct API)
module.exports.productUpload = [
  upload.fields([{ name: "productPhotos", maxCount: 6 }]),
  compressFiles,
  uploadToS3,
];
module.exports.compressImage = compressImage;
module.exports.compressVideo = compressVideo;
module.exports.compressPDF = compressPDF;
module.exports.generateVideoThumbnail = generateVideoThumbnail;
