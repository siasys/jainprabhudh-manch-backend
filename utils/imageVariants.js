// Smaller copies of uploaded photos (Jaintva 2.2.0, items 30 and 45).
//
// For every new post / story photo the upload also stores
//   small  ≈ 320 px wide  (grids, thumbnails)
//   medium ≈ 720 px wide  (feed on mobile data)
//   large  ≤ 1080 px wide (full screen)
// as JPEG quality 80. A copy is never made bigger than the original
// (no upscaling). The original file and its `url` stay exactly as before.
// Nothing here may break an upload: on any error the caller keeps only the
// original.

const path = require("path");

const VARIANT_WIDTHS = { small: 320, medium: 720, large: 1080 };
const JPEG_QUALITY = 80;

let sharpLib;
const getSharp = () => {
  if (sharpLib === undefined) {
    try {
      // eslint-disable-next-line global-require
      sharpLib = require("sharp");
    } catch (err) {
      sharpLib = null;
    }
  }
  return sharpLib;
};

/**
 * Target width of each copy for a source image `srcWidth` px wide.
 * Never wider than the source.
 */
const computeVariantWidths = (srcWidth, widths = VARIANT_WIDTHS) => {
  const out = {};
  const src = Number(srcWidth) > 0 ? Math.round(Number(srcWidth)) : 0;
  Object.entries(widths).forEach(([name, w]) => {
    out[name] = src ? Math.min(w, src) : w;
  });
  return out;
};

/** S3 key of a copy: "posts/images/123.jpg" -> "posts/images/123_small.jpg". */
const variantKey = (key, name) => {
  const ext = path.extname(key);
  const base = ext ? key.slice(0, -ext.length) : key;
  return `${base}_${name}.jpg`;
};

/**
 * Makes the copies. Returns { small: {buffer, width, height}, ... } or null
 * when sharp is missing or the image cannot be read. Never throws.
 */
const makeImageVariants = async (buffer, widths = VARIANT_WIDTHS) => {
  const sharp = getSharp();
  if (!sharp || !buffer || !buffer.length) return null;
  try {
    // .rotate() applies the EXIF orientation, so width means "as shown".
    const meta = await sharp(buffer).rotate().metadata();
    const rotated = meta.orientation && meta.orientation >= 5;
    const srcWidth = rotated ? meta.height : meta.width;
    const targets = computeVariantWidths(srcWidth, widths);
    const out = {};
    for (const [name, width] of Object.entries(targets)) {
      const { data, info } = await sharp(buffer)
        .rotate()
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize({ width, withoutEnlargement: true })
        .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      out[name] = { buffer: data, width: info.width, height: info.height };
    }
    return out;
  } catch (err) {
    console.warn("⚠️ image variants skipped:", err.message);
    return null;
  }
};

/**
 * Makes the copies and uploads them with `put(key, buffer)` (which returns
 * the public URL). Returns { small: url, medium: url, large: url } or null.
 * Never throws.
 */
const createAndUploadVariants = async (buffer, key, put) => {
  try {
    const variants = await makeImageVariants(buffer);
    if (!variants) return null;
    const entries = await Promise.all(
      Object.entries(variants).map(async ([name, v]) => [
        name,
        await put(variantKey(key, name), v.buffer),
      ]),
    );
    const urls = {};
    entries.forEach(([name, url]) => {
      if (url) urls[name] = url;
    });
    return Object.keys(urls).length ? urls : null;
  } catch (err) {
    console.warn("⚠️ image variants upload skipped:", err.message);
    return null;
  }
};

module.exports = {
  VARIANT_WIDTHS,
  computeVariantWidths,
  variantKey,
  makeImageVariants,
  createAndUploadVariants,
  hasSharp: () => Boolean(getSharp()),
};
