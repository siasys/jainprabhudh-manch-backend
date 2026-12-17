const test = require("node:test");
const assert = require("node:assert/strict");
const {
  computeVariantWidths,
  variantKey,
  makeImageVariants,
  createAndUploadVariants,
  hasSharp,
} = require("../utils/imageVariants");

test("widths are never bigger than the source", () => {
  assert.deepEqual(computeVariantWidths(2000), { small: 320, medium: 720, large: 1080 });
  assert.deepEqual(computeVariantWidths(500), { small: 320, medium: 500, large: 500 });
  assert.deepEqual(computeVariantWidths(200), { small: 200, medium: 200, large: 200 });
});

test("variant key sits next to the original", () => {
  assert.equal(variantKey("posts/images/1-2.jpg", "small"), "posts/images/1-2_small.jpg");
  assert.equal(variantKey("stories/abc.png", "large"), "stories/abc_large.jpg");
  assert.equal(variantKey("stories/noext", "medium"), "stories/noext_medium.jpg");
});

test("bad input gives null, never throws", async () => {
  assert.equal(await makeImageVariants(Buffer.from("not an image")), null);
  assert.equal(await makeImageVariants(null), null);
  const r = await createAndUploadVariants(Buffer.from("x"), "k.jpg", async () => "u");
  assert.equal(r, null);
});

test("real resize with sharp: right widths, no upscaling", { skip: !hasSharp() && "sharp not installed" }, async () => {
  const sharp = require("sharp");
  const big = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 200, g: 100, b: 50 } } }).jpeg().toBuffer();
  const v = await makeImageVariants(big);
  assert.equal(v.small.width, 320);
  assert.equal(v.medium.width, 720);
  assert.equal(v.large.width, 1080);
  assert.equal(v.large.height, 810);

  const small = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const v2 = await makeImageVariants(small);
  assert.equal(v2.small.width, 320);
  assert.equal(v2.medium.width, 400);
  assert.equal(v2.large.width, 400);
  const meta = await sharp(v2.large.buffer).metadata();
  assert.equal(meta.format, "jpeg");
});

test("upload helper returns urls, or null if the upload fails", { skip: !hasSharp() && "sharp not installed" }, async () => {
  const sharp = require("sharp");
  const img = await sharp({ create: { width: 900, height: 900, channels: 3, background: "#fff" } }).jpeg().toBuffer();
  const keys = [];
  const urls = await createAndUploadVariants(img, "posts/images/a.jpg", async (k) => {
    keys.push(k);
    return `https://cdn/${k}`;
  });
  assert.deepEqual(Object.keys(urls).sort(), ["large", "medium", "small"]);
  assert.equal(urls.small, "https://cdn/posts/images/a_small.jpg");
  const failed = await createAndUploadVariants(img, "posts/images/a.jpg", async () => {
    throw new Error("S3 down");
  });
  assert.equal(failed, null);
});
