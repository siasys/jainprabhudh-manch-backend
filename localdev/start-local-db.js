// Starts a real MongoDB server on this PC (port 27017) that keeps its data
// in localdev/db-data between runs. Leave this window open while testing.
// First run downloads the MongoDB server program once (about 70 MB).
const path = require("path");
const fs = require("fs");
const { MongoMemoryServer } = require("mongodb-memory-server");

(async () => {
  const dbPath = path.join(__dirname, "db-data");
  fs.mkdirSync(dbPath, { recursive: true });
  const server = await MongoMemoryServer.create({
    instance: {
      port: 27017,
      ip: "127.0.0.1",
      dbPath,
      storageEngine: "wiredTiger",
    },
  });
  console.log(`Local MongoDB running at ${server.getUri()} (data: ${dbPath})`);
  console.log("Press Ctrl+C to stop.");
  const stop = async () => {
    await server.stop({ doCleanup: false });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
})().catch((e) => {
  console.error("Could not start local MongoDB:", e.message);
  process.exit(1);
});
