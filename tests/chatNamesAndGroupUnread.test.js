// 2.2.8 items 9 + 10.
//  9: a business (sadhu, tirth) account is named by its own name in chat
//     messages, their pushes and group messages; an empty one falls back to
//     the person's name (one helper: utils/displayName.js).
// 10: the groups list sends each group's unread count as unreadCount too
//     (the app read that name first and got 0); my own messages never count.
// The database part runs against a throw-away database on the local MongoDB
// (skipped when none is running; the database is dropped at the end).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const { displayNameOf, personNameOf, DISPLAY_NAME_FIELDS } = require("../utils/displayName");

test("displayNameOf: own name for business / sadhu / tirth, else the person", () => {
  assert.equal(displayNameOf({ accountType: "business", businessName: "Shah Sweets", firstName: "Amit", lastName: "Shah" }), "Shah Sweets");
  assert.equal(displayNameOf({ accountType: "sadhu", sadhuName: "Muni Shri", fullName: "X" }), "Muni Shri");
  assert.equal(displayNameOf({ accountType: "tirth", tirthName: "Palitana", fullName: "X" }), "Palitana");
  assert.equal(displayNameOf({ accountType: "business", businessName: " ", firstName: "Amit", lastName: "Shah" }), "Amit Shah");
  assert.equal(displayNameOf({ accountType: "user", fullName: "Diya  Jain" }), "Diya Jain");
  assert.equal(displayNameOf({ firstName: "Diya" }), "Diya");
  assert.equal(displayNameOf(null), "");
  assert.equal(personNameOf({ accountType: "business", businessName: "B", fullName: "P" }), "P");
  for (const f of ["accountType", "businessName", "sadhuName", "tirthName", "firstName", "lastName", "fullName"]) {
    assert.ok(DISPLAY_NAME_FIELDS.split(" ").includes(f), f);
  }
});

// Replace modules that need the network, cloud keys or the login library.
const emitted = [];
const pushes = [];
const stub = (rel, exports) => {
  const p = require.resolve(path.join(__dirname, rel));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub("../websocket/socket", {
  getIo: () => ({ to: (room) => ({ emit: (ev, data) => emitted.push({ room, ev, data }) }) }),
  getUserStatus: () => null,
  markEmitted: () => {},
});
stub("../config/firebaseAdmin", { sendPushToUsers: async (ids, payload) => pushes.push({ ids, payload }) });
stub("../config/s3Config", { s3Client: {}, DeleteObjectCommand: function () {} });
stub("../utils/cache", { getOrSetCache: (k, fn) => fn(), invalidateCache: async () => {} });

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_chat228_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); return this; },
    };
    Promise.resolve(fn(req, res, (e) => (e ? reject(e) : resolve({ code: 0 })))).catch(reject);
  });

test("chat names and group unread count", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const User = require("../model/UserRegistrationModels/userModel");
    const { GroupChat } = require("../model/SocialMediaModels/groupChatModel");
    const msg = require("../controller/SocialMediaControllers/messageController");
    const group = require("../controller/SocialMediaControllers/groupChatController");

    const id = () => new mongoose.Types.ObjectId();
    const biz = id();
    const bizNoName = id();
    const person = id();
    await User.collection.insertMany([
      { _id: biz, firstName: "Amit", lastName: "Shah", fullName: "Amit Shah", accountType: "business", businessName: "Shah Sweets" },
      { _id: bizNoName, firstName: "Kiran", lastName: "Mehta", accountType: "business", businessName: "" },
      { _id: person, firstName: "Diya", lastName: "Jain", fullName: "Diya Jain", accountType: "user" },
    ]);

    // --- item 9: a business sends a chat message
    emitted.length = 0;
    pushes.length = 0;
    const sent = await call(msg.createMessage, {
      body: { sender: String(biz), receiver: String(person), message: "hello" },
      user: { _id: biz, type: "user" },
    });
    assert.ok(sent.code < 300, JSON.stringify(sent.body));
    const live = emitted.find((e) => e.ev === "newMessage");
    assert.equal(live.data.sender.fullName, "Shah Sweets"); // was "Amit Shah"
    assert.equal(live.data.sender.accountType, "business");
    assert.equal(pushes[0].payload.title, "Shah Sweets");
    assert.equal(pushes[0].payload.data.senderName, "Shah Sweets");

    // an empty business name falls back to the person's name
    emitted.length = 0;
    pushes.length = 0;
    await call(msg.createMessage, {
      body: { sender: String(bizNoName), receiver: String(person), message: "hi" },
      user: { _id: bizNoName, type: "user" },
    });
    assert.equal(emitted.find((e) => e.ev === "newMessage").data.sender.fullName, "Kiran Mehta");
    assert.equal(pushes[0].payload.title, "Kiran Mehta");

    // the chat screen gets the account type with the messages
    const list = await call(msg.getMessages, {
      params: {},
      query: { sender: String(person), receiver: String(biz) },
      user: { _id: person },
    });
    const rows = (list.body && (list.body.data || list.body.messages)) || [];
    const arr = Array.isArray(rows) ? rows : rows.messages || [];
    assert.ok(arr.length > 0, JSON.stringify(list.body).slice(0, 300));
    const s = arr[0].sender;
    assert.equal(s.accountType, "business");
    assert.equal(s.businessName, "Shah Sweets");

    // --- item 10: group unread count under the name the app reads
    const gid = id();
    await GroupChat.collection.insertOne({
      _id: gid,
      groupName: "Test group",
      creator: person,
      admins: [person],
      isGotraGroup: false,
      groupMembers: [{ user: person }, { user: biz }],
      groupMessages: [
        { _id: id(), sender: biz, message: "a", readBy: [], deletedFor: [], createdAt: new Date() },
        { _id: id(), sender: biz, message: "b", readBy: [{ user: person }], deletedFor: [], createdAt: new Date() },
        { _id: id(), sender: person, message: "mine", readBy: [], deletedFor: [], createdAt: new Date() },
        { _id: id(), sender: biz, message: "c", readBy: [], deletedFor: [], createdAt: new Date() },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const groups = await call(group.getAllGroups, { user: { _id: person } });
    assert.equal(groups.code, 200, JSON.stringify(groups.body));
    const g = (groups.body.groups || []).find((x) => String(x._id) === String(gid));
    assert.equal(g.unreadCount, 2); // new field (the app read this first; it was missing)
    assert.equal(g.messageCount, 2); // unchanged field
    assert.deepEqual(g.groupMessages, []);
  } finally {
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
