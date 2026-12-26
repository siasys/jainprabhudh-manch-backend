const { createCanvas, loadImage, registerFont } = require("canvas");
const QRCode = require("qrcode");
const JainAadhar = require("../../model/UserRegistrationModels/jainAadharModel");
const path = require("path");
const fs = require("fs");
const axios = require("axios");
const sharp = require("sharp");
// Force Pango backend (fixes Devanagari rendering issue)
process.env.PANGOCAIRO_BACKEND = "fontconfig";

// ================= FONT LOAD =================
const fontPath = path.resolve(
  __dirname,
  "../../Public/fonts/NotoSansDevanagari-Regular.ttf",
);

if (fs.existsSync(fontPath)) {
  registerFont(fontPath, { family: "NotoDevanagari" });
  //  console.log("✅ Font Loaded");
} else {
  console.error("❌ Font not found:", fontPath);
}

// ================= SCRIPT DETECTION HELPERS (ADDITIVE) =================
/**
 * Detect Devanagari script (Hindi/Marathi)
 * Unicode range: \u0900-\u097F
 */
function isDevanagariScript(text) {
  if (!text) return false;
  const devanagariRegex = /[\u0900-\u097F]/g;
  return devanagariRegex.test(String(text));
}

/**
 * Detect Gujarati script
 * Unicode range: \u0A80-\u0AFF
 */
function isGujaratiScript(text) {
  if (!text) return false;
  const gujaratiRegex = /[\u0A80-\u0AFF]/g;
  return gujaratiRegex.test(String(text));
}

/**
 * Auto-detect script and return correct font family
 * NotoDevanagari supports both Devanagari (Hindi/Marathi) and Gujarati
 */
function getCorrectFont(text, fontSize = 24, isBold = false) {
  const isDev = isDevanagariScript(text);
  const isGuj = isGujaratiScript(text);

  const fontWeight = isBold ? "bold " : "";
  const baseFontSize = `${fontSize}px`;

  if (isDev || isGuj) {
    // Use Devanagari font for Hindi, Marathi, Gujarati
    return `${fontWeight}${baseFontSize} NotoDevanagari`;
  }

  // Fallback to Georgia for English/Numbers
  return `${fontWeight}${baseFontSize} Georgia`;
}

/**
 * Verify font is loaded at startup (ADDITIVE)
 */
function verifyFontLoaded() {
  if (!fs.existsSync(fontPath)) {
    console.warn("⚠️ Devanagari font not found at:", fontPath);
    console.warn("⚠️ Hindi/Marathi/Gujarati text may not render correctly");
    return false;
  }
  //console.log("✅ Devanagari font verified for regional languages");
  return true;
}

// Run verification on startup
verifyFontLoaded();

// ================= TEMPLATE PRELOAD =================
const FRONT_TEMPLATE_PATH = path.join(
  __dirname,
  "../../Public/shravak_front_new.png",
);
const BACK_TEMPLATE_PATH = path.join(
  __dirname,
  "../../Public/shravak_back_new.png",
);
let templateFront;
let templateBack;

// Helper: format DOB as DD/MM/YYYY
function formatDOB(dob) {
  if (!dob) return "N/A";
  const d = new Date(dob);
  if (isNaN(d.getTime())) {
    // agar already string format me hai "YYYY-MM-DD" type
    const parts = String(dob).split(/[-/]/);
    if (parts.length === 3 && parts[0].length === 4) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return String(dob);
  }
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}
async function loadTemplates() {
  try {
    templateFront = await loadImage(FRONT_TEMPLATE_PATH);
    templateBack = await loadImage(BACK_TEMPLATE_PATH);

    // console.log("✅ Card Templates Loaded");
  } catch (err) {
    console.error("❌ Template Load Error:", err);
  }
}

loadTemplates();

// ================= SHRAVAK CARD (NEW UI) - TEXT =================
// Text shravakText.js se banta hai (fonts usi file ke andar hain), isliye Windows aur
// Render dono par same dikhta hai. Styles:
// "label" = halka, "data" = father name/DOB/address, "title" = name + card number
const { createPen } = require("./shravakText");

// ================= SHRAVAK CARD (NEW UI) - DRAW HELPERS =================
const SHRAVAK_COLORS = {
  text: "#1b2133",
  data: "#2d3242",
  label: "#6f6a62",
  red: "#c0211f",
  goldDark: "#a87f35",
  gold: "#d9ae57",
  goldLight: "#f0d696",
};

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Rounded box with soft shadow (shadow values canvas scale follow nahi karte, isliye * scale)
function drawBox(ctx, x, y, w, h, r, fill, scale, shadow) {
  ctx.save();
  if (shadow) {
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur * scale;
    ctx.shadowOffsetY = shadow.y * scale;
  }
  ctx.fillStyle = fill;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.restore();
}

// Horizontal line jo right side me fade hoti hai
function drawFadeLine(ctx, x1, x2, y, thickness, stops) {
  const g = ctx.createLinearGradient(x1, 0, x2, 0);
  stops.forEach(([at, color]) => g.addColorStop(at, color));
  ctx.fillStyle = g;
  ctx.fillRect(x1, y - thickness / 2, x2 - x1, thickness);
}

const THIN_LINE = [
  [0, "rgba(168,127,53,0.45)"],
  [1, "rgba(217,174,87,0.25)"],
];

// Letter-spacing wala text (card number ke liye)
function trackedWidth(pen, text, spacing) {
  return [...text].reduce((w, ch) => w + pen.width(ch) + spacing, 0) - spacing;
}
function drawTracked(pen, text, x, y, spacing) {
  for (const ch of text) {
    pen.text(ch, x, y);
    x += pen.width(ch) + spacing;
  }
}

// Text ko maxWidth me lines me todta hai; bahut lamba single word bhi tootega
function splitLines(pen, text, maxWidth) {
  const lines = [];
  let line = "";
  for (const word of text.split(/[ \t\r\n]+/).filter(Boolean)) {
    const test = line ? `${line} ${word}` : word;
    if (pen.width(test) <= maxWidth) {
      line = test;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const { segment } of new Intl.Segmenter().segment(word)) {
      if (line && pen.width(line + segment) > maxWidth) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// Options [size, maxLines, lineHeight] me se pehla jo fit ho; warna last option + "..."
function fitText(pen, text, style, maxWidth, options) {
  let result;
  for (const [size, maxLines, lineHeight] of options) {
    pen.font(size, style);
    const lines = splitLines(pen, text, maxWidth);
    result = { lines, size, lineHeight };
    if (lines.length <= maxLines) return result;
    result.lines = lines.slice(0, maxLines);
  }
  const last = result.lines.length - 1;
  let tail = result.lines[last];
  while (tail && pen.width(`${tail}...`) > maxWidth) {
    tail = tail.slice(0, -1);
  }
  result.lines[last] = `${tail}...`;
  return result;
}

// Text ko centerY par vertically center karne ke liye baseline (cap height = 0.74 x size)
const midBaseline = (centerY, size) => centerY + size * 0.37;

// Father / Husband name logic (label + value dono)
// Married Female → Husband's name | Male (any) + Unmarried Female → Father's name
function getGuardian(application) {
  const father =
    application.fatherName ||
    application.pitaOrpatiName ||
    application.pitaKaNaam;

  if (application.gender === "Female" && application.marriedStatus === "Yes") {
    const husband =
      application.husbandName ||
      application.husbandWifeName ||
      application.pitaOrpatiName;
    if (husband) return { label: "Husband's name", value: husband };
    // Husband name record me nahi hai → father name, sahi label ke saath
    if (!father) return { label: "Husband's name", value: "N/A" };
  }
  return { label: "Father's name", value: father || "N/A" };
}

const generateJainAadharCard = async (req, res) => {
  try {
    const { id } = req.params;
    const application = await JainAadhar.findById(id);

    if (!application) {
      return res.status(404).json({ message: "Application not found" });
    }

    const guardian = getGuardian(application);
    const cardNumber = String(application.jainAadharNumber || "N/A");
    const C = SHRAVAK_COLORS;

    // === Create Canvas ===
    // Saare coordinates 1011x639 card ke hisab se hain; SCALE sirf sharpness badhata hai.
    // Purana exact pixel size (1011 x 1318) chahiye to SCALE = 1 kar do.
    const SCALE = 2;
    const GAP_BETWEEN_CARDS = 40;
    const width = 1011,
      height = 639;
    const combinedCanvas = createCanvas(
      width * SCALE,
      (height * 2 + GAP_BETWEEN_CARDS) * SCALE,
    );
    const ctx = combinedCanvas.getContext("2d");
    ctx.scale(SCALE, SCALE);
    const pen = await createPen(ctx);

    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height * 2 + GAP_BETWEEN_CARDS);

    // ================= FRONT SIDE =================
    const frontTemplate =
      templateFront || (await loadImage(FRONT_TEMPLATE_PATH));
    ctx.drawImage(frontTemplate, 0, 0, width, height);

    // CARD NUMBER BOX (top right)
    pen.font(23, "title");
    const numberWidth = trackedWidth(pen, cardNumber, 1.6);
    const pillWidth = Math.max(200, numberWidth + 38);
    drawBox(ctx, 957 - pillWidth, 36, pillWidth, 72, 13, "#ffffff", SCALE, {
      color: "rgba(200,60,40,0.20)",
      blur: 12,
      y: 5,
    });
    ctx.fillStyle = C.red;
    drawTracked(pen, cardNumber, 938 - numberWidth, 92, 1.6);
    ctx.fillStyle = C.label;
    pen.font(14.5);
    pen.text("Card number", 939 - pen.width("Card number"), 61);

    // PROFILE IMAGE (white frame + gold border)
    drawBox(ctx, 728, 187, 229, 296, 27, "#ffffff", SCALE, {
      color: "rgba(90,60,20,0.28)",
      blur: 14,
      y: 6,
    });
    const goldBorder = ctx.createLinearGradient(734, 193, 951, 477);
    goldBorder.addColorStop(0, C.goldLight);
    goldBorder.addColorStop(0.45, C.gold);
    goldBorder.addColorStop(1, "#8a6420");
    drawBox(ctx, 734, 193, 217, 284, 22, goldBorder, SCALE);
    drawBox(ctx, 739, 198, 207, 274, 17, "#f1eee8", SCALE);

    if (application.userProfile) {
      const profileRes = await axios.get(application.userProfile, {
        responseType: "arraybuffer",
      });
      const resizedBuffer = await sharp(profileRes.data)
        .rotate() // mobile photo ka EXIF rotation theek karta hai
        .resize(207 * SCALE, 274 * SCALE)
        .flatten({ background: "#f1eee8" })
        .jpeg({ quality: 90 })
        .toBuffer();
      const profileImg = await loadImage(resizedBuffer);

      ctx.save();
      roundRectPath(ctx, 739, 198, 207, 274, 17);
      ctx.clip();
      ctx.drawImage(profileImg, 739, 198, 207, 274);
      ctx.restore();
    }

    // NAME (max 2 lines, neeche se align taaki gold line se gap same rahe)
    const name = fitText(pen, String(application.name || "N/A"), "title", 594, [
      [45, 2, 49],
      [40, 2, 45],
      [35, 2, 41],
      [30, 2, 37],
    ]);
    // Ek line ka naam ho to poora block upar aata hai, taaki photo ke beech me align rahe
    const shiftY = name.lines.length === 1 ? -24 : 0;
    ctx.fillStyle = C.text;
    name.lines.forEach((line, i) => {
      const fromBottom = name.lines.length - 1 - i;
      pen.text(line, 97, 275 + shiftY - fromBottom * name.lineHeight);
    });
    const goldLineY = 303 + shiftY;
    drawFadeLine(ctx, 97, 690, goldLineY, 2.5, [
      [0, C.goldDark],
      [0.5, C.gold],
      [1, "rgba(240,214,150,0.5)"],
    ]);

    // FATHER/HUSBAND, DOB, MUL JAIN
    // Har row ki height same; label aur value dono row ke beech me center hote hain
    const ROW_HEIGHT = 60;
    const rows = [
      [guardian.label, guardian.value],
      ["Date of birth", formatDOB(application.dob)],
      ["Mul Jain", application.mulJain || "N/A"],
    ];
    rows.forEach(([label, value], i) => {
      const centerY = goldLineY + ROW_HEIGHT * (i + 0.5);
      ctx.fillStyle = C.label;
      pen.font(16.5);
      pen.text(label, 97, midBaseline(centerY, 16.5));

      const field = fitText(pen, String(value), "data", 445, [
        [24, 1, 0],
        [21, 1, 0],
        [18.5, 1, 0],
        [16, 2, 20],
      ]);
      ctx.fillStyle = C.data;
      const firstY =
        midBaseline(centerY, field.size) -
        ((field.lines.length - 1) * field.lineHeight) / 2;
      field.lines.forEach((line, n) =>
        pen.text(line, 245, firstY + n * field.lineHeight),
      );
      if (i < rows.length - 1) {
        drawFadeLine(
          ctx,
          97,
          690,
          goldLineY + ROW_HEIGHT * (i + 1),
          1,
          THIN_LINE,
        );
      }
    });

    // ================= BACK SIDE =================
    // Trust name, Reg. No, disclaimer aur email naye back template me pehle se printed hain
    const backTemplate = templateBack || (await loadImage(BACK_TEMPLATE_PATH));
    ctx.save();
    ctx.translate(0, height + GAP_BETWEEN_CARDS);
    ctx.drawImage(backTemplate, 0, 0, width, height);

    // ADDRESS
    const loc = application.location || {};
    const place = [loc.address, loc.city, loc.state]
      .map((part) =>
        String(part || "")
          .trim()
          .replace(/,+$/, ""),
      )
      .filter(Boolean)
      .join(", ");
    // \u00a0 = non-breaking space, taaki pincode akela next line me na jaye
    const fullAddress =
      [place, loc.pinCode].filter(Boolean).join("\u00a0-\u00a0") || "N/A";

    const address = fitText(pen, fullAddress, "data", 350, [
      [23, 4, 30],
      [20, 6, 27],
      [17, 8, 23],
    ]);
    // Template ki line y=155 par hai; har row ke upar-neeche same gap
    const ROW_GAP = 48;
    const addressY = 155 + ROW_GAP; // pehli line ka center
    ctx.fillStyle = C.label;
    pen.font(17);
    pen.text("Address", 97, midBaseline(addressY, 17));
    ctx.fillStyle = C.data;
    pen.font(address.size, "data");
    address.lines.forEach((line, i) =>
      pen.text(
        line,
        209,
        midBaseline(addressY + i * address.lineHeight, address.size),
      ),
    );

    // ISSUE DATE (address ki length ke hisab se neeche shift hota hai)
    const dividerY =
      addressY + (address.lines.length - 1) * address.lineHeight + ROW_GAP;
    drawFadeLine(ctx, 97, 607, dividerY, 1, THIN_LINE);
    const issueY = dividerY + ROW_GAP;
    ctx.fillStyle = C.label;
    pen.font(17);
    pen.text("जारी दिनांक", 97, midBaseline(issueY, 17));
    ctx.fillStyle = C.data;
    pen.font(23, "data");
    pen.text(formatDOB(application.createdAt), 209, midBaseline(issueY, 23));

    // QR PANEL (right)
    drawBox(ctx, 668, 40, 296, 470, 18, "#faf7f1", SCALE, {
      color: "rgba(90,60,20,0.22)",
      blur: 18,
      y: 8,
    });
    ctx.save();
    roundRectPath(ctx, 668, 40, 296, 470, 18);
    ctx.clip();
    ["#dc352b", "#eebf30", "#ffffff", "#2f8f3f", "#1c2452"].forEach(
      (color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(668 + i * 59.2, 40, 59.2, 10);
      },
    );
    ctx.restore();

    drawBox(ctx, 718, 142, 196, 196, 16, "#ffffff", SCALE, {
      color: "rgba(60,50,40,0.20)",
      blur: 12,
      y: 5,
    });

    // === QR Code ===
    const qrUrl = `https://jainprabhudh-manch-backend.onrender.com/api/generate-card/verify/jain-shravak/${application.jainAadharNumber}`;
    const qrBuffer = await QRCode.toBuffer(qrUrl, {
      width: 160 * SCALE,
      margin: 0,
    });
    const qrImage = await loadImage(qrBuffer);
    ctx.drawImage(qrImage, 736, 160, 160, 160);

    // Divider + red diamond
    drawFadeLine(ctx, 756, 876, 359, 1, [
      [0, "rgba(168,127,53,0)"],
      [0.5, "rgba(168,127,53,0.7)"],
      [1, "rgba(168,127,53,0)"],
    ]);
    ctx.fillStyle = "#e2504a";
    ctx.beginPath();
    ctx.moveTo(816, 353);
    ctx.lineTo(822, 359);
    ctx.lineTo(816, 365);
    ctx.lineTo(810, 359);
    ctx.closePath();
    ctx.fill();

    // Card number (QR ke neeche)
    ctx.fillStyle = C.label;
    pen.font(14.5);
    pen.text("Card number", 816 - pen.width("Card number") / 2, 393);
    ctx.fillStyle = C.red;
    pen.font(19.5, "title");
    drawTracked(
      pen,
      cardNumber,
      816 - trackedWidth(pen, cardNumber, 0.8) / 2,
      419,
      0.8,
    );
    ctx.restore();

    res.setHeader("Content-Type", "image/jpeg");
    combinedCanvas.createJPEGStream({ quality: 0.92 }).pipe(res);
  } catch (error) {
    console.error("❌ Error generating card:", error);
    res
      .status(500)
      .json({ message: "Failed to generate card", error: error.message });
  }
};

// ================= VERIFY PAGE (QR SCAN) =================
// QR scan karne par mobile browser me ye page khulta hai.
// Sirf naam, card number aur issue date dikhate hain (DOB, address, father name nahi).
function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}

function verifyPageHtml({ color, icon, title, hindi, message, rows = [] }) {
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<div class="row"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} | Jain Shravak Card</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f5ecd9;color:#1b2133;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Devanagari",sans-serif}
.card{width:100%;max-width:400px;background:#fff;border:1px solid #e3cd98;border-radius:18px;overflow:hidden;text-align:center;box-shadow:0 8px 24px rgba(90,60,20,.14)}
.flag{display:flex;height:8px}.flag i{flex:1}
.body{padding:28px 22px 22px}
.brand{font-size:15px;color:#6f6a62;margin:0 0 20px}
.icon{width:76px;height:76px;margin:0 auto 16px;border-radius:50%;background:${color};display:flex;align-items:center;justify-content:center}
.icon svg{width:40px;height:40px;fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
h1{font-size:23px;line-height:1.3;margin:0 0 4px;color:${color}}
.hindi{font-size:17px;margin:0 0 12px}
.msg{font-size:15px;line-height:1.5;color:#55514a;margin:0}
.rows{margin-top:20px;border-top:1px solid #eee0c0;text-align:left}
.row{display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid #eee0c0;font-size:15px}
.row span{color:#6f6a62;white-space:nowrap}.row b{font-weight:600;text-align:right;overflow-wrap:anywhere}
.foot{font-size:13px;line-height:1.5;color:#6f6a62;margin:20px 0 0}
</style>
</head>
<body>
<main class="card">
<div class="flag"><i style="background:#dc352b"></i><i style="background:#eebf30"></i><i style="background:#fff"></i><i style="background:#2f8f3f"></i><i style="background:#1c2452"></i></div>
<div class="body">
<p class="brand">Jain Shravak Card</p>
<div class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg></div>
<h1>${escapeHtml(title)}</h1>
<p class="hindi">${escapeHtml(hindi)}</p>
<p class="msg">${escapeHtml(message)}</p>
${rowsHtml ? `<div class="rows">${rowsHtml}</div>` : ""}
<p class="foot">Issued by Jain Prabuddh Manch Trust (Reg. No: DL/2025/0487190).<br>Community card, not a government ID.</p>
</div>
</main>
</body>
</html>`;
}

const ICON_CHECK = "M5 12.5l4.5 4.5L19 7.5";
const ICON_CROSS = "M6.5 6.5l11 11M17.5 6.5l-11 11";
const ICON_ALERT = "M12 6v7M12 17.5v.01";
// DB me approve hone par jo status save hota hai wo yahan hona chahiye
const VERIFIED_STATUSES = ["approved", "verified"];

const verifyJainShravak = async (req, res) => {
  const send = (code, page) =>
    res
      .status(code)
      .set("Cache-Control", "no-store")
      .type("html")
      .send(verifyPageHtml(page));

  try {
    // Route param ka naam kuch bhi ho (:id, :jainAadharNumber ...) chalega
    const cardNumber = String(Object.values(req.params)[0] || "").trim();
    const application =
      cardNumber && !["undefined", "null"].includes(cardNumber)
        ? await JainAadhar.findOne({ jainAadharNumber: cardNumber })
        : null;

    if (!application) {
      return send(404, {
        color: "#c0211f",
        icon: ICON_CROSS,
        title: "Card not verified",
        hindi: "यह कार्ड सत्यापित नहीं है",
        message: "No Shravak card was found with this card number.",
      });
    }

    const status = application.applicationStatus || application.status;
    if (
      status &&
      !VERIFIED_STATUSES.includes(String(status).trim().toLowerCase())
    ) {
      return send(200, {
        color: "#a86a00",
        icon: ICON_ALERT,
        title: "Card not verified yet",
        hindi: "यह कार्ड अभी सत्यापित नहीं है",
        message: "This Shravak card has not been approved.",
        rows: [["Card number", application.jainAadharNumber]],
      });
    }

    return send(200, {
      color: "#24803a",
      icon: ICON_CHECK,
      title: "Shravak Card Verified",
      hindi: "यह श्रावक कार्ड सत्यापित है",
      message: "This card belongs to a verified user.",
      rows: [
        ["Name", application.name || "N/A"],
        ["Card number", application.jainAadharNumber],
        ["Issue date", formatDOB(application.createdAt)],
      ],
    });
  } catch (error) {
    console.error("❌ Error verifying card:", error);
    return send(500, {
      color: "#a86a00",
      icon: ICON_ALERT,
      title: "Could not check the card",
      hindi: "अभी जांच नहीं हो सकी",
      message: "Please scan the QR code again after some time.",
    });
  }
};

// ================= MINORITY CARD TEMPLATE PRELOAD =================
let templateMinority;

async function loadMinorityTemplate() {
  try {
    templateMinority = await loadImage(
      path.join(__dirname, "../../Public/minoritycard.png"),
    );
    // console.log("Minority Card Template Loaded");
  } catch (err) {
    console.error("❌ Minority Template Load Error:", err);
  }
}
loadMinorityTemplate();

// Helper: truncate text if exceeds maxWidth
function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let truncated = text;
  while (
    ctx.measureText(truncated + "...").width > maxWidth &&
    truncated.length > 0
  ) {
    truncated = truncated.slice(0, -1);
  }
  return truncated + "...";
}

// Helper: wrap text into max 2 lines (with ellipsis if even 2 lines overflow)
function wrapTextTwoLines(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) {
    return [text]; // fits in single line
  }

  const words = text.split(" ");
  let line1 = "";
  let i = 0;

  // Build line 1 — add words until next word would overflow
  for (; i < words.length; i++) {
    const test = line1 ? line1 + " " + words[i] : words[i];
    if (ctx.measureText(test).width > maxWidth) break;
    line1 = test;
  }

  // Edge case: even first word too long → hard truncate
  if (!line1) {
    line1 = truncateText(ctx, words[0], maxWidth);
    i = 1;
  }

  // Build line 2 from remaining words
  let line2 = words.slice(i).join(" ");
  if (ctx.measureText(line2).width > maxWidth) {
    line2 = truncateText(ctx, line2, maxWidth);
  }

  return [line1, line2];
}

// ================= GENERATE MINORITY CARD =================
const generateMinorityCard = async (req, res) => {
  try {
    const { id } = req.params;
    const application = await JainAadhar.findById(id);
    if (!application) {
      return res.status(404).json({ message: "Application not found" });
    }

    // === Canvas size match karo template se (portrait) ===
    const width = 800;
    const height = 1300;

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");

    // === Background: minority_card.png ===
    const template =
      templateMinority ||
      (await loadImage(path.join(__dirname, "../../Public/minoritycard.png")));
    ctx.drawImage(template, 0, 0, width, height);

    // === PROFILE IMAGE (left box) ===
    if (application.userProfile) {
      try {
        const profileRes = await axios.get(application.userProfile, {
          responseType: "arraybuffer",
        });
        const resizedBuffer = await sharp(profileRes.data)
          .resize(210, 270)
          .jpeg({ quality: 80 })
          .toBuffer();
        const profileImg = await loadImage(resizedBuffer);

        const imgX = 85;
        const imgY = 465;
        const imgWidth = 223;
        const imgHeight = 268;
        const radius = 15;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(imgX + radius, imgY);
        ctx.lineTo(imgX + imgWidth - radius, imgY);
        ctx.quadraticCurveTo(
          imgX + imgWidth,
          imgY,
          imgX + imgWidth,
          imgY + radius,
        );
        ctx.lineTo(imgX + imgWidth, imgY + imgHeight - radius);
        ctx.quadraticCurveTo(
          imgX + imgWidth,
          imgY + imgHeight,
          imgX + imgWidth - radius,
          imgY + imgHeight,
        );
        ctx.lineTo(imgX + radius, imgY + imgHeight);
        ctx.quadraticCurveTo(
          imgX,
          imgY + imgHeight,
          imgX,
          imgY + imgHeight - radius,
        );
        ctx.lineTo(imgX, imgY + radius);
        ctx.quadraticCurveTo(imgX, imgY, imgX + radius, imgY);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(profileImg, imgX, imgY, imgWidth, imgHeight);
        ctx.restore();
      } catch (imgErr) {
        console.warn("⚠️ Profile image load failed:", imgErr.message);
      }
    }

    // === Name (top) - ADDITIVE: Auto-detect regional languages ===
    ctx.fillStyle = "#333333";
    ctx.font = getCorrectFont(application.name, 24, true); // true = bold
    ctx.fillText(application.name || "N/A", 350, 500); // adjust y as needed

    // === Father/Husband Name logic ===
    let fatherOrHusband = "N/A";

    if (application.gender === "Female") {
      // Female (married ya unmarried) → pitaOrpatiName → pitaKaNaam → fatherName
      fatherOrHusband =
        application.pitaOrpatiName ||
        application.pitaKaNaam ||
        application.fatherName ||
        "N/A";
    } else {
      // Male → fatherName → pitaOrpatiName → pitaKaNaam
      fatherOrHusband =
        application.fatherName ||
        application.pitaOrpatiName ||
        application.pitaKaNaam ||
        "N/A";
    }

    ctx.fillStyle = "#333333";

    const maxFieldWidth = 220; // colon ke baad available space

    // === Father's Name → 2-line wrap if needed - ADDITIVE: Auto-detect regional languages ===
    ctx.font = getCorrectFont(fatherOrHusband, 18); // Auto-detect for father/husband name

    const fatherLines = wrapTextTwoLines(ctx, fatherOrHusband, maxFieldWidth);
    if (fatherLines.length === 1) {
      // Single line → original position (no visual change for short names)
      ctx.fillText(fatherLines[0], 535, 545);
    } else {
      // 2 lines → shift slightly so both lines stay around field centre
      ctx.fillText(fatherLines[0], 535, 535);
      ctx.fillText(fatherLines[1], 535, 560);
    }

    // Gender field (English)
    ctx.font = getCorrectFont(application.gender || "N/A", 18);
    ctx.fillText(
      truncateText(ctx, application.gender || "N/A", maxFieldWidth),
      535,
      598,
    );

    // DOB field (English format)
    ctx.font = getCorrectFont(formatDOB(application.dob), 18);
    ctx.fillText(
      truncateText(ctx, formatDOB(application.dob), maxFieldWidth),
      535,
      650,
    );

    // Aadhar Number (English/Numbers)
    ctx.font = getCorrectFont(application.jainAadharNumber || "N/A", 18);
    ctx.fillText(
      truncateText(ctx, application.jainAadharNumber || "N/A", maxFieldWidth),
      535,
      703,
    );

    // === Permanent Address - ADDITIVE: Auto-detect regional languages ===
    const fullAddress =
      [
        application.location?.address,
        application.location?.city,
        application.location?.state,
        application.location?.pinCode
          ? `- ${application.location.pinCode}`
          : "",
      ]
        .filter(Boolean)
        .join(" ")
        .trim() || "N/A";

    ctx.font = getCorrectFont(fullAddress, 23); // Auto-detect for address
    wrapTextMinority(ctx, fullAddress, 100, 830, 600, 36);

    // === Certify Name (between "certify that" and "belongs") - ADDITIVE: Auto-detect regional languages ===
    ctx.font = getCorrectFont(application.name, 25, true); // true = bold
    ctx.fillStyle = "#8B0000"; // dark red to match card style
    ctx.fillText(application.name || "N/A", 320, 959);

    // === Issue Date ===
    const issueDate = application.createdAt
      ? new Date(application.createdAt).toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        })
      : new Date().toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        });

    ctx.fillStyle = "#333333";
    ctx.font = getCorrectFont(issueDate, 20); // Auto-detect (usually English, but safe)
    ctx.fillText(issueDate, 100, 1080);

    // === Send Response ===
    res.setHeader("Content-Type", "image/jpeg");
    canvas.createJPEGStream({ quality: 0.95 }).pipe(res);
  } catch (error) {
    console.error("❌ Error generating minority card:", error);
    res.status(500).json({
      message: "Failed to generate minority card",
      error: error.message,
    });
  }
};

// Helper: wrap text for address
function wrapTextMinority(ctx, text, x, y, maxWidth, lineHeight) {
  const words = text.split(" ");
  let line = "";
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + " ";
    const testWidth = ctx.measureText(testLine).width;
    if (testWidth > maxWidth && n > 0) {
      ctx.fillText(line.trim(), x, y);
      line = words[n] + " ";
      y += lineHeight;
    } else {
      line = testLine;
    }
  }
  ctx.fillText(line.trim(), x, y);
}

module.exports = {
  generateJainAadharCard,
  generateMinorityCard,
  verifyJainShravak,
};
