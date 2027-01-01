// Shared safety checks for one-off data scripts.
//
// - Scripts are dry runs unless --apply is given.
// - Any database that isn't on this machine (localhost / 127.0.0.1) is refused
//   unless --allow-remote is also given, so a script can't touch production by
//   accident because of what happens to be in .env.
require("dotenv").config();

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const dbHosts = (url) => {
  const match = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/.exec(url || "");
  if (!match) return [];
  return match[1].split(",").map((h) => h.replace(/:\d+$/, "").toLowerCase());
};

/**
 * @returns {{ url: string, apply: boolean, isLocal: boolean, hosts: string[] }}
 */
const checkDb = ({ argv = process.argv } = {}) => {
  const url = process.env.MONGODB_URL || process.env.MONGODB_URI || "";
  const hosts = dbHosts(url);
  const isLocal = hosts.length > 0 && hosts.every((h) => LOCAL_HOSTS.has(h));
  const apply = argv.includes("--apply");
  const allowRemote = argv.includes("--allow-remote");

  if (!hosts.length) {
    console.error("No MONGODB_URL set (or it can't be read). Nothing done.");
    process.exit(1);
  }
  if (!isLocal && !allowRemote) {
    console.error(
      `Refusing: the database is not local (${hosts.join(", ")}).\n` +
        "Run against a local copy, or add --allow-remote if you really mean it.",
    );
    process.exit(1);
  }
  console.log(
    `Database: ${isLocal ? "local" : "REMOTE"} (${hosts.join(", ")}) · ` +
      (apply ? "APPLYING changes" : "dry run (add --apply to write)"),
  );
  return { url, apply, isLocal, hosts };
};

module.exports = { checkDb, dbHosts };
