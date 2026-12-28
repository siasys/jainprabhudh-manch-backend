// Loads localdev/local.env into process.env and refuses to run against
// anything that is not a database on this PC.
const fs = require("fs");
const path = require("path");

function loadLocalEnv() {
  const file = path.join(__dirname, "local.env");
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    // local.env always wins, so a real .env in Backend can never point
    // the local server at the live database.
    process.env[key] = value;
  }
  const url = process.env.MONGODB_URL || "";
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
    throw new Error(
      `Safety stop: MONGODB_URL must be a database on this PC, got "${url}"`,
    );
  }
  return process.env;
}

module.exports = { loadLocalEnv };
