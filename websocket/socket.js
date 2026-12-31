const socketIo = require("socket.io");
const jwt = require("jsonwebtoken");
const User = require("../model/UserRegistrationModels/userModel");
const { Message } = require("../model/SocialMediaModels/messageModel");
const { presenceOf, savedLastSeenFor } = require("../utils/presence");

let io;
const userSockets = new Map();
// NEW: ek user ke kai connection ho sakte hai (chat + call listener + kai tabs / mobile).
// Pehle ek connection band hote hi user "offline" ho jata tha aur message queue me chala jata tha.
const userConnections = new Map(); // userId -> Set(socket.id)
const userStatus = new Map();
const messageQueue = new Map();

// 2.2.6 (data): presence goes only to phones that asked for that person
// ("watchPresence"). Phones on an older app (no auth.presence = "rooms") sit
// in LEGACY_ROOM and still get every change, so nothing breaks for them.
const LEGACY_ROOM = "presence:legacy";
const presenceRoom = (userId) => `presence:${userId}`;
const MAX_WATCH = 300;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const cleanIds = (raw) =>
  [
    ...new Set(
      (Array.isArray(raw) ? raw : [])
        .map((v) => (v == null ? "" : String(v).trim()))
        .filter((v) => OBJECT_ID.test(v)),
    ),
  ].slice(0, MAX_WATCH);

// 2.2.6: ids of messages the REST routes already pushed to the receiver
// (create / send-image / share-post). The app still emits "sendMessage"
// after the HTTP reply (for the delivered tick); for these we no longer send
// the whole message a second time. Kept 2 minutes, at most 5000 ids.
const EMITTED_TTL_MS = 2 * 60 * 1000;
const EMITTED_MAX = 5000;
const emittedIds = new Map(); // id -> time
const markEmitted = (id) => {
  if (!id) return;
  const now = Date.now();
  emittedIds.set(String(id), now);
  if (emittedIds.size > EMITTED_MAX) {
    for (const [k, t] of emittedIds) {
      if (now - t > EMITTED_TTL_MS || emittedIds.size > EMITTED_MAX) emittedIds.delete(k);
      else break;
    }
  }
};
const wasEmitted = (id) => {
  const t = emittedIds.get(String(id));
  return !!t && Date.now() - t < EMITTED_TTL_MS;
};

// 2.2.6: the offline queue had no limit (memory grew for users who never
// came back). Messages are in the database anyway and the app loads them
// when a chat opens, so keep only the last few per user, for a day.
const QUEUE_MAX_PER_USER = 50;
const QUEUE_MAX_USERS = 2000;
const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

const initializeWebSocket = (server) => {
  io = socketIo(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
      credentials: true,
    },
    transports: ["websocket", "polling"],
    allowUpgrades: true,
    pingTimeout: 60000,
    pingInterval: 25000,
    upgradeTimeout: 30000,
    maxHttpBufferSize: 5 * 1024 * 1024,
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      console.warn("❌ No token found in handshake.auth");
      return next(new Error("Authentication error: No token"));
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      //console.log("🔓 Token decoded:", decoded);

      // ✅ userId resolve karne ka safe way
      // H4 (security.md): the id comes only from the signed token. Every
      // token the server makes has _id (user) or originalUserId (Sangh), so
      // the client-sent auth.userId is no longer trusted.
      socket.userId = decoded.originalUserId || decoded._id;

      if (!socket.userId) {
        console.error("❌ Authentication failed: userId missing after decode");
        return next(new Error("Authentication error: userId missing"));
      }

      // 2.2.6: the "online" DB write happens once in updateUserStatus on
      // "connection" (it was written twice per connect before).
      return next();
    } catch (err) {
      console.error("❌ JWT verification failed:", err.message);
      return next(new Error("Authentication error"));
    }
  });

  io.on("connection", (socket) => {
    // console.log('User connected:', socket.userId);

    userSockets.set(socket.userId, socket.id);
    // NEW: is user ke saare connections yaad rakho
    if (!userConnections.has(socket.userId)) {
      userConnections.set(socket.userId, new Set());
    }
    userConnections.get(socket.userId).add(socket.id);
    socket.join(socket.userId.toString());
    if (socket.handshake.auth?.presence !== "rooms") socket.join(LEGACY_ROOM);
    updateUserStatus(socket.userId, "online");

    // 2.2.6: the app says whose status it shows; answer with their status
    // now, then send only their changes (see updateUserStatus).
    socket.on("watchPresence", async (payload) => {
      try {
        const ids = cleanIds(payload && payload.userIds);
        if (!ids.length) return;
        ids.forEach((id) => socket.join(presenceRoom(id)));
        // 31 Dec: also read the saved time for people this server has no
        // leave time for (see utils/presence.js)
        const unknown = ids.filter(
          (id) => !userStatus.has(id) || !userStatus.get(id).lastSeen,
        );
        const fromDb = new Map();
        if (unknown.length) {
          const docs = await User.find({ _id: { $in: unknown } })
            .select("lastSeen")
            .lean();
          docs.forEach((d) => fromDb.set(String(d._id), d.lastSeen || null));
        }
        socket.emit("presenceSnapshot", {
          users: ids.map((id) => ({
            userId: id,
            ...presenceOf({
              connected: (userConnections.get(id)?.size || 0) > 0,
              memory: userStatus.get(id),
              savedLastSeen: fromDb.get(id),
            }),
          })),
        });
      } catch (err) {
        console.error("watchPresence failed:", err.message);
      }
    });

    socket.on("unwatchPresence", (payload) => {
      cleanIds(payload && payload.userIds).forEach((id) =>
        socket.leave(presenceRoom(id)),
      );
    });

    // ✅ Add updateStatus here (just before sendMessage)
    socket.on("updateStatus", ({ status }) => {
      //  console.log('🔥 updateStatus received:', status);
      if (["online", "offline"].includes(status)) {
        updateUserStatus(socket.userId, status);
        //console.log(`User ${socket.userId} manually updated to ${status}`);
      }
    });

    // H4 (security.md): join a group room only if this user is a member,
    // so nobody can listen to the typing and read events of other groups.
    socket.on("joinGroup", async (groupId) => {
      try {
        const id = groupId == null ? "" : String(groupId).trim();
        if (!OBJECT_ID.test(id)) return;
        const { GroupChat } = require("../model/SocialMediaModels/groupChatModel");
        const isMember = await GroupChat.exists({
          _id: id,
          "groupMembers.user": socket.userId,
        });
        if (isMember) socket.join(`group:${id}`);
      } catch (err) {
        console.error("joinGroup check failed:", err.message);
      }
      // console.log(`User ${socket.userId} joined group ${groupId}`);
    });

    socket.on("typing", ({ chatId, receiverId }) => {
      if (chatId) {
        socket.to(`group:${chatId}`).emit("userTyping", {
          userId: socket.userId,
          chatId,
        });
      } else if (receiverId) {
        socket.to(receiverId.toString()).emit("userTyping", {
          userId: socket.userId,
        });
      }
    });

    // ✅ NEW: stop typing -> receiver/group ko "typing..." hatane ka signal
    socket.on("stopTyping", ({ chatId, receiverId }) => {
      if (chatId) {
        socket.to(`group:${chatId}`).emit("userStoppedTyping", {
          userId: socket.userId,
          chatId,
        });
      } else if (receiverId) {
        socket.to(receiverId.toString()).emit("userStoppedTyping", {
          userId: socket.userId,
        });
      }
    });

    socket.on("messageRead", async (data) => {
      const { messageId, senderId } = data;
      try {
        await Message.findByIdAndUpdate(messageId, {
          isRead: true,
          isDelivered: true,
          readAt: new Date(),
        });
        socket.to(senderId.toString()).emit("messageReadReceipt", {
          messageId,
          readBy: socket.userId,
        });
        io.to(socket.userId.toString()).emit("unreadMessageCountUpdate");
      } catch (err) {
        console.error("❌ Failed to update isRead in DB:", err.message);
      }
    });

    socket.on("messageDelivered", async (data) => {
      const { messageId, senderId } = data;
      try {
        await Message.findByIdAndUpdate(messageId, {
          isDelivered: true,
        });
        socket.to(senderId.toString()).emit("messageDeliveryStatus", {
          messageId,
          status: "delivered",
          deliveredAt: new Date(),
        });
      } catch (err) {
        console.error("❌ Failed to update isDelivered in DB:", err.message);
      }
    });

    socket.on("typingInGroup", ({ groupId }) => {
      const groupChatController = require("../controller/SocialMediaControllers/groupChatController");
      groupChatController.handleGroupTyping(socket, groupId);
    });

    socket.on("groupMessageRead", ({ groupId, messageId }) => {
      socket.to(`group:${groupId}`).emit("groupMessageReadStatus", {
        messageId,
        readBy: socket.userId,
        readAt: new Date(),
      });
    });

    socket.on("sendMessage", async (data) => {
      const receiverId = data?.receiver?._id || data?.receiver;
      const senderId = socket.userId;

      if (!receiverId || !data._id) return;

      const formattedMessage = {
        message: data,
        sender: { _id: senderId },
      };
      // 2.2.6: REST already delivered this message; only confirm delivery
      const alreadySent = wasEmitted(data._id);

      // ✅ Don't emit 'newMessage' back to sender
      if (userSockets.has(String(receiverId))) {
        // Send only to receiver
        if (String(receiverId) !== String(senderId) && !alreadySent) {
          io.to(receiverId.toString()).emit("newMessage", formattedMessage);
        }

        // Send delivery status back to sender
        io.to(senderId.toString()).emit("messageDeliveryStatus", {
          messageId: data._id,
          status: "delivered",
          deliveredAt: new Date(),
        });

        // Update DB
        try {
          await Message.findByIdAndUpdate(data._id, { isDelivered: true });
          io.to(receiverId.toString()).emit("unreadMessageCountUpdate");
        } catch (err) {
          console.error("DB update failed for isDelivered:", err.message);
        }
      } else if (!alreadySent) {
        addToMessageQueue(String(receiverId), formattedMessage);
      }
    });
    socket.on("markMessagesRead", async ({ senderId }) => {
      try {
        await Message.updateMany(
          { sender: senderId, receiver: socket.userId, isRead: false },
          { isRead: true, isDelivered: true, readAt: new Date() },
        );

        // ✅ Notify sender
        socket.to(senderId.toString()).emit("messagesReadByReceiver", {
          readBy: socket.userId,
          senderId,
        });

        // ✅ Refresh unread count on receiver (self)
        io.to(socket.userId.toString()).emit("unreadMessageCountUpdate");
      } catch (err) {
        console.error("❌ Error in markMessagesRead:", err.message);
      }
    });

    socket.on("error", (error) => {
      console.error("Socket error:", error);
    });

    if (messageQueue.has(String(socket.userId))) {
      const now = Date.now();
      const messages = messageQueue.get(String(socket.userId));
      messages.forEach((entry) => {
        if (now - entry.at < QUEUE_TTL_MS) socket.emit("newMessage", entry.msg);
      });
      messageQueue.delete(String(socket.userId));
    }

    socket.on("disconnect", () => {
      // UPDATED: sirf tab offline jab is user ka koi connection na bache
      const conns = userConnections.get(socket.userId);
      if (conns) conns.delete(socket.id);
      if (conns && conns.size > 0) {
        userSockets.set(socket.userId, conns.values().next().value);
        return;
      }
      userConnections.delete(socket.userId);
      userSockets.delete(socket.userId);
      updateUserStatus(socket.userId, "offline");
      //console.log('User disconnected:', socket.userId);
    });
  });
  io.on("reconnect_attempt", () => {
    console.log("Attempting to reconnect...");
  });

  return io;
};

// Helper functions
const getUserStatus = (userId) => {
  if (!userStatus.has(userId)) {
    return { status: "offline", lastSeen: null };
  }
  return userStatus.get(userId);
};

const getIo = () => {
  if (!io) {
    throw new Error("Socket.io not initialized");
  }
  return io;
};

const addToMessageQueue = (userId, message) => {
  const key = String(userId);
  if (!messageQueue.has(key)) {
    if (messageQueue.size >= QUEUE_MAX_USERS) {
      // drop the oldest user's queue (Map keeps insertion order)
      messageQueue.delete(messageQueue.keys().next().value);
    }
    messageQueue.set(key, []);
  }
  const list = messageQueue.get(key);
  list.push({ at: Date.now(), msg: message });
  if (list.length > QUEUE_MAX_PER_USER) list.splice(0, list.length - QUEUE_MAX_PER_USER);
};

const updateUserStatus = async (userId, status) => {
  const statusObj = {
    status,
    lastSeen: status === "offline" ? new Date() : null,
  };

  userStatus.set(userId, statusObj);

  if (io) {
    // 2.2.6: only to phones watching this user + older apps (legacy room).
    // Before: io.emit to every connected phone for every change.
    io.to(LEGACY_ROOM).to(presenceRoom(userId)).emit("userStatusUpdate", {
      userId,
      ...statusObj,
    });
  }

  // ✅ Update in database
  try {
    // FIX: pehle "result" define nahi tha, isliye har baar error log hota tha
    const result = await User.findByIdAndUpdate(
      userId,
      {
        status: statusObj.status,
        // 31 Dec: never empty (utils/presence.js savedLastSeenFor)
        lastSeen: savedLastSeenFor(statusObj),
      },
      { new: true },
    );
    //console.log("✅ DB update result:", result);
    if (result) {
      // console.log(`✅ DB updated: user ${userId} is now ${statusObj.status}`);
    } else {
      console.warn(`⚠️ No user found in DB for ID ${userId}`);
    }
  } catch (err) {
    console.error(
      `❌ Failed to update user ${userId} status in DB:`,
      err.message,
    );
  }
};

module.exports = {
  initializeWebSocket,
  getIo,
  getUserStatus,
  getUserSocket: (userId) => userSockets.get(userId),
  addToMessageQueue,
  updateUserStatus,
  markEmitted,
  // for unit tests
  __test: { cleanIds, wasEmitted, messageQueue, emittedIds },
};
