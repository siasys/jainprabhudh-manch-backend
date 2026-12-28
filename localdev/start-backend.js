// Runs the normal backend (../index.js) on port 4000 with local settings:
//  - local MongoDB from local.env (never the live database)
//  - in-memory cache instead of the cloud Redis (no Redis account needed)
//  - seed images served from localdev/media on LOCAL_MEDIA_PORT
// The backend code itself is not changed.
const path = require("path");
const http = require("http");
const fs = require("fs");
const { loadLocalEnv } = require("./loadLocalEnv");

loadLocalEnv();

// Cloud Redis is not available locally: give the backend an in-memory cache
// with the same get/set/del/keys functions as config/redisClient.js.
const store = new Map();
const alive = (k) => {
  const e = store.get(k);
  if (!e) return undefined;
  if (e.exp && Date.now() > e.exp) {
    store.delete(k);
    return undefined;
  }
  return e;
};
const memRedis = {
  get: async (k) => (alive(k) ? alive(k).v : null),
  set: async (k, v, flag, ttl) => {
    store.set(k, { v, exp: flag === "EX" && ttl ? Date.now() + ttl * 1000 : 0 });
    return "OK";
  },
  del: async (k) => (store.delete(k) ? 1 : 0),
  keys: async (pattern) => {
    const re = new RegExp(
      "^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$",
    );
    return [...store.keys()].filter((k) => alive(k) && re.test(k));
  },
};
const redisPath = require.resolve(path.join(__dirname, "..", "config", "redisClient.js"));
require.cache[redisPath] = { id: redisPath, filename: redisPath, loaded: true, exports: memRedis };

// Serve seed images (localdev/media) so posts and stories show real pictures.
const mediaDir = path.join(__dirname, "media");
const mediaPort = Number(process.env.LOCAL_MEDIA_PORT || 4001);
const types = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4" };
http
  .createServer((req, res) => {
    const name = path.basename(decodeURIComponent((req.url || "").split("?")[0]));
    const file = path.join(mediaDir, name);
    if (!name || !file.startsWith(mediaDir) || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end("not found");
    }
    res.writeHead(200, {
      "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(mediaPort, "0.0.0.0", () =>
    console.log(`Local seed images at http://localhost:${mediaPort}/media/<file>`),
  );

console.log(`Backend starting against ${process.env.MONGODB_URL}`);
process.chdir(path.join(__dirname, ".."));
require("../index.js");
