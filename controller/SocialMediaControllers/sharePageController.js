// ✅ NEW (Share): jaintva.com/post/:id ke liye HTML page — WhatsApp / Facebook / Telegram preview
//
// Kyun: jaintva.com ab Render static site par hai. Netlify ka Edge Function (share-meta.js)
// wahan nahi chalta, isliye WhatsApp ko sirf default card ("Jaintva") milta tha.
//
// Kaise:
//   Render static site rule:  /post/:id  →  (Rewrite)  →  BACKEND/api/share/page/:id
//   1. Ye API site ka asli index.html laati hai (5 min cache)
//   2. Usme us post ke OG tags (thumbnail, caption, "Reel by X • Jaintva") daalti hai
//   3. Wahi HTML lautati hai — browser me normal React site khulti hai (URL jaintva.com hi rehta hai),
//      WhatsApp ko post ka card milta hai
//
// shareController.js ka koi logic nahi badla — meta wahi getShareMeta se aata hai.

const https = require("https");
const http = require("http");
const mongoose = require("mongoose");
const { getShareMeta } = require("./shareController");

const WEB_APP_URL = (process.env.WEB_APP_URL || "https://jaintva.com").replace(
  /\/+$/,
  "",
);
const DEFAULT_IMAGE =
  process.env.SHARE_DEFAULT_IMAGE || `${WEB_APP_URL}/og-default.png`;

const INDEX_TTL = 5 * 60 * 1000; // index.html 5 min cache (naya deploy 5 min me dikhega)
const META_TTL = 5 * 60 * 1000; // har post ki meta 5 min cache (har view par DB hit nahi)
const META_CACHE_MAX = 500;

let indexCache = { html: null, at: 0 };
const metaCache = new Map(); // postId -> { meta, at }

const esc = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// ── Site ka index.html (Render static site se) ──
const fetchText = (url, timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(
      url,
      {
        headers: { "user-agent": "JaintvaSharePage/1.0", accept: "text/html" },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`index.html status ${res.statusCode}`));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(data));
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () =>
      req.destroy(new Error("index.html timeout")),
    );
  });

const getIndexHtml = async () => {
  if (indexCache.html && Date.now() - indexCache.at < INDEX_TTL) {
    return indexCache.html;
  }
  try {
    // /index.html asli file hai — rewrite rule ise backend par nahi bhejta (loop nahi)
    const html = await fetchText(`${WEB_APP_URL}/index.html`);
    if (html && html.includes("</head>")) {
      indexCache = { html, at: Date.now() };
      return html;
    }
  } catch (e) {
    console.error("[sharePage] index.html fetch failed:", e.message);
  }
  return indexCache.html; // purana cache ho to wahi (warna null)
};

// ── Post ki meta — existing getShareMeta handler se hi (logic same) ──
const runShareMeta = (postId) =>
  new Promise((resolve) => {
    const req = { params: { postId } };
    const res = {
      set: () => res,
      status: () => res,
      json: (body) => resolve(body?.data || null),
    };
    try {
      getShareMeta(req, res, () => resolve(null)); // error → null
    } catch (e) {
      resolve(null);
    }
  });

const getMeta = async (postId) => {
  const hit = metaCache.get(postId);
  if (hit && Date.now() - hit.at < META_TTL) return hit.meta;
  const meta = await runShareMeta(postId);
  if (meta) {
    if (metaCache.size >= META_CACHE_MAX) {
      metaCache.delete(metaCache.keys().next().value); // sabse purana hatao
    }
    metaCache.set(postId, { meta, at: Date.now() });
  }
  return meta;
};

const buildTags = (m, fallbackUrl) => {
  const title = esc(m.title || "Jaintva");
  const description = esc(m.description || "");
  const image = esc(m.image || DEFAULT_IMAGE);
  const url = esc(m.url || fallbackUrl);

  const tags = [
    `<meta name="description" content="${description}" />`,
    `<meta property="og:site_name" content="Jaintva" />`,
    `<meta property="og:type" content="${esc(m.type || "article")}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:secure_url" content="${image}" />`,
    `<meta property="og:image:alt" content="${title}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
  ];

  if (m.video) {
    const video = esc(m.video);
    tags.push(
      `<meta property="og:video" content="${video}" />`,
      `<meta property="og:video:secure_url" content="${video}" />`,
      `<meta property="og:video:type" content="video/mp4" />`,
    );
  }
  return tags.join("\n    ");
};

// ✅ WhatsApp card me title 2 line dikhata hai, description sirf 1 line (kat jaata hai).
// Isliye caption ko title me daalte hain (Instagram jaisa) aur "Reel by X • Jaintva" neeche.
// Sirf is page ke liye — getShareMeta ka response nahi badla.
const GENERIC_DESC = [
  "See this post on Jaintva.",
  "Jaintva — the social platform for the Jain community.",
];
const toCardMeta = (meta) => {
  const caption = String(meta.description || "").trim();
  if (!caption || GENERIC_DESC.includes(caption)) return meta; // caption nahi → jaisa tha
  const short =
    caption.length > 110 ? `${caption.slice(0, 107).trim()}…` : caption;
  return { ...meta, title: short, description: meta.title || "Jaintva" };
};

const injectMeta = (html, meta, pageUrl) => {
  // index.html ke default description / og / twitter tags hata ke post ke tags
  let out = html.replace(
    /\s*<meta\s+(?:property|name)="(?:og:[^"]*|twitter:[^"]*|description)"[^>]*>/gi,
    "",
  );
  out = out.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${esc(meta.title || "Jaintva")}</title>`,
  );
  return out.replace("</head>", `    ${buildTags(meta, pageUrl)}\n  </head>`);
};

// ─────────────────────────────────────────────
// GET /api/share/page/:postId   (public)
// Render static site ka rewrite yahan aata hai — browser + crawlers dono
// ─────────────────────────────────────────────
const getSharePage = async (req, res) => {
  const { postId } = req.params;
  const pageUrl = `${WEB_APP_URL}/post/${postId}`;

  // Ye HTML jaintva.com ke naam se khulta hai — backend ke security headers
  // (agar helmet laga ho) React site ke fonts / ads / images ko block na karein
  res.removeHeader("Content-Security-Policy");
  res.removeHeader("Content-Security-Policy-Report-Only");
  res.removeHeader("Cross-Origin-Embedder-Policy");
  res.removeHeader("Cross-Origin-Resource-Policy");

  const html = await getIndexHtml();
  if (!html) {
    // index.html hi na mile (bahut rare) — home par bhej do
    return res.redirect(302, WEB_APP_URL);
  }

  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", "public, max-age=0, must-revalidate");

  // Galat id → normal page (React khud "Post not found" dikhayega)
  if (!mongoose.Types.ObjectId.isValid(postId)) {
    return res.status(200).send(html);
  }

  let meta = null;
  try {
    meta = await getMeta(postId);
  } catch (e) {
    meta = null;
  }

  // Meta na mile to default tags wala page (site phir bhi chalegi)
  if (!meta) return res.status(200).send(html);

  return res.status(200).send(injectMeta(html, toCardMeta(meta), pageUrl));
};

module.exports = { getSharePage };
