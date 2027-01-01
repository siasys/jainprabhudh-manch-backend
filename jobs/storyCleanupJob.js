const Story = require('../model/SocialMediaModels/storyModel');
const User = require('../model/UserRegistrationModels/userModel');
const { DeleteObjectsCommand } = require('@aws-sdk/client-s3');
const { extractS3KeyFromUrl } = require('../utils/s3Utils');

// ✅ CHANGED (2.2.0, item 37 highlights):
// - Stories that are in a highlight are NEVER deleted (isHighlighted flag, and
//   the Highlight collection is checked too, in case a flag is missing).
// - Stories stay in the database for ARCHIVE_DAYS (30) so the owner can still
//   pick them for a highlight ("archive"). They stop showing in the story ring
//   after 24 h exactly as before (storyController filters by media time).
// - Fixed: the old job read media items as strings (`mediaUrl.split`), which
//   threw on every run, and imported the S3 config object instead of the
//   client, so nothing was ever cleaned. Only files under "stories/" are
//   removed from S3, so a story can never delete a post's file.
// 2.2.6 (owner's decision, 19 Dec 2026): past stories are KEPT FOREVER so the
// owner can see them any time in Profile > Story > Story archive. They still
// leave the story ring after 24 h (storyController filters by media time).
// STORY_KEEP_DAYS (env) can set a limit later; 0 or unset = keep forever, and
// then this job deletes nothing even if STORY_CLEANUP_DELETE is true.
const KEEP_FOREVER = 0;
const ARCHIVE_DAYS = Math.max(0, parseInt(process.env.STORY_KEEP_DAYS, 10) || KEEP_FOREVER);
const BATCH = 500;
const S3_DELETE_MAX = 1000;
const STORY_KEY_PREFIX = 'stories/';

/**
 * Pure planning step (tested in tests/storyCleanup.test.js).
 * @param stories          [{ _id, isHighlighted, media: [{ url }] }]
 * @param highlightedIds   ids that are inside some Highlight
 * @returns {{ deleteIds: any[], s3Keys: string[], kept: number }}
 */
const planStoryCleanup = (stories, highlightedIds = []) => {
  const inHighlight = new Set([...highlightedIds].map(String));
  const deleteIds = [];
  const s3Keys = [];
  let kept = 0;
  for (const story of stories || []) {
    if (story.isHighlighted || inHighlight.has(String(story._id))) {
      kept += 1;
      continue;
    }
    deleteIds.push(story._id);
    for (const item of story.media || []) {
      const urls =
        item && typeof item === 'object'
          ? [item.url, item.small, item.medium, item.large]
          : [item];
      for (const url of urls) {
        if (!url || typeof url !== 'string') continue;
        const key = extractS3KeyFromUrl(url);
        if (key && key.startsWith(STORY_KEY_PREFIX)) s3Keys.push(key);
      }
    }
  }
  return { deleteIds, s3Keys: [...new Set(s3Keys)], kept };
};

const deleteS3Keys = async (keys) => {
  if (!keys.length || !process.env.AWS_BUCKET_NAME) return 0;
  const { s3Client } = require('../config/s3Config');
  let removed = 0;
  for (let i = 0; i < keys.length; i += S3_DELETE_MAX) {
    const chunk = keys.slice(i, i + S3_DELETE_MAX);
    try {
      await s3Client.send(
        new DeleteObjectsCommand({
          Bucket: process.env.AWS_BUCKET_NAME,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      removed += chunk.length;
    } catch (err) {
      // Files left behind are harmless; the database rows still go.
      console.error('Story cleanup: S3 delete failed:', err.message);
    }
  }
  return removed;
};

// SAFETY SWITCH (2.2.0): the old job never worked, so no story was ever
// deleted. Turning a working job on would delete every old story and its
// files on the first run. Until the owner decides, the job only COUNTS what
// it would delete. Set STORY_CLEANUP_DELETE=true on the server to really
// delete (stories in a highlight are always kept).
const DELETE_ENABLED = () => String(process.env.STORY_CLEANUP_DELETE).toLowerCase() === 'true';

// Story cleanup function
const cleanupExpiredStories = async () => {
  try {
    if (ARCHIVE_DAYS === KEEP_FOREVER) {
      console.log('Story cleanup: past stories are kept forever (STORY_KEEP_DAYS not set). Nothing deleted.');
      return;
    }
    if (!DELETE_ENABLED()) {
      const cutoffDry = new Date(Date.now() - ARCHIVE_DAYS * 24 * 60 * 60 * 1000);
      const wouldDelete = await Story.countDocuments({
        createdAt: { $lt: cutoffDry },
        isHighlighted: { $ne: true },
      });
      console.log(
        `Story cleanup is OFF (STORY_CLEANUP_DELETE not true). ${wouldDelete} stories older than ${ARCHIVE_DAYS} days would be deleted.`,
      );
      return;
    }
    const Highlight = require('../model/SocialMediaModels/highlightModel');
    const cutoff = new Date(Date.now() - ARCHIVE_DAYS * 24 * 60 * 60 * 1000);
    let totalDeleted = 0;
    let totalFiles = 0;

    for (let round = 0; round < 100; round += 1) {
      const expired = await Story.find({
        createdAt: { $lt: cutoff },
        isHighlighted: { $ne: true },
      })
        .select('_id isHighlighted media.url media.small media.medium media.large')
        .limit(BATCH)
        .lean();
      if (!expired.length) break;

      const highlighted = await Highlight.distinct('stories', {
        stories: { $in: expired.map((s) => s._id) },
      });
      const { deleteIds, s3Keys } = planStoryCleanup(expired, highlighted);

      // Repair a missing flag so these are not looked at again.
      if (highlighted.length) {
        await Story.updateMany(
          { _id: { $in: highlighted } },
          { $set: { isHighlighted: true } },
        );
      }
      if (!deleteIds.length) continue;

      totalFiles += await deleteS3Keys(s3Keys);
      await User.updateMany(
        { story: { $in: deleteIds } },
        { $pull: { story: { $in: deleteIds } } },
      );
      await Story.deleteMany({ _id: { $in: deleteIds }, isHighlighted: { $ne: true } });
      totalDeleted += deleteIds.length;
      if (expired.length < BATCH) break;
    }

    if (totalDeleted) {
      console.log(`Deleted ${totalDeleted} old stories and ${totalFiles} media files`);
    }
  } catch (error) {
    console.error('Story cleanup job failed:', error);
  }
};

// Schedule the job to run every hour using setInterval
const scheduleStoryCleanup = () => {
  // Run immediately on startup
  cleanupExpiredStories();

  // Then run every hour
  setInterval(cleanupExpiredStories, 60 * 60 * 1000);

  console.log('Story cleanup job scheduled');
};

module.exports = {
  scheduleStoryCleanup,
  cleanupExpiredStories,
  planStoryCleanup,
  ARCHIVE_DAYS,
};
