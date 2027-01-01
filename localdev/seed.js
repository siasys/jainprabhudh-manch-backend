// Fills the LOCAL database with test data. Run again any time to reset it.
//   node seed.js
// Safety: only runs against a database on this PC (see loadLocalEnv.js).
const path = require("path");
const fs = require("fs");
const { loadLocalEnv } = require("./loadLocalEnv");
loadLocalEnv();

const backend = (p) => path.join(__dirname, "..", p);
const mongoose = require(backend("node_modules/mongoose"));
const sharp = require(backend("node_modules/sharp"));
const User = require(backend("model/UserRegistrationModels/userModel"));
const Post = require(backend("model/SocialMediaModels/postModel"));
const Story = require(backend("model/SocialMediaModels/storyModel"));
const Friendship = require(backend("model/SocialMediaModels/friendshipModel"));
const Notification = require(backend("model/SocialMediaModels/notificationModel"));
const Conversation = require(backend("model/SocialMediaModels/conversationModel"));
const { Message } = require(backend("model/SocialMediaModels/messageModel"));

const MEDIA_BASE = (process.env.LOCAL_MEDIA_BASE || "http://10.0.2.2:4001").replace(/\/+$/, "");
const mediaUrl = (f) => `${MEDIA_BASE}/media/${f}`;
const TEST_PASSWORD = process.env.SEED_TEST_PASSWORD || "change-me";

const HOURS = 3600 * 1000;
const ago = (h) => new Date(Date.now() - h * HOURS);

async function makeImages() {
  const dir = path.join(__dirname, "media");
  fs.mkdirSync(dir, { recursive: true });
  const colors = [
    ["#ff9a3c", "#ff6f3c"], ["#3ca0ff", "#3c5bff"], ["#2ecc71", "#16a085"],
    ["#9b59b6", "#e84393"], ["#f1c40f", "#e67e22"], ["#34495e", "#2c3e50"],
    ["#e74c3c", "#c0392b"], ["#1abc9c", "#2980b9"],
  ];
  const files = [];
  for (let i = 0; i < colors.length; i++) {
    const [a, b] = colors[i];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
      <rect width="1080" height="1080" fill="url(#g)"/>
      <text x="540" y="560" font-size="120" font-family="Arial" fill="#fff" text-anchor="middle">Test ${i + 1}</text>
    </svg>`;
    const name = `seed-${i + 1}.jpg`;
    await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toFile(path.join(dir, name));
    const small = `seed-${i + 1}-small.jpg`;
    await sharp(Buffer.from(svg)).resize(320).jpeg({ quality: 70 }).toFile(path.join(dir, small));
    files.push({ name, small });
  }
  // tall image for stories
  const storySvg = (t, a, b) => `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
    <rect width="1080" height="1920" fill="url(#g)"/>
    <text x="540" y="960" font-size="110" font-family="Arial" fill="#fff" text-anchor="middle">${t}</text></svg>`;
  await sharp(Buffer.from(storySvg("Story", "#ff6f3c", "#9b59b6"))).jpeg().toFile(path.join(dir, "story-1.jpg"));
  await sharp(Buffer.from(storySvg("Old story", "#34495e", "#16a085"))).jpeg().toFile(path.join(dir, "story-old.jpg"));
  return files;
}

const img = (f) => ({
  url: mediaUrl(f.name),
  type: "image",
  small: mediaUrl(f.small),
  medium: mediaUrl(f.name),
  large: mediaUrl(f.name),
});

(async () => {
  await mongoose.connect(process.env.MONGODB_URL, { serverSelectionTimeoutMS: 5000 });
  const dbName = mongoose.connection.db.databaseName;
  console.log(`Seeding local database "${dbName}" ...`);
  await mongoose.connection.db.dropDatabase();

  const pics = await makeImages();

  // ---- Users ----
  const people = [
    { firstName: "Aarav", lastName: "Jain", username: "aarav_test", phoneNumber: "9000000001", gender: "Male", city: "Indore" },
    { firstName: "Diya", lastName: "Shah", username: "diya_test", phoneNumber: "9000000002", gender: "Female", city: "Mumbai" },
    { firstName: "Kabir", lastName: "Mehta", username: "kabir_test", phoneNumber: "9000000003", gender: "Male", city: "Jaipur" },
    { firstName: "Anaya", lastName: "Doshi", username: "anaya_private", phoneNumber: "9000000004", gender: "Female", city: "Pune", privacy: "private" },
    { firstName: "Rohan", lastName: "Kothari", username: "rohan_empty", phoneNumber: "9000000005", gender: "Male", city: "Delhi" },
  ];
  const users = [];
  for (const [i, p] of people.entries()) {
    const u = new User({
      firstName: p.firstName,
      lastName: p.lastName,
      fullName: `${p.firstName} ${p.lastName}`,
      username: p.username,
      phoneNumber: p.phoneNumber,
      email: `${p.username}@example.com`,
      password: TEST_PASSWORD,
      gender: p.gender,
      birthDate: new Date(1995, i, 10),
      isPhoneVerified: true,
      isEmailVerified: true,
      privacy: p.privacy || "public",
      bio: i === 4 ? "" : `Local test account ${i + 1}`,
      profilePicture: i === 4 ? null : mediaUrl(pics[i].small),
      location: { country: "India", state: "", district: "", city: p.city },
    });
    await u.save();
    users.push(u);
  }
  const [aarav, diya, kabir, anaya, rohan] = users;

  // ---- Follows ----
  const follows = [
    [aarav, diya, "following"], [diya, aarav, "following"],
    [aarav, kabir, "following"], [kabir, aarav, "following"],
    [diya, kabir, "following"], [aarav, anaya, "following"],
    [kabir, anaya, "pending"], // private account request waiting
  ];
  for (const [from, to, status] of follows) {
    await Friendship.create({ follower: from._id, following: to._id, followStatus: status });
    await User.updateOne({ _id: from._id }, { $addToSet: { friends: to._id } });
    await User.updateOne({ _id: to._id }, { $addToSet: { friends: from._id } });
  }
  await User.updateOne({ _id: aarav._id }, { $set: { closeFriends: [diya._id] } });

  // ---- Posts ----
  const longText =
    "This is a very long caption to test text wrapping and the 'more' button. ".repeat(12).trim();
  const postDefs = [
    { user: aarav, postType: "media", caption: "Morning darshan #jain #indore", hashtags: ["jain", "indore"], media: [img(pics[0])], h: 1 },
    { user: diya, postType: "media", caption: "Two photos in one post", hashtags: ["family"], media: [img(pics[1]), img(pics[2])], h: 3 },
    { user: kabir, postType: "text", caption: "Plain text post for testing.", h: 5 },
    { user: aarav, postType: "text", caption: longText, h: 8 },
    { user: diya, postType: "poll", caption: "Quick poll", pollQuestion: "Which day suits the next Sangh meeting?", pollOptions: ["Saturday", "Sunday", "Monday"], pollDuration: "1 Week", h: 10 },
    { user: kabir, postType: "media", caption: "Pune trip", postLocation: { name: "Pune", city: "Pune", state: "Maharashtra" }, media: [img(pics[3])], h: 20 },
    { user: anaya, postType: "media", caption: "Private account post (followers only)", media: [img(pics[4])], h: 26 },
    { user: aarav, postType: "media", caption: "Close friends only", visibility: "close_friends", media: [img(pics[5])], h: 30 },
    { user: diya, postType: "text", caption: "Hindi text: जय जिनेन्द्र 🙏 सभी को", hashtags: ["जय_जिनेन्द्र"], h: 48 },
    { user: kabir, postType: "media", caption: "Older post for scrolling", media: [img(pics[6])], h: 72 },
    { user: aarav, postType: "media", caption: "Scheduled post (should not show yet)", media: [img(pics[7])], status: "scheduled", scheduledAt: new Date(Date.now() + 48 * HOURS), h: 0 },
  ];
  const posts = [];
  for (const d of postDefs) {
    const post = await Post.create({
      user: d.user._id,
      postType: d.postType,
      caption: d.caption,
      text: d.postType === "text" ? d.caption : undefined,
      hashtags: d.hashtags || [],
      media: d.media || [],
      pollQuestion: d.pollQuestion,
      pollOptions: d.pollOptions,
      pollDuration: d.pollDuration,
      postLocation: d.postLocation,
      visibility: d.visibility || "public",
      status: d.status || "published",
      scheduledAt: d.scheduledAt || null,
      createdAt: ago(d.h),
      updatedAt: ago(d.h),
    });
    await User.updateOne({ _id: d.user._id }, { $push: { posts: post._id }, $inc: { postCount: 1 } });
    posts.push(post);
  }

  // likes + comments on the first post
  const p0 = posts[0];
  p0.likes = [diya._id, kabir._id];
  p0.comments = [
    { user: diya._id, text: "Beautiful! 🙏", createdAt: ago(0.5) },
    { user: kabir._id, text: "Jai Jinendra", createdAt: ago(0.3) },
  ];
  await p0.save();
  await User.updateOne({ _id: diya._id }, { $push: { likedPosts: p0._id } });
  await User.updateOne({ _id: kabir._id }, { $push: { likedPosts: p0._id } });

  // ---- Stories: fresh ones (under 24 h) and one older than 24 h ----
  const s1 = await Story.create({
    userId: diya._id,
    media: [{ url: mediaUrl("story-1.jpg"), type: "image", caption: "Fresh story", createdAt: ago(2) }],
    createdAt: ago(2),
  });
  const s2 = await Story.create({
    userId: kabir._id,
    media: [{ type: "text", text: "Text story test", textStyle: { gradientColors: ["#ff6f3c", "#9b59b6"] }, createdAt: ago(5) }],
    createdAt: ago(5),
  });
  const sOld = await Story.create({
    userId: aarav._id,
    media: [{ url: mediaUrl("story-old.jpg"), type: "image", caption: "30 hours old: should NOT show in the story row", createdAt: ago(30) }],
    createdAt: ago(30),
  });
  await User.updateOne({ _id: diya._id }, { $set: { story: [s1._id] } });
  await User.updateOne({ _id: kabir._id }, { $set: { story: [s2._id] } });
  await User.updateOne({ _id: aarav._id }, { $set: { story: [sOld._id] } });

  // ---- Notifications for Aarav ----
  await Notification.create([
    { senderId: diya._id, receiverId: aarav._id, type: "like", postId: p0._id, message: "Diya Shah liked your post" },
    { senderId: kabir._id, receiverId: aarav._id, type: "comment", postId: p0._id, message: "Kabir Mehta commented: Jai Jinendra" },
    { senderId: kabir._id, receiverId: aarav._id, type: "follow", message: "Kabir Mehta started following you", isRead: true },
  ]);

  // ---- Chat between Aarav and Diya ----
  const convo = await Conversation.create({ participants: [aarav._id, diya._id] });
  const lines = [
    [diya, aarav, "Hi Aarav, are you coming on Sunday?"],
    [aarav, diya, "Yes, I will be there 🙏"],
    [diya, aarav, "Great, see you!"],
  ];
  let last;
  for (const [i, [from, to, text]] of lines.entries()) {
    const m = new Message({
      sender: from._id,
      receiver: to._id,
      conversation: convo._id,
      message: text,
      messageType: "text",
      timestamp: ago(1 - i * 0.1),
      isRead: i < 2,
      status: i < 2 ? "read" : "delivered",
    });
    await m.save();
    convo.messages.push(m._id);
    last = m;
  }
  convo.lastMessage = last._id;
  await convo.save();

  // ---- Quick self check ----
  const check = await User.findOne({ phoneNumber: "9000000001" });
  const ok = await check.isPasswordMatched(TEST_PASSWORD);
  console.log(`Users: ${await User.countDocuments()} | Posts: ${await Post.countDocuments()} | Stories: ${await Story.countDocuments()} | Follows: ${await Friendship.countDocuments()} | Messages: ${await Message.countDocuments()}`);
  console.log(`Password check for test login: ${ok ? "OK" : "FAILED"}`);
  console.log("Test accounts are listed in localdev/TEST-ACCOUNTS.md");
  await mongoose.disconnect();
})().catch(async (e) => {
  console.error("Seed failed:", e);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
