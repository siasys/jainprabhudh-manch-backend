// 25 Dec 2026: the applicant is told when the employer changes their application
// (shortlisted / hired / rejected). Real MongoDB (throwaway, in memory). Run with Node 22:
//   node --test tests/applicationStatusNotify.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = require(path.join(__dirname, "..", "localdev", "node_modules", "mongodb-memory-server")));
} catch {
  MongoMemoryServer = null;
}

// Notifications: record instead of saving (no push / Firebase in tests)
const sent = [];
let failNext = false;
const notifPath = require.resolve("../model/SocialMediaModels/notificationModel");
require.cache[notifPath] = {
  id: notifPath,
  filename: notifPath,
  loaded: true,
  exports: {
    create: async (d) => {
      if (failNext) {
        failNext = false;
        throw new Error("push down");
      }
      sent.push(d);
    },
  },
};

const mongoose = require("mongoose");
const JobApplication = require("../model/Rojgar Modal/Jobapplicationmodel");
const Rojgar = require("../model/Rojgar Modal/RojgarModel");
const { updateApplicationStatus } = require("../controller/Rojgar/jobApplicationController");

const skip = !MongoMemoryServer && "mongodb-memory-server not installed in localdev";
let server;
const owner = new mongoose.Types.ObjectId();
const applicant = new mongoose.Types.ObjectId();
let app;

const call = async (appId, status) => {
  const out = {};
  const res = {
    status(c) {
      out.code = c;
      return this;
    },
    json(b) {
      out.body = b;
      return this;
    },
  };
  await updateApplicationStatus({ params: { appId: String(appId) }, body: { status } }, res);
  return out;
};

test.before(async () => {
  if (skip) return;
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  const job = await Rojgar.collection.insertOne({ user: owner, jobName: "Accountant", createdAt: new Date() });
  const doc = await JobApplication.collection.insertOne({
    job: job.insertedId,
    applicant,
    applicantName: "Test applicant",
    status: "applied",
  });
  app = doc.insertedId;
});

test.after(async () => {
  if (skip) return;
  await mongoose.disconnect();
  await server.stop();
});

test("shortlisted: applicant told once, with the job name; same status again tells nobody", { skip }, async () => {
  sent.length = 0;
  const r = await call(app, "shortlisted");
  assert.equal(r.code, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "job_application_status");
  assert.equal(String(sent[0].receiverId), String(applicant));
  assert.equal(String(sent[0].senderId), String(owner));
  assert.match(sent[0].message, /shortlisted for Accountant/);
  await call(app, "shortlisted");
  assert.equal(sent.length, 1);
});

test("hired and rejected have their own words; back to applied sends nothing", { skip }, async () => {
  sent.length = 0;
  await call(app, "hired");
  await call(app, "rejected");
  await call(app, "applied");
  assert.deepEqual(
    sent.map((s) => s.message),
    ["Congratulations! You are hired for Accountant.", "Your application for Accountant was not selected this time."],
  );
});

test("a failed notification never fails the status change; bad input is refused", { skip }, async () => {
  failNext = true;
  const r = await call(app, "shortlisted");
  assert.equal(r.code, 200);
  assert.equal((await JobApplication.findById(app).lean()).status, "shortlisted");
  assert.equal((await call(app, "boss")).code, 400);
  assert.equal((await call(new mongoose.Types.ObjectId(), "hired")).code, 404);
});
