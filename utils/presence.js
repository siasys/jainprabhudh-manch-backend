// 31 Dec 2026: what the app is told about a person's online status / last
// seen (websocket/socket.js "watchPresence"). Pure, unit tested in
// tests/chatListAndPresence.test.js.
//
// - online only while the person has a connection AND has not put the app
//   in the background (the app sends updateStatus "offline" then; before,
//   a phone that opened the chat later still got "online").
// - lastSeen: the time the server saw them leave; when this server process
//   has not seen it (restart), the time saved on the user (lastSeen). null
//   only when it was never known; the app then shows no line (not "N/A").

const presenceOf = ({ connected, memory, savedLastSeen }) => {
  const st = memory || null;
  const online = !!connected && (!st || st.status !== "offline");
  if (online) return { status: "online", lastSeen: null };
  return {
    status: "offline",
    lastSeen: (st && st.lastSeen) || savedLastSeen || null,
  };
};

// The lastSeen saved on the user for a status change. Coming online saves
// "now" too, so a person whose leaving the server never saw (server
// restart, phone off) still has a real time, not an empty one.
const savedLastSeenFor = (statusObj, now = new Date()) =>
  (statusObj && statusObj.lastSeen) || now;

module.exports = { presenceOf, savedLastSeenFor };
