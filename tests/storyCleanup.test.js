const test = require("node:test");
const assert = require("node:assert/strict");
const { planStoryCleanup } = require("../jobs/storyCleanupJob");

test("highlighted stories are never planned for deletion", () => {
  const stories = [
    { _id: "a", isHighlighted: true, media: [{ url: "https://cdn.x.net/stories/a.jpg" }] },
    { _id: "b", media: [{ url: "https://cdn.x.net/stories/b.jpg", small: "https://cdn.x.net/stories/b_small.jpg" }] },
    { _id: "c", media: [{ url: "https://bucket.s3.ap-south-1.amazonaws.com/stories/c.mp4" }] },
    { _id: "d", media: [{ url: "https://cdn.x.net/stories/d.jpg" }] },
  ];
  const plan = planStoryCleanup(stories, ["d"]);
  assert.deepEqual(plan.deleteIds, ["b", "c"]);
  assert.equal(plan.kept, 2);
  assert.deepEqual(plan.s3Keys.sort(), ["stories/b.jpg", "stories/b_small.jpg", "stories/c.mp4"]);
});

test("only files under stories/ are removed from S3 (never post files)", () => {
  const plan = planStoryCleanup([
    { _id: "e", media: [{ url: "https://cdn.x.net/posts/images/p.jpg" }, { url: "" }, { type: "text" }] },
  ]);
  assert.deepEqual(plan.deleteIds, ["e"]);
  assert.deepEqual(plan.s3Keys, []);
});
