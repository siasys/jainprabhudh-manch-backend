// Shrinks post videos after upload, so Home and Minis stream smaller files.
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

const SHORT_SIDE = 720; // 1080x1920 -> 720x1280
const CRF = 26;
const MAX_RATE_K = 1800;
const AUDIO_K = 128;
const MAX_FPS = 30;
const MIN_SAVING = 0.15;
// Already light enough: 720p or smaller, H.264, at most 2 Mbps.
const LIGHT_KBPS = 2000;
// Not worth converting.
const MIN_BYTES = 1.5 * 1024 * 1024;
// Waiting for a post plus waiting to be converted.
const MAX_JOBS = 20;
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
// The post is saved right after the upload; look for it a few times.
const FIND_POST_DELAYS_MS = [2000, 8000, 20000, 30000];
const TMP_PREFIX = "vshrink_";
const COPY_SUFFIX = "_720p.mp4";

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
const planShrink = (info) => {
  if (!info) return { skip: "not a readable video" };
  if (info.hdr) return { skip: "HDR video" };
  const shortSide = Math.min(info.width, info.height);
  const light =
    shortSide <= SHORT_SIDE &&
    info.codec === "h264" &&
    info.kbps > 0 &&
    info.kbps <= LIGHT_KBPS;
  if (light) return { skip: "already small" };

  const filters = [
    shortSide > SHORT_SIDE
      ? info.width <= info.height
        ? `scale=${SHORT_SIDE}:-2`
        : `scale=-2:${SHORT_SIDE}`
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
      String(CRF),
      "-maxrate",
      `${MAX_RATE_K}k`,
      "-bufsize",
      `${MAX_RATE_K * 2}k`,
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
  tmpDir = os.tmpdir(),
  findPostDelays = FIND_POST_DELAYS_MS,
  log = console,
}) => {
  const queue = [];
  let converting = false;
  let jobs = 0;

  // Converts one video and points its posts at the copy.
  const convert = async ({ inPath, originalUrl, key }) => {
    const info = parseProbe(
      (await run(ffmpegPath, ["-hide_banner", "-i", inPath], 60000)).stderr,
    );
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
});

// Temp files left by a restart in the middle of a job.
const removeStaleTempFiles = async (dir) => {
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of await fs.readdir(dir)) {
      if (!name.startsWith(TMP_PREFIX)) continue;
      const file = path.join(dir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.unlink(file).catch(() => {});
    }
  } catch (err) {
    // Not important.
  }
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
  parseProbe,
};
