// Shrinks post videos after upload, so Home and Minis stream smaller files.
//
// ✅ NEW: after the copies it also cuts the video into HLS chunks (4 s,
// 360p/540p/720p/1080p, utils/videoHls.js) and saves the playlist as
// media[i].hls; the web player streams those and adapts quality to the
// connection. Set VIDEO_HLS=off to skip it.
//
// ✅ CHANGED (2.2.0, items 30 + 45): the main copy is now up to 1080p (was
// 720p) so videos look sharp; it is never upscaled, and a video that is
// already 1080p or smaller keeps its size (only re-encoded if that saves at
// least 15%). A second, 720p copy is also made for mobile data and saved as
// `media[i].url720` (set VIDEO_720_COPY=off to stop making it). The text
// below describes the original 720p design; numbers are now set by
// MAIN_PROFILE / MOBILE_PROFILE.
//
// Uploading works exactly as before: the original goes to S3 and the post is
// created with it, so posting is not slowed down. In the background this then
// makes a 720p copy (H.264, about 1.5 Mbps instead of the ~3 Mbps 1080p that
// phones upload), uploads it next to the original and points the post at it.
//
// - The original is never deleted. A skipped or failed job leaves the post on
//   the original, and old links (cached feeds, shares) keep working.
// - Only videos a post uses are converted: the job first waits for a post with
//   this video, so videos uploaded for anything else are left alone.
// - The copy is kept only if it is at least 15% smaller. Videos that are already
//   small, and HDR videos (converting them would wash out the colours), are
//   skipped.
// - One conversion at a time, on 2 threads, so the API stays responsive.
// - Set VIDEO_SHRINK=off to turn it off.

const path = require("path");
const os = require("os");
const fs = require("fs").promises;
const { spawn } = require("child_process");
const {
  planHls,
  hlsPrefixFor,
  listFiles,
  contentTypeFor,
  MASTER_NAME,
} = require("./videoHls");

// Main copy: up to 1080p (2160x3840 -> 1080x1920). Never upscaled.
const MAIN_PROFILE = {
  shortSide: 1080,
  crf: 24,
  maxRateK: 4000,
  // Already light enough: 1080p or smaller, H.264, at most 4.5 Mbps.
  lightKbps: 4500,
  suffix: "_1080p.mp4",
};
// Mobile-data copy: 720p (1080x1920 -> 720x1280). Only made for videos
// bigger than 720p.
const MOBILE_PROFILE = {
  shortSide: 720,
  crf: 26,
  maxRateK: 1800,
  lightKbps: 0, // never "light": the copy is always made when bigger than 720p
  suffix: "_720p.mp4",
};
const SHORT_SIDE = MAIN_PROFILE.shortSide;
const CRF = MAIN_PROFILE.crf;
const MAX_RATE_K = MAIN_PROFILE.maxRateK;
const AUDIO_K = 128;
const MAX_FPS = 30;
const MIN_SAVING = 0.15;
const LIGHT_KBPS = MAIN_PROFILE.lightKbps;
// Not worth converting.
const MIN_BYTES = 1.5 * 1024 * 1024;
// Waiting for a post plus waiting to be converted.
const MAX_JOBS = 20;
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
// The post is saved right after the upload; look for it a few times.
const FIND_POST_DELAYS_MS = [2000, 8000, 20000, 30000];
const TMP_PREFIX = "vshrink_";
const COPY_SUFFIX = MAIN_PROFILE.suffix;
const HLS_DIR_SUFFIX = "_hls";
const hlsEnabled = () =>
  String(process.env.VIDEO_HLS || "").toLowerCase() !== "off";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);

// Runs a program and resolves with its exit code and the end of its stderr.
const run = (bin, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-64 * 1024);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: signal ? -1 : code, stderr });
    });
  });

// What ffmpeg prints about a file (the server has no ffprobe). Width and height
// are as shown on screen, after any rotation.
const parseProbe = (text) => {
  const video = text.match(/Stream #\d+:\d+[^\n]*?: Video: ([^\n]+)/);
  if (!video) return null;
  const line = video[1];
  const size = line.match(/, (\d{2,5})x(\d{2,5})/);
  if (!size) return null;
  let width = Number(size[1]);
  let height = Number(size[2]);
  const rotation =
    text.match(/rotation of (-?[\d.]+) degrees/) ||
    text.match(/rotate\s*:\s*(-?\d+)/);
  if (rotation && Math.abs(Math.round(Number(rotation[1]))) % 180 === 90) {
    [width, height] = [height, width];
  }
  const fps = line.match(/([\d.]+) fps/);
  const bitrate = text.match(/bitrate: (\d+) kb\/s/);
  return {
    codec: line.split(/[\s,(]/)[0],
    width,
    height,
    fps: fps ? Number(fps[1]) : 0,
    kbps: bitrate ? Number(bitrate[1]) : 0,
    hdr: /arib-std-b67|smpte2084|bt2020/.test(line),
    hasAudio: /Stream #\d+:\d+[^\n]*?: Audio:/.test(text),
  };
};

// Decides whether to convert and how. Returns {skip: reason} or {args(inPath, outPath)}.
const planShrink = (info, profile = MAIN_PROFILE) => {
  if (!info) return { skip: "not a readable video" };
  if (info.hdr) return { skip: "HDR video" };
  const target = profile.shortSide;
  const shortSide = Math.min(info.width, info.height);
  const light =
    shortSide <= target &&
    info.codec === "h264" &&
    info.kbps > 0 &&
    info.kbps <= profile.lightKbps;
  if (light) return { skip: "already small" };

  const filters = [
    shortSide > target
      ? info.width <= info.height
        ? `scale=${target}:-2`
        : `scale=-2:${target}`
      : "scale=trunc(iw/2)*2:trunc(ih/2)*2",
  ];
  if (info.fps > MAX_FPS + 1) filters.push(`fps=${MAX_FPS}`);

  return {
    args: (inPath, outPath) => [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-i",
      inPath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      filters.join(","),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      String(profile.crf),
      "-maxrate",
      `${profile.maxRateK}k`,
      "-bufsize",
      `${profile.maxRateK * 2}k`,
      "-profile:v",
      "main",
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "2",
      "-c:a",
      "aac",
      "-b:a",
      `${AUDIO_K}k`,
      // Playback can start before the whole file has downloaded.
      "-movflags",
      "+faststart",
      outPath,
    ],
  };
};

// The 720p mobile copy: only for videos bigger than 720p (never upscaled).
const planMobileCopy = (info) => {
  if (!info) return { skip: "not a readable video" };
  const shortSide = Math.min(info.width, info.height);
  if (shortSide <= MOBILE_PROFILE.shortSide) {
    return { skip: "already 720p or smaller" };
  }
  return planShrink(info, MOBILE_PROFILE);
};

// deps:
//   ffmpegPath
//   postExists(url) -> boolean       is a post using this video?
//   pointPostsAt(fromUrl, toUrl) -> number of posts changed
//   uploadFile(localPath, key) -> public url of the uploaded copy
const createVideoShrinker = ({
  ffmpegPath,
  postExists,
  pointPostsAt,
  uploadFile,
  // optional: setMobileCopy(postUrl, url720) -> number of posts changed
  setMobileCopy = null,
  // optional, for HLS (utils/videoHls.js); without them no HLS is made:
  //   uploadHlsDir(localDir, prefix) -> public url of the master playlist
  //   setPostsHls(videoUrls, hlsUrl) -> number of posts changed
  uploadHlsDir = null,
  setPostsHls = null,
  tmpDir = os.tmpdir(),
  findPostDelays = FIND_POST_DELAYS_MS,
  log = console,
}) => {
  const queue = [];
  let converting = false;
  let jobs = 0;

  // Converts one video and points its posts at the copy.
  const convert = async (job) => {
    const info = parseProbe(
      (await run(ffmpegPath, ["-hide_banner", "-i", job.inPath], 60000)).stderr,
    );
    const main = await convertMain(job, info);
    // The post now points at the main copy (if one was made).
    const postUrl = main.copyUrl && main.updated ? main.copyUrl : job.originalUrl;
    let mobile = { skipped: "off" };
    if (
      setMobileCopy &&
      String(process.env.VIDEO_720_COPY || "").toLowerCase() !== "off"
    ) {
      try {
        mobile = await convertMobile(job, info, postUrl);
      } catch (err) {
        log.warn(`⚠️ 720p copy failed for ${job.key}: ${err.message}`);
        mobile = { failed: err.message };
      }
    }
    // HLS chunks, cut from the original (best quality). A failure here never
    // undoes the MP4 copies: the post just keeps playing those.
    let hls = { skipped: "off" };
    if (uploadHlsDir && setPostsHls && hlsEnabled()) {
      try {
        hls = await makeHls(job, info, [job.originalUrl, main.copyUrl]);
      } catch (err) {
        log.warn(`⚠️ HLS failed for ${job.key}: ${err.message}`);
        hls = { failed: err.message };
      }
    }
    return { ...main, mobile, hls };
  };

  // Cuts the video into HLS chunks, uploads them and saves the playlist
  // address on the posts that use the original or the main copy.
  const makeHls = async ({ inPath, key }, info, videoUrls) => {
    const plan = planHls(info);
    if (plan.skip) {
      log.log(`🎬 HLS skipped (${plan.skip}): ${key}`);
      return { skipped: plan.skip };
    }
    const outDir = `${inPath}${HLS_DIR_SUFFIX}`;
    try {
      const started = Date.now();
      const { code, stderr } = await run(
        ffmpegPath,
        plan.args(inPath, outDir),
        FFMPEG_TIMEOUT_MS,
      );
      if (code !== 0) {
        throw new Error(`ffmpeg exited ${code}: ${stderr.slice(-300)}`);
      }
      await plan.writeMaster(outDir);
      const hlsUrl = await uploadHlsDir(outDir, hlsPrefixFor(key));
      const updated = await setPostsHls(videoUrls.filter(Boolean), hlsUrl);
      log.log(
        `🎬 HLS ready (${plan.rungs.map((r) => r.short || "src").join("/")}) in ${Math.round((Date.now() - started) / 1000)}s, ${updated} post(s): ${hlsUrl}`,
      );
      return { hlsUrl, updated };
    } finally {
      await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  // 720p copy for mobile data, saved as media[i].url720.
  const convertMobile = async ({ inPath, key }, info, postUrl) => {
    const plan = planMobileCopy(info);
    if (plan.skip) return { skipped: plan.skip };
    const outPath = `${inPath}${MOBILE_PROFILE.suffix}`;
    try {
      const { code, stderr } = await run(
        ffmpegPath,
        plan.args(inPath, outPath),
        FFMPEG_TIMEOUT_MS,
      );
      if (code !== 0) {
        throw new Error(`ffmpeg exited ${code}: ${stderr.slice(-300)}`);
      }
      const copyKey = key.replace(/\.[^./]+$/, "") + MOBILE_PROFILE.suffix;
      const url720 = await uploadFile(outPath, copyKey);
      const updated = await setMobileCopy(postUrl, url720);
      log.log(`🎬 720p copy ready, ${updated} post(s) have url720 ${copyKey}`);
      return { copyKey, url720, updated };
    } finally {
      await fs.unlink(outPath).catch(() => {});
    }
  };

  const convertMain = async ({ inPath, originalUrl, key }, info) => {
    const plan = planShrink(info);
    if (plan.skip) {
      log.log(`🎬 Video shrink skipped (${plan.skip}): ${key}`);
      return { skipped: plan.skip };
    }

    const outPath = `${inPath}${COPY_SUFFIX}`;
    try {
      const started = Date.now();
      const { code, stderr } = await run(
        ffmpegPath,
        plan.args(inPath, outPath),
        FFMPEG_TIMEOUT_MS,
      );
      if (code !== 0) {
        throw new Error(`ffmpeg exited ${code}: ${stderr.slice(-300)}`);
      }
      const before = (await fs.stat(inPath)).size;
      const after = (await fs.stat(outPath)).size;
      if (after > before * (1 - MIN_SAVING)) {
        log.log(
          `🎬 Video shrink skipped (copy not smaller: ${mb(before)} -> ${mb(after)} MB): ${key}`,
        );
        return { skipped: "not smaller", before, after };
      }
      const copyKey = key.replace(/\.[^./]+$/, "") + COPY_SUFFIX;
      const copyUrl = await uploadFile(outPath, copyKey);
      const updated = await pointPostsAt(originalUrl, copyUrl);
      log.log(
        `🎬 Video shrunk ${mb(before)} -> ${mb(after)} MB in ${Math.round((Date.now() - started) / 1000)}s, ${updated} post(s) now use ${copyKey}`,
      );
      return { copyKey, copyUrl, before, after, updated };
    } finally {
      await fs.unlink(outPath).catch(() => {});
    }
  };

  const pump = async () => {
    if (converting) return;
    converting = true;
    while (queue.length) {
      const job = queue.shift();
      try {
        await convert(job);
      } catch (err) {
        log.warn(`⚠️ Video shrink failed for ${job.key}: ${err.message}`);
      } finally {
        await fs.unlink(job.inPath).catch(() => {});
        jobs -= 1;
      }
    }
    converting = false;
  };

  // Waits for a post to use the video, then queues it for conversion. Waiting
  // happens outside the queue, so a video no post uses never holds it up.
  const waitThenQueue = async (job) => {
    for (const delay of findPostDelays) {
      await sleep(delay);
      if (await postExists(job.originalUrl)) {
        queue.push(job);
        pump();
        return;
      }
    }
    log.log(`🎬 Video shrink skipped (no post uses it): ${job.key}`);
    await fs.unlink(job.inPath).catch(() => {});
    jobs -= 1;
  };

  // Called during upload with the video still in memory. Never throws and
  // never waits for the conversion.
  const enqueue = async (buffer, { originalUrl, key }) => {
    try {
      if (!buffer || buffer.length < MIN_BYTES) return false;
      if (jobs >= MAX_JOBS) {
        log.warn(`⚠️ Video shrink busy, skipped: ${key}`);
        return false;
      }
      jobs += 1;
      const inPath = path.join(
        tmpDir,
        `${TMP_PREFIX}${Date.now()}_${Math.round(Math.random() * 1e9)}${path.extname(key) || ".mp4"}`,
      );
      try {
        await fs.writeFile(inPath, buffer);
      } catch (err) {
        jobs -= 1;
        throw err;
      }
      waitThenQueue({ inPath, originalUrl, key }).catch(async (err) => {
        log.warn(`⚠️ Video shrink failed for ${key}: ${err.message}`);
        await fs.unlink(inPath).catch(() => {});
        jobs -= 1;
      });
      return true;
    } catch (err) {
      log.warn(`⚠️ Video shrink not queued for ${key}: ${err.message}`);
      return false;
    }
  };

  return {
    enqueue,
    convert,
    get pending() {
      return jobs;
    },
  };
};

// Posts store the CDN address of each file. Only the matching media entry
// changes; updatedAt is left alone (the post itself was not edited).
const makePostStore = (Post) => ({
  postExists: async (url) => Boolean(await Post.exists({ "media.url": url })),
  pointPostsAt: async (fromUrl, toUrl) => {
    const result = await Post.updateMany(
      { "media.url": fromUrl },
      { $set: { "media.$[m].url": toUrl } },
      { arrayFilters: [{ "m.url": fromUrl }], timestamps: false },
    );
    return result.modifiedCount;
  },
  // ✅ NEW (2.2.0): store the 720p copy next to the main video
  setMobileCopy: async (postUrl, url720) => {
    const result = await Post.updateMany(
      { "media.url": postUrl },
      { $set: { "media.$[m].url720": url720 } },
      { arrayFilters: [{ "m.url": postUrl }], timestamps: false },
    );
    return result.modifiedCount;
  },
  // ✅ NEW: HLS playlist for the video (original or main copy url)
  setPostsHls: async (videoUrls, hlsUrl) => {
    const result = await Post.updateMany(
      { "media.url": { $in: videoUrls } },
      { $set: { "media.$[m].hls": hlsUrl } },
      { arrayFilters: [{ "m.url": { $in: videoUrls } }], timestamps: false },
    );
    return result.modifiedCount;
  },
});

// Temp files left by a restart in the middle of a job.
const removeStaleTempFiles = async (dir) => {
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of await fs.readdir(dir)) {
      if (!name.startsWith(TMP_PREFIX)) continue;
      const file = path.join(dir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) {
        // HLS output is a folder, everything else a file
        await fs.rm(file, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch (err) {
    // Not important.
  }
};

// Uploads every chunk and playlist of one video, a few at a time, and returns
// the CDN address of the master playlist. Also used by
// scripts/backfill-post-media.js.
const uploadHlsDirToS3 = async (dir, prefix) => {
  const { s3Client, PutObjectCommand } = require("../config/s3Config");
  const { convertS3UrlToCDN } = require("./s3Utils");
  const files = await listFiles(dir);
  const putOne = async (rel) =>
    s3Client.send(
      new PutObjectCommand({
        Bucket: process.env.AWS_BUCKET_NAME,
        Key: prefix + rel,
        Body: await fs.readFile(path.join(dir, rel)),
        ContentType: contentTypeFor(rel),
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
  // Chunks first, playlists last: a playlist never points at a missing chunk
  const order = [
    ...files.filter((f) => !f.endsWith(".m3u8")),
    ...files.filter((f) => f.endsWith(".m3u8") && !f.endsWith(MASTER_NAME)),
    ...files.filter((f) => f.endsWith(MASTER_NAME)),
  ];
  const PARALLEL = 4;
  for (let i = 0; i < order.length; i += PARALLEL) {
    await Promise.all(order.slice(i, i + PARALLEL).map(putOne));
  }
  return convertS3UrlToCDN(
    `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${prefix}${MASTER_NAME}`,
  );
};

let defaultShrinker = null;
// Real S3 and database, loaded on first use only.
const getDefaultShrinker = () => {
  if (defaultShrinker) return defaultShrinker;
  const { s3Client, PutObjectCommand } = require("../config/s3Config");
  const { convertS3UrlToCDN } = require("./s3Utils");
  const Post = require("../model/SocialMediaModels/postModel");
  removeStaleTempFiles(os.tmpdir());
  defaultShrinker = createVideoShrinker({
    ffmpegPath: require("@ffmpeg-installer/ffmpeg").path,
    ...makePostStore(Post),
    uploadHlsDir: uploadHlsDirToS3,
    uploadFile: async (file, key) => {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: process.env.AWS_BUCKET_NAME,
          Key: key,
          Body: await fs.readFile(file),
          ContentType: "video/mp4",
          // Every file has a unique name and never changes.
          CacheControl: "public, max-age=31536000, immutable",
        }),
      );
      return convertS3UrlToCDN(
        `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`,
      );
    },
  });
  return defaultShrinker;
};

// For the upload middleware: `location` is the S3 address of the uploaded
// original, `key` its S3 key.
const queueVideoShrink = (buffer, { location, key }) => {
  if (String(process.env.VIDEO_SHRINK || "").toLowerCase() === "off") return;
  try {
    const { convertS3UrlToCDN } = require("./s3Utils");
    getDefaultShrinker().enqueue(buffer, {
      originalUrl: convertS3UrlToCDN(location),
      key,
    });
  } catch (err) {
    console.warn(`⚠️ Video shrink not available: ${err.message}`);
  }
};

module.exports = {
  queueVideoShrink,
  createVideoShrinker,
  makePostStore,
  planShrink,
  planMobileCopy,
  parseProbe,
  run,
  uploadHlsDirToS3,
  MAIN_PROFILE,
  MOBILE_PROFILE,
};
