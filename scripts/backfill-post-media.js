/**
 * Gives media on old posts what new uploads now get automatically:
 *
 *   images → small (~320px), medium (~720px) and large (≤1080px) copies in
 *            media.small / .medium / .large — the same copies new uploads get
 *            (utils/imageVariants.js) — so the web loads them step by step
 *   videos → HLS chunks (4 s, 360p/540p/720p/1080p) in media.hls, so the web
 *            streams them and adapts quality to the connection
 *
 * Files are read from S3, the new files are written next to the originals
 * (nothing existing is changed or deleted), then every post using that file
 * gets the new field. Safe to stop and rerun: finished media is skipped.
 *
 *   node scripts/backfill-post-media.js                    # dry run: counts only
 *   node scripts/backfill-post-media.js --apply            # do it
 *
 * Options:
 *   --only=images | --only=videos    one kind only (default: both)
 *   --limit=N                        at most N files of each kind this run
 *   --post=<postId>                  just one post (good for a first try)
 *   --concurrency=N                  images processed in parallel (default 4)
 *   --retry-skipped                  retry media an earlier run marked skipped
 *   --allow-remote                   required for a non-local database
 *
 * Videos are converted one at a time with ffmpeg (2 threads), about 0.2–1×
 * the video's length each. To keep the API responsive, run it on a quiet
 * hour or on a machine other than the API server (same .env).
 *
 * Media that can't be converted (HDR video, file missing from S3, ffmpeg
 * error) is marked with variantsSkipped / hlsSkipped and the reason, so reruns
 * don't retry it unless --retry-skipped is given. The site keeps showing the
 * original file for those.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { pipeline } = require("stream/promises");
const { MongoClient, ObjectId } = require("mongodb");
const { checkDb } = require("./lib/dbGuard");
const { extractS3KeyFromUrl, convertS3UrlToCDN } = require("../utils/s3Utils");
const { parseProbe, run } = require("../utils/videoShrink");
const { planHls, hlsPrefixFor } = require("../utils/videoHls");

const FFMPEG_TIMEOUT_MS = 20 * 60 * 1000;
const TMP_PREFIX = "vbackfill_";

// ── Options ─────────────────────────────────────────────────────────────────
const parseArgs = (argv) => {
  const get = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : undefined;
  };
  const only = get("only");
  if (only && only !== "images" && only !== "videos") {
    throw new Error(`--only must be "images" or "videos", not "${only}"`);
  }
  const post = get("post");
  if (post && !ObjectId.isValid(post)) throw new Error(`--post: "${post}" is not a post id`);
  return {
    images: only !== "videos",
    videos: only !== "images",
    limit: get("limit") ? Math.max(1, Number(get("limit"))) : Infinity,
    post,
    concurrency: Math.max(1, Number(get("concurrency")) || 4),
    retrySkipped: argv.includes("--retry-skipped"),
  };
};

// ── Finding work ────────────────────────────────────────────────────────────
// Media entries still needing work, as a filter for $elemMatch / arrayFilters
const pendingImage = (retrySkipped) => ({
  type: "image",
  url: { $type: "string", $ne: "" },
  small: { $exists: false },
  ...(retrySkipped ? {} : { variantsSkipped: { $exists: false } }),
});
const pendingVideo = (retrySkipped) => ({
  type: "video",
  url: { $type: "string", $ne: "" },
  hls: { $exists: false },
  ...(retrySkipped ? {} : { hlsSkipped: { $exists: false } }),
});

// Matches the same conditions as pendingImage/pendingVideo, for a JS object
const isPending = (m, kind, retrySkipped) =>
  m &&
  m.type === kind &&
  typeof m.url === "string" &&
  m.url !== "" &&
  (kind === "image" ? !m.small : !m.hls) &&
  (retrySkipped || !(kind === "image" ? m.variantsSkipped : m.hlsSkipped));

/**
 * Unique file URLs still needing work, newest posts first.
 * Several posts can share one file (shares, reposts): it is converted once.
 * @returns {Promise<{urls: string[], posts: number}>}
 */
const findPending = async (posts, kind, opts) => {
  const elem = kind === "image" ? pendingImage(opts.retrySkipped) : pendingVideo(opts.retrySkipped);
  const query = { media: { $elemMatch: elem } };
  if (opts.post) query._id = new ObjectId(opts.post);
  const urls = new Set();
  let postCount = 0;
  const cursor = posts
    .find(query, { projection: { media: 1 } })
    .sort({ _id: -1 });
  for await (const post of cursor) {
    postCount += 1;
    for (const m of post.media || []) {
      if (isPending(m, kind, opts.retrySkipped)) urls.add(m.url);
    }
  }
  return { urls: [...urls].slice(0, opts.limit), posts: postCount, total: urls.size };
};

// Sets fields on every media entry (in every post) that uses this file URL
const setOnMedia = async (posts, url, fields) => {
  const $set = {};
  for (const [k, v] of Object.entries(fields)) $set[`media.$[m].${k}`] = v;
  const result = await posts.updateMany(
    { "media.url": url },
    { $set },
    { arrayFilters: [{ "m.url": url }] },
  );
  return result.modifiedCount;
};

// ── S3 ──────────────────────────────────────────────────────────────────────
// Only files in our own bucket / CDN can be read back
const isOurFile = (url) =>
  [process.env.CLOUDFRONT_DOMAIN, process.env.AWS_BUCKET_NAME]
    .filter(Boolean)
    .some((host) => {
      try {
        return new URL(url).host.includes(host);
      } catch {
        return false;
      }
    });

const isMissing = (err) =>
  err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404;

const defaultStorage = () => {
  const { s3Client } = require("../config/s3Config");
  const { GetObjectCommand } = require("@aws-sdk/client-s3");
  const get = (key) =>
    s3Client.send(new GetObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: key }));
  return {
    readBuffer: async (key) => Buffer.from(await (await get(key)).Body.transformToByteArray()),
    // Streams to disk: videos can be large
    downloadTo: async (key, file) => pipeline((await get(key)).Body, fs.createWriteStream(file)),
    // Same copies, names and S3 settings as a new upload (middlewares/upload.js).
    // Returns null when the image can't be read; throws when an upload fails
    // (so that file is retried next run instead of being marked skipped).
    uploadImageVariants: async (buffer, key) => {
      const { PutObjectCommand } = require("@aws-sdk/client-s3");
      const { makeImageVariants, variantKey } = require("../utils/imageVariants");
      const variants = await makeImageVariants(buffer);
      if (!variants) return null;
      const urls = {};
      await Promise.all(
        Object.entries(variants).map(async ([name, v]) => {
          const k = variantKey(key, name);
          await s3Client.send(
            new PutObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: k,
              Body: v.buffer,
              ContentType: "image/jpeg",
              CacheControl: "public, max-age=31536000, immutable",
            }),
          );
          urls[name] = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${k}`;
        }),
      );
      return urls;
    },
    uploadHlsDir: (dir, prefix) => require("../utils/videoShrink").uploadHlsDirToS3(dir, prefix),
  };
};

// ── Work ────────────────────────────────────────────────────────────────────
const backfillImage = async (url, { posts, storage }) => {
  if (!isOurFile(url)) {
    return { skipped: "not in our bucket", updated: await setOnMedia(posts, url, { variantsSkipped: "not in our bucket" }) };
  }
  const key = extractS3KeyFromUrl(url);
  let buffer;
  try {
    buffer = await storage.readBuffer(key);
  } catch (err) {
    if (isMissing(err)) {
      return { skipped: "file missing", updated: await setOnMedia(posts, url, { variantsSkipped: "file missing" }) };
    }
    throw err; // network / permissions: leave it for the next run
  }
  const made = await storage.uploadImageVariants(buffer, key);
  const sizes = {};
  for (const name of ["small", "medium", "large"]) {
    if (made?.[name]) sizes[name] = convertS3UrlToCDN(made[name]);
  }
  // All three or nothing: an image sharp can't read is marked, a failed
  // upload is retried next run
  if (!made) {
    return { skipped: "not a readable image", updated: await setOnMedia(posts, url, { variantsSkipped: "not a readable image" }) };
  }
  if (!sizes.small || !sizes.medium || !sizes.large) throw new Error("image copies upload failed");
  return { sizes, updated: await setOnMedia(posts, url, sizes) };
};

const backfillVideo = async (url, { posts, storage, ffmpegPath, tmpDir = os.tmpdir() }) => {
  const skip = async (reason) => ({
    skipped: reason,
    updated: await setOnMedia(posts, url, { hlsSkipped: reason }),
  });
  if (!isOurFile(url)) return skip("not in our bucket");

  const key = extractS3KeyFromUrl(url);
  const base = path.join(tmpDir, `${TMP_PREFIX}${Date.now()}_${Math.round(Math.random() * 1e9)}`);
  const inPath = base + (path.extname(key) || ".mp4");
  const outDir = base + "_hls";
  try {
    try {
      await storage.downloadTo(key, inPath);
    } catch (err) {
      if (isMissing(err)) return skip("file missing");
      throw err;
    }
    const info = parseProbe((await run(ffmpegPath, ["-hide_banner", "-i", inPath], 60000)).stderr);
    const plan = planHls(info);
    if (plan.skip) return skip(plan.skip);

    const { code, stderr } = await run(ffmpegPath, plan.args(inPath, outDir), FFMPEG_TIMEOUT_MS);
    if (code !== 0) {
      console.warn(`   ffmpeg: ${stderr.slice(-300).trim()}`);
      // -1: killed (our timeout) or crashed
      return skip(code === -1 ? "ffmpeg killed or crashed" : "ffmpeg failed");
    }
    await plan.writeMaster(outDir);
    const hls = await storage.uploadHlsDir(outDir, hlsPrefixFor(key));
    return { hls, rungs: plan.rungs.map((r) => r.short || "src"), updated: await setOnMedia(posts, url, { hls }) };
  } finally {
    await fs.promises.rm(inPath, { force: true }).catch(() => {});
    await fs.promises.rm(outDir, { recursive: true, force: true }).catch(() => {});
  }
};

// Runs fn over items with a fixed number in flight; stops early when asked
const runPool = async (items, concurrency, fn, shouldStop) => {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !shouldStop()) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
};

const short = (url) => (url.length > 90 ? "…" + url.slice(-89) : url);

/**
 * @param deps { posts, storage, ffmpegPath, apply, opts, tmpDir?, shouldStop? }
 * @returns summary counts per kind
 */
const backfill = async ({ posts, storage, ffmpegPath, apply, opts, tmpDir, shouldStop = () => false }) => {
  const summary = {};
  for (const kind of ["image", "video"]) {
    if (kind === "image" ? !opts.images : !opts.videos) continue;
    const { urls, posts: postCount, total } = await findPending(posts, kind, opts);
    const s = (summary[kind + "s"] = { found: total, posts: postCount, done: 0, skipped: 0, failed: 0 });
    console.log(
      `\n${kind === "image" ? "🖼️  Images" : "🎬 Videos"}: ${total} file(s) in ${postCount} post(s) need ${kind === "image" ? "small/medium/large copies" : "HLS"}` +
        (urls.length < total ? ` (doing ${urls.length} this run, --limit)` : ""),
    );
    if (!apply) {
      urls.slice(0, 5).forEach((u) => console.log(`   e.g. ${short(u)}`));
      continue;
    }

    const handle = async (url, i) => {
      const label = `   [${i + 1}/${urls.length}]`;
      const started = Date.now();
      try {
        const r =
          kind === "image"
            ? await backfillImage(url, { posts, storage })
            : await backfillVideo(url, { posts, storage, ffmpegPath, tmpDir });
        const secs = ((Date.now() - started) / 1000).toFixed(1);
        if (r.skipped) {
          s.skipped += 1;
          console.log(`${label} ⏭  ${r.skipped}: ${short(url)}`);
        } else {
          s.done += 1;
          const what = kind === "image" ? "copies made" : `HLS ${r.rungs.join("/")}`;
          console.log(`${label} ✅ ${what} in ${secs}s, ${r.updated} post(s): ${short(url)}`);
        }
      } catch (err) {
        s.failed += 1;
        console.warn(`${label} ❌ ${err.message} (will retry next run): ${short(url)}`);
      }
    };
    await runPool(urls, kind === "image" ? opts.concurrency : 1, handle, shouldStop);
    if (shouldStop()) console.log("   Stopped early; rerun to continue.");
  }
  return summary;
};

const main = async () => {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const { url, apply } = checkDb();

  let ffmpegPath = "ffmpeg";
  try {
    ffmpegPath = require("@ffmpeg-installer/ffmpeg").path;
  } catch {
    /* system ffmpeg */
  }

  // Ctrl+C: finish the files in progress, then stop
  let stopping = false;
  process.on("SIGINT", () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log("\nStopping after the current file(s)… (Ctrl+C again to quit now)");
  });

  const client = await MongoClient.connect(url);
  try {
    const summary = await backfill({
      posts: client.db().collection("posts"),
      storage: apply ? defaultStorage() : null,
      ffmpegPath,
      apply,
      opts,
      shouldStop: () => stopping,
    });
    console.log("\nSummary:", JSON.stringify(summary));
    if (!apply) console.log("Dry run — nothing was changed. Add --apply to do it.");
  } finally {
    await client.close();
  }
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { main, backfill, backfillImage, backfillVideo, findPending, parseArgs, isPending, defaultStorage };
