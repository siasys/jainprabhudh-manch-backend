// One story ring per person (story feed, GET /stories/get).
//
// A person's stories live in "story records". createStory adds new media to
// a record only for 24 h after the record was made, and never to a record
// that is in a highlight. So one person can have two records that both still
// hold media from the last 24 h, and the feed sent one entry per record: the
// app's Home row showed the same person twice.
//
// mergeStoriesByOwner() joins a person's records into one feed entry:
// - every media item keeps its own record id in `_storyId`, so like, view,
//   comment, viewers, report and delete still reach the right record;
// - media play oldest -> newest;
// - the entry takes the newest record as its base (`_id`, `createdAt`, ...);
// - `storyIds` lists all the records in the entry;
// - a Sangh story stays its own entry (shown under the Sangh's name).
// It expects plain objects (story.toObject()) whose media are already
// filtered to what the viewer may see.

const idOf = (v) =>
  v && typeof v === "object" ? String(v._id ?? v) : v == null ? "" : String(v);

const timeOf = (value) => {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(t) ? NaN : t;
};

const storyGroupKey = (story) => {
  const uid = idOf(story && story.userId);
  return story && story.isSanghStory
    ? `${uid}|sangh|${idOf(story.sanghId)}`
    : `${uid}|user`;
};

const mergeStoriesByOwner = (stories) => {
  const groups = new Map();
  const order = [];
  (Array.isArray(stories) ? stories : []).forEach((story) => {
    if (!story || !Array.isArray(story.media) || story.media.length === 0) return;
    const recordId = idOf(story._id);
    const media = story.media.map((m) =>
      m && m._storyId ? m : { ...m, _storyId: recordId },
    );
    const key = storyGroupKey(story);
    let g = groups.get(key);
    if (!g) {
      g = { base: story, media: [], ids: [], muted: false };
      groups.set(key, g);
      order.push(key);
    } else {
      const a = timeOf(story.createdAt);
      const b = timeOf(g.base.createdAt);
      if (!Number.isNaN(a) && (Number.isNaN(b) || a > b)) g.base = story;
    }
    g.media.push(...media);
    if (!g.ids.includes(recordId)) g.ids.push(recordId);
    g.muted = g.muted || !!story.isMuted;
  });

  return order.map((key) => {
    const g = groups.get(key);
    const media = g.media
      .map((m, i) => ({ m, i, t: timeOf(m && m.createdAt) }))
      .sort((x, y) => {
        const tx = Number.isNaN(x.t) ? Infinity : x.t;
        const ty = Number.isNaN(y.t) ? Infinity : y.t;
        return tx === ty ? x.i - y.i : tx - ty;
      })
      .map((x) => x.m);
    return {
      ...g.base,
      media,
      storyIds: g.ids,
      ...(g.muted || g.base.isMuted !== undefined
        ? { isMuted: g.muted || !!g.base.isMuted }
        : {}),
    };
  });
};

module.exports = { mergeStoriesByOwner, storyGroupKey };
