// utils/consultantReminders.js
// NEW (25 Dec 2026): reminders for booked consultant calls.
//
// For each confirmed booking:
//   - when booked:        the user gets "Your call is booked for … We will remind you." (controller)
//   - 1 hour before:      user (if they kept "Remind me" on) + consultant get a reminder
//   - 10 minutes before:  user (if "Remind me" on) + consultant get "starts in 10 minutes"
// Each reminder is a normal notification (type "consultant_booking"), so it shows in the
// Notifications screen AND comes as a phone pop-up (push, from the notification model hook).
// Each one is sent ONCE: the booking is marked first (atomic), then the notification is saved,
// so two servers or a restart never send it twice. A reminder whose time has passed is skipped.
//
// Booking date and time ("2026-12-26", "16:00") are India time (Asia/Kolkata, UTC+5:30).
const { ConsultantBooking } = require("../model/Rojgar Modal/ConsultantModel");

const IST_OFFSET_MIN = 330;
const HOUR_BEFORE = 60; // minutes
const SOON_BEFORE = 10; // minutes
const LATE_GRACE = 5; // "starts in 10 minutes" still useful up to 5 min after start

// booking start as a real moment
const startOf = (bk) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(bk?.dateKey || ""));
  const t = /^(\d{2}):(\d{2})$/.exec(String(bk?.time || ""));
  if (!m || !t) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2]) - IST_OFFSET_MIN * 60000);
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// India-time parts of a moment
const ist = (d) => new Date(+d + IST_OFFSET_MIN * 60000);
const clock = (d) => {
  const x = ist(d);
  const h = x.getUTCHours();
  return `${h % 12 || 12}:${String(x.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const dayKey = (d) => ist(d).toISOString().slice(0, 10);
// "today at 4:00 PM" / "tomorrow at 4:00 PM" / "Fri 26 Dec at 4:00 PM"
const whenText = (start, now = new Date()) => {
  const diffDays = Math.round((Date.parse(dayKey(start)) - Date.parse(dayKey(now))) / 86400000);
  const x = ist(start);
  const day =
    diffDays === 0 ? "today" : diffDays === 1 ? "tomorrow" : `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`;
  return `${day} at ${clock(start)}`;
};

// lazy: notification model loads Firebase on save
const saveNotification = async (data) => {
  try {
    const Notification = require("../model/SocialMediaModels/notificationModel");
    await Notification.create({ type: "consultant_booking", ...data });
  } catch (e) {
    console.error("booking reminder notification error:", e.message);
  }
};

const userText = (bk, start, which, now) =>
  which === "hour"
    ? `Reminder: your ${bk.minutes} min call with ${bk.consultantName || "your consultant"} starts in 1 hour (${whenText(start, now)}). Keep the app open so the call can connect.`
    : `Your ${bk.minutes} min call with ${bk.consultantName || "your consultant"} starts in 10 minutes (${clock(start)}). Open Employment > Consultants > My sessions to call.`;
const consultantText = (bk, start, which, now) =>
  which === "hour"
    ? `Reminder: ${bk.userName || "A user"} has a ${bk.minutes} min call with you in 1 hour (${whenText(start, now)}). Keep the app open to receive it.`
    : `${bk.userName || "A user"}'s ${bk.minutes} min call with you starts in 10 minutes (${clock(start)}). Keep the app open to receive it.`;

// send one reminder for one booking — once
const sendOne = async (bk, which, start, now) => {
  const field = which === "hour" ? "remindedHourAt" : "remindedSoonAt";
  const claimed = await ConsultantBooking.findOneAndUpdate(
    { _id: bk._id, status: "confirmed", [field]: null },
    { $set: { [field]: now } },
    { new: true },
  ).lean();
  if (!claimed) return false; // already sent, or cancelled meanwhile
  const jobs = [
    saveNotification({
      senderId: claimed.user,
      receiverId: claimed.consultantUser,
      message: consultantText(claimed, start, which, now),
    }),
  ];
  if (claimed.reminder !== false)
    jobs.push(
      saveNotification({
        senderId: claimed.consultantUser,
        receiverId: claimed.user,
        message: userText(claimed, start, which, now),
      }),
    );
  await Promise.all(jobs);
  return true;
};

// one pass: send every reminder that is due now
const sendDueReminders = async (now = new Date()) => {
  // bookings of yesterday / today / tomorrow (India time) that still miss a reminder
  const days = [-1, 0, 1].map((n) => dayKey(new Date(+now + n * 86400000)));
  const list = await ConsultantBooking.find({
    status: "confirmed",
    dateKey: { $in: days },
    $or: [{ remindedHourAt: null }, { remindedSoonAt: null }],
  })
    .limit(500)
    .lean();
  let sent = 0;
  for (const bk of list) {
    const start = startOf(bk);
    if (!start) continue;
    const minsLeft = (start - now) / 60000;
    try {
      // 10 minutes before (up to 5 min late). If this one is due, the hour one is skipped.
      if (!bk.remindedSoonAt && minsLeft <= SOON_BEFORE && minsLeft > -LATE_GRACE) {
        if (await sendOne(bk, "soon", start, now)) sent++;
        if (!bk.remindedHourAt)
          await ConsultantBooking.updateOne({ _id: bk._id, remindedHourAt: null }, { $set: { remindedHourAt: now } });
        continue;
      }
      // 1 hour before — only if the booking was made well before that (not 20 min ahead)
      const bookedAhead = (start - new Date(bk.createdAt || 0)) / 60000;
      if (!bk.remindedHourAt && minsLeft <= HOUR_BEFORE && minsLeft > SOON_BEFORE && bookedAhead > HOUR_BEFORE + 10) {
        if (await sendOne(bk, "hour", start, now)) sent++;
      }
    } catch (e) {
      console.error("booking reminder error:", e.message);
    }
  }
  return sent;
};

// "booked" message for the user, right after booking (controller)
const bookedText = (bk, now = new Date()) => {
  const start = startOf(bk);
  const when = start ? whenText(start, now) : `${bk.dateKey} at ${bk.time}`;
  return `Your ${bk.minutes} min call with ${bk.consultantName || "the consultant"} is booked for ${when}.${
    bk.reminder !== false ? " We will remind you 1 hour and 10 minutes before." : ""
  }`;
};

let timer = null;
const startReminderTimer = () => {
  if (timer || process.env.CONSULTANT_BOOKING_REMINDERS === "false") return;
  timer = setInterval(() => sendDueReminders().catch((e) => console.error("booking reminders:", e.message)), 60000);
  if (timer.unref) timer.unref();
};

module.exports = { startOf, whenText, clock, bookedText, sendDueReminders, startReminderTimer };
