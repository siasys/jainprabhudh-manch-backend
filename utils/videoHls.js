// Turns a post video into HLS: the video is cut into 4-second chunks at up to
// four qualities (360p, 540p, 720p, 1080p — the top matches the 1080p main
// copy), plus a master playlist that lists them.
//
// The web player (hls.js) downloads the chunks in order and picks the quality
// for each chunk from the measured download speed, so playback starts fast on
// a slow connection and gets sharper when the connection allows it.
//
// Runs inside the background video job (utils/videoShrink.js), after the
// 1080p main copy and the 720p url720 copy. Those MP4s stay as they are, so
// the mobile app and any browser that cannot play HLS keep working; the
// playlist address goes in media.hls.
//
// Set VIDEO_HLS=off to turn it off.

const path = require("path");
const fs = require("fs").promises;

// Short side in pixels → target video bitrate (kbps). Bitrates suit phone
// screens; the player only climbs to a rung the connection can sustain.
const HLS_RUNGS = [
  { short: 360, kbps: 700 },
  { short: 540, kbps: 1200 },
  { short: 720, kbps: 2000 },
  { short: 1080, kbps: 3500 }, // under the main copy's 4000k cap
];
const SEGMENT_SECONDS = 4;
const AUDIO_K = 96;
const MAX_FPS = 30;
const MASTER_NAME = "master.m3u8";
const HLS_SUFFIX = "_hls";

// Rungs no larger than the source (never upscale). A source smaller than the
// lowest rung gets a single rung at its own size.
const pickRungs = (shortSide) => {
  const rungs = HLS_RUNGS.filter((r) => r.short <= shortSide);
  return rungs.length ? rungs : [{ short: 0, kbps: HLS_RUNGS[0].kbps }];
};

// Decides whether to make HLS and how. Returns {skip: reason} or
// {rungs, args(inPath, outDir)}.
const planHls = (info) => {
  if (!info) return { skip: "not a readable video" };
  // Converting HDR without tone mapping washes out the colours (same rule as
  // the MP4 shrink), so those keep playing the original file.
  if (info.hdr) return { skip: "HDR video" };

  const portrait = info.width <= info.height;
  const rungs = pickRungs(Math.min(info.width, info.height));
  const n = rungs.length;
  const scale = (r) =>
    r.short === 0
      ? "scale=trunc(iw/2)*2:trunc(ih/2)*2"
      : portrait
        ? `scale=${r.short}:-2`
        : `scale=-2:${r.short}`;

  const pre = info.fps > MAX_FPS + 1 ? `fps=${MAX_FPS},` : "";
  const filter =
    `[0:v]${pre}split=${n}` +
    rungs.map((_, i) => `[s${i}]`).join("") +
    ";" +
    rungs.map((r, i) => `[s${i}]${scale(r)}[v${i}]`).join(";");

  const args = (inPath, outDir) => {
    const a = ["-hide_banner", "-nostdin", "-y", "-i", inPath];
    a.push("-filter_complex", filter);
    rungs.forEach((_, i) => {
      a.push("-map", `[v${i}]`);
      if (info.hasAudio) a.push("-map", "0:a:0");
    });
    a.push(
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-profile:v", "main",
      "-pix_fmt", "yuv420p",
      // A keyframe at every chunk boundary, so the player can switch quality
      // between any two chunks.
      "-sc_threshold", "0",
      "-force_key_frames", `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
      "-threads", "2",
    );
    rungs.forEach((r, i) => {
      a.push(
        `-b:v:${i}`, `${r.kbps}k`,
        `-maxrate:v:${i}`, `${Math.round(r.kbps * 1.15)}k`,
        `-bufsize:v:${i}`, `${r.kbps * 2}k`,
      );
    });
    if (info.hasAudio) a.push("-c:a", "aac", "-b:a", `${AUDIO_K}k`, "-ac", "2");
    a.push(
      "-var_stream_map",
      rungs.map((_, i) => (info.hasAudio ? `v:${i},a:${i}` : `v:${i}`)).join(" "),
      "-f", "hls",
      "-hls_time", String(SEGMENT_SECONDS),
      "-hls_playlist_type", "vod",
      "-hls_flags", "independent_segments",
      "-hls_segment_filename", path.join(outDir, "v%v", "seg_%03d.ts"),
      // No -master_pl_name: the ffmpeg bundled with @ffmpeg-installer (2018)
      // crashes while writing it. writeMaster() below writes it instead.
      path.join(outDir, "v%v", "index.m3u8"),
    );
    return a;
  };

  // Output size of a rung, matching ffmpeg's scale (-2 = keep aspect, even)
  const even = (x) => Math.max(2, Math.round(x / 2) * 2);
  const sizeOf = (r) => {
    // trunc(iw/2)*2: the source size, rounded down to even
    if (r.short === 0) return [Math.floor(info.width / 2) * 2, Math.floor(info.height / 2) * 2];
    return portrait
      ? [r.short, even((r.short * info.height) / info.width)]
      : [even((r.short * info.width) / info.height), r.short];
  };

  // Writes master.m3u8 listing every rung, with bandwidth measured from the
  // chunks ffmpeg actually produced (peak and average bits per second).
  const writeMaster = async (outDir) => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
    for (let i = 0; i < rungs.length; i++) {
      const dir = path.join(outDir, `v${i}`);
      const playlist = await fs.readFile(path.join(dir, "index.m3u8"), "utf8");
      const segments = [...playlist.matchAll(/#EXTINF:([\d.]+),[^\n]*\n([^#\n][^\n]*)/g)].map(
        (m) => ({ duration: Number(m[1]), file: m[2].trim() }),
      );
      if (!segments.length) throw new Error(`rung ${i} has no chunks`);
      let peak = 0;
      let bits = 0;
      let seconds = 0;
      for (const seg of segments) {
        const size = (await fs.stat(path.join(dir, seg.file))).size * 8;
        bits += size;
        seconds += seg.duration;
        if (seg.duration > 0) peak = Math.max(peak, size / seg.duration);
      }
      const [w, h] = sizeOf(rungs[i]);
      lines.push(
        `#EXT-X-STREAM-INF:BANDWIDTH=${Math.ceil(peak)},AVERAGE-BANDWIDTH=${Math.ceil(bits / (seconds || 1))},RESOLUTION=${w}x${h}`,
        `v${i}/index.m3u8`,
      );
    }
    await fs.writeFile(path.join(outDir, MASTER_NAME), lines.join("\n") + "\n");
  };

  return { rungs, args, writeMaster };
};

// Every file under dir, as paths relative to dir (forward slashes).
const listFiles = async (dir, base = dir) => {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
};

const contentTypeFor = (file) =>
  file.endsWith(".m3u8")
    ? "application/vnd.apple.mpegurl"
    : file.endsWith(".ts")
      ? "video/mp2t"
      : "application/octet-stream";

// S3 folder for a video's HLS files: "posts/123-abc.mp4" → "posts/123-abc_hls/".
const hlsPrefixFor = (key) => key.replace(/\.[^./]+$/, "") + HLS_SUFFIX + "/";

module.exports = {
  HLS_RUNGS,
  SEGMENT_SECONDS,
  MASTER_NAME,
  planHls,
  listFiles,
  contentTypeFor,
  hlsPrefixFor,
};
