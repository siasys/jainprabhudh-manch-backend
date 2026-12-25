const test = require("node:test");
const assert = require("node:assert/strict");
const { planShrink, planMobileCopy } = require("../utils/videoShrink");

const info = (width, height, extra = {}) => ({ codec: "h264", width, height, fps: 30, kbps: 8000, hdr: false, hasAudio: true, ...extra });
const vf = (plan) => {
  const args = plan.args("in.mp4", "out.mp4");
  return args[args.indexOf("-vf") + 1];
};

test("main copy: 4K portrait goes down to 1080 wide", () => {
  assert.match(vf(planShrink(info(2160, 3840))), /^scale=1080:-2/);
});

test("main copy: 1080p is never upscaled, only re-encoded", () => {
  assert.match(vf(planShrink(info(1080, 1920))), /^scale=trunc\(iw\/2\)\*2/);
  assert.match(vf(planShrink(info(480, 854))), /^scale=trunc/);
});

test("main copy: light 1080p H.264 is left alone", () => {
  assert.equal(planShrink(info(1080, 1920, { kbps: 3000 })).skip, "already small");
});

test("720p copy only for videos bigger than 720p", () => {
  assert.match(vf(planMobileCopy(info(1080, 1920, { kbps: 3000 }))), /^scale=720:-2/);
  assert.match(vf(planMobileCopy(info(1920, 1080))), /^scale=-2:720/);
  assert.ok(planMobileCopy(info(720, 1280)).skip);
  assert.ok(planShrink(info(1080, 1920, { hdr: true })).skip);
});
