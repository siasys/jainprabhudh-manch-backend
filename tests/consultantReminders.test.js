// 25 Dec 2026: booked consultant call reminders — real MongoDB (in memory), notifications recorded.
//   node --test tests/consultantReminders.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = require(path.join(__dirname, "..", "localdev", "node_modules", "mongodb-memory-server")));
} catch {
  MongoMemoryServer = null;
}
const sent = [];
const notifPath = require.resolve("../model/SocialMediaModels/notificationModel");
require.cache[notifPath] = { id: notifPath, filename: notifPath, loaded: true, exports: { create: async (d) => sent.push(d) } };

const mongoose = require("mongoose");
const { ConsultantBooking } = require("../model/Rojgar Modal/ConsultantModel");
const r = require("../utils/consultantReminders");

const skip = !MongoMemoryServer && "mongodb-memory-server not installed in localdev";
let server;
const id = () => new mongoose.Types.ObjectId();
// India time "YYYY-MM-DD", "HH:mm" for a moment
const istParts = (d) => {
  const x = new Date(+d + 330 * 60000).toISOString();
  return { dateKey: x.slice(0, 10), time: x.slice(11, 16) };
};
const START = new Date("2026-12-26T10:30:00Z"); // 4:00 PM India time, 26 Dec
const book = (over = {}) =>
  ConsultantBooking.create({
    consultant: id(),
    consultantUser: id(),
    consultantName: "Diya Coach",
    user: id(),
    userName: "Asha",
    ...istParts(START),
    packageId: "focus",
    packageLabel: "Focused call",
    minutes: 30,
    reminder: true,
    ...over,
  });
const at = (minsBefore) => new Date(+START - minsBefore * 60000);
const forBooking = (bk) => sent.filter((n) => [String(bk.user), String(bk.consultantUser)].includes(String(n.receiverId)));

test.before(async () => {
  if (skip) return;
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await ConsultantBooking.init();
});
test.after(async () => {
  if (skip) return;
  await mongoose.disconnect();
  await server.stop();
});

test("India time: 16:00 on 26 Dec = 10:30 UTC; readable day words", () => {
  assert.equal(r.startOf({ dateKey: "2026-12-26", time: "16:00" }).toISOString(), "2026-12-26T10:30:00.000Z");
  assert.equal(r.startOf({ dateKey: "bad", time: "16:00" }), null);
  assert.equal(r.whenText(START, new Date("2026-12-26T03:00:00Z")), "today at 4:00 PM");
  assert.equal(r.whenText(START, new Date("2026-12-25T10:00:00Z")), "tomorrow at 4:00 PM");
  assert.equal(r.whenText(START, new Date("2026-12-23T10:00:00Z")), "Sat 26 Dec at 4:00 PM");
  assert.match(r.bookedText({ dateKey: "2026-12-26", time: "16:00", minutes: 30, consultantName: "Diya" }, new Date("2026-12-25T10:00:00Z")), /booked for tomorrow at 4:00 PM\. We will remind you/);
  assert.doesNotMatch(r.bookedText({ dateKey: "2026-12-26", time: "16:00", minutes: 30, reminder: false }), /remind/);
});

test("1 hour and 10 minutes before: each sent once to user and consultant, even if run many times at once", { skip }, async () => {
  const bk = await book({ createdAt: new Date(+START - 2 * 86400000) });
  // too early: nothing
  await r.sendDueReminders(at(90));
  assert.equal(forBooking(bk).length, 0);
  // 1 hour before, 5 servers at the same moment
  await Promise.all([1, 2, 3, 4, 5].map(() => r.sendDueReminders(at(59))));
  let got = forBooking(bk);
  assert.equal(got.length, 2);
  const toUser = got.find((n) => String(n.receiverId) === String(bk.user));
  const toCons = got.find((n) => String(n.receiverId) === String(bk.consultantUser));
  assert.match(toUser.message, /your 30 min call with Diya Coach starts in 1 hour \(today at 4:00 PM\)/);
  assert.equal(String(toUser.senderId), String(bk.consultantUser)); // not self-sent: push goes out
  assert.equal(toUser.type, "consultant_booking");
  assert.match(toCons.message, /Asha has a 30 min call with you in 1 hour/);
  // between: nothing new
  await r.sendDueReminders(at(30));
  assert.equal(forBooking(bk).length, 2);
  // 10 minutes before
  await Promise.all([1, 2, 3].map(() => r.sendDueReminders(at(9))));
  got = forBooking(bk);
  assert.equal(got.length, 4);
  assert.ok(got.some((n) => /starts in 10 minutes \(4:00 PM\)/.test(n.message) && String(n.receiverId) === String(bk.user)));
  // after: never again
  await r.sendDueReminders(at(-2));
  await r.sendDueReminders(at(-30));
  assert.equal(forBooking(bk).length, 4);
});

test("user turned Remind me off: only the consultant is reminded", { skip }, async () => {
  const bk = await book({ reminder: false, createdAt: new Date(+START - 86400000), dateKey: istParts(START).dateKey, time: "18:00" });
  const start = r.startOf(bk);
  await r.sendDueReminders(new Date(+start - 50 * 60000));
  await r.sendDueReminders(new Date(+start - 5 * 60000));
  const got = forBooking(bk);
  assert.equal(got.length, 2);
  assert.ok(got.every((n) => String(n.receiverId) === String(bk.consultantUser)));
});

test("cancelled booking gets no reminder; cancelled between reminders stops the second", { skip }, async () => {
  const gone = await book({ status: "cancelled", time: "12:00", createdAt: new Date(+START - 86400000) });
  const s1 = r.startOf(gone);
  await r.sendDueReminders(new Date(+s1 - 50 * 60000));
  assert.equal(forBooking(gone).length, 0);
  const bk = await book({ time: "14:00", createdAt: new Date(+START - 86400000) });
  const s2 = r.startOf(bk);
  await r.sendDueReminders(new Date(+s2 - 50 * 60000));
  assert.equal(forBooking(bk).length, 2);
  await ConsultantBooking.updateOne({ _id: bk._id }, { $set: { status: "cancelled" } });
  await r.sendDueReminders(new Date(+s2 - 5 * 60000));
  assert.equal(forBooking(bk).length, 2);
});

test("booked 20 minutes ahead: no '1 hour' reminder; server down until after the call: nothing late", { skip }, async () => {
  const s = r.startOf({ dateKey: "2026-12-27", time: "09:00" });
  const late = await book({ time: "09:00", dateKey: "2026-12-27", createdAt: new Date(+s - 20 * 60000) });
  assert.equal(+late.createdAt, +s - 20 * 60000);
  await r.sendDueReminders(new Date(+s - 15 * 60000));
  assert.equal(forBooking(late).length, 0);
  await r.sendDueReminders(new Date(+s - 8 * 60000));
  assert.equal(forBooking(late).length, 2); // only "10 minutes"
  assert.ok(forBooking(late).every((n) => /10 minutes/.test(n.message)));

  const missed = await book({ time: "10:30", dateKey: "2026-12-27", createdAt: new Date(+START - 86400000) });
  const s3 = r.startOf(missed);
  await r.sendDueReminders(new Date(+s3 + 20 * 60000)); // server came back 20 min after start
  assert.equal(forBooking(missed).length, 0);
});

test("booking a call: consultant told (as before) and the user gets 'your call is booked'", { skip }, async () => {
  const { Consultant } = require("../model/Rojgar Modal/ConsultantModel");
  const ctrl = require("../controller/Rojgar/consultantController");
  const consultantUser = id();
  const c = await Consultant.create({ user: consultantUser, name: "Riya Consultant", role: "Coach", experience: 3, active: true });
  const me = id();
  const tomorrow = istParts(new Date(Date.now() + 86400000)).dateKey;
  const out = {};
  const res = { status(x) { out.status = x; return this; }, json(j) { out.body = j; return this; } };
  const before = sent.length;
  await ctrl.createBooking(
    { params: { id: String(c._id) }, body: { packageId: "focus", dateKey: tomorrow, time: "16:00" }, userId: me, user: { _id: me, fullName: "Asha" } },
    res,
  );
  assert.equal(out.status, 201);
  await new Promise((d) => setTimeout(d, 50)); // notify() is not awaited
  const mine = sent.slice(before);
  assert.ok(mine.some((n) => String(n.receiverId) === String(consultantUser) && /Asha booked a 10 min call with you/.test(n.message)));
  const toMe = mine.find((n) => String(n.receiverId) === String(me));
  assert.ok(toMe, "user got a notification");
  assert.equal(toMe.type, "consultant_booking");
  assert.equal(String(toMe.senderId), String(consultantUser));
  assert.match(toMe.message, /Your 10 min call with Riya Consultant is booked for tomorrow at 4:00 PM\. We will remind you/);
});
