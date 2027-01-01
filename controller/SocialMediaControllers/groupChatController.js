const { escapeRegex } = require("../../utils/searchQuery");
const {
  GroupChat,
  decrypt,
} = require("../../model/SocialMediaModels/groupChatModel");
const mongoose = require("mongoose");
const path = require("path");
const { getIo } = require("../../websocket/socket");
const { s3Client, DeleteObjectCommand } = require("../../config/s3Config");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const JainAadhar = require("../../model/UserRegistrationModels/jainAadharModel");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
const HierarchicalSangh = require("../../model/SanghModels/hierarchicalSanghModel");
const User = require("../../model/UserRegistrationModels/userModel");
const fuzzysort = require("fuzzysort");
const { containsBadWords } = require("../../utils/filterBadWords");
const { sendPushToUsers } = require("../../config/firebaseAdmin");
// 2.2.8 item 9: business / Sadhu / Tirth members by their own name
const { DISPLAY_NAME_FIELDS, displayNameOf } = require("../../utils/displayName");
// 1. Create Group Chat
exports.createGroupChat = async (req, res) => {
  try {
    let { groupName, groupMembers, creator } = req.body;

    // Directly use uploaded image if available, else set it to undefined
    let groupImage = req.file ? req.file.location : undefined;

    console.log("Uploaded file:", groupImage);
    if (groupImage) {
      groupImage = convertS3UrlToCDN(groupImage);
    }
    if (!groupName) groupName = "New Group";

    if (
      !groupMembers ||
      !Array.isArray(groupMembers) ||
      groupMembers.length === 0
    ) {
      return res
        .status(400)
        .json({ message: "At least one group member is required." });
    }

    // Ensure creator is included in group members
    if (!groupMembers.includes(creator)) {
      groupMembers.push(creator);
    }

    const newGroup = new GroupChat({
      groupName,
      groupMembers: groupMembers.map((memberId) => ({
        user: memberId,
        role: memberId === creator ? "admin" : "member",
      })),
      groupImage, // This can now be undefined if frontend doesn't send an image
      creator,
      admins: [creator],
    });

    await newGroup.save();

    // Prepare a simplified group object for socket emission
    const groupForSocket = {
      _id: newGroup._id,
      groupName: newGroup.groupName,
      groupImage: newGroup.groupImage,
      creator: newGroup.creator,
      createdAt: newGroup.createdAt,
    };

    // Notify all group members via Socket.io
    const io = getIo();
    if (io) {
      console.log(
        `Notifying ${groupMembers.length} members about new group ${newGroup._id}`,
      );
      groupMembers.forEach((memberId) => {
        io.to(memberId.toString()).emit("newGroup", groupForSocket);
        console.log(`Emitted newGroup event to user ${memberId}`);
        io.to(memberId.toString()).emit("addedToGroup", {
          groupId: newGroup._id,
          groupName: newGroup.groupName,
        });
      });
    } else {
      console.error("Socket.io instance not available");
    }

    return successResponse(res, newGroup, "Group created successfully", 201);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
};
exports.createOrFindCityGroup = async (req, res) => {
  try {
    const { creator } = req.body;

    const creatorData = await User.findById(creator);
    if (!creatorData || !creatorData.location?.city) {
      return res.status(400).json({ message: "User city not found" });
    }

    let cityName = creatorData.location.city.trim();

    // ✅ Advanced normalization
    const normalizeCity = (name) => {
      return name
        .toLowerCase()
        .replace(/[^\u0900-\u097Fa-z]/g, "") // remove special chars, keep hindi+english
        .replace(/\s+/g, "") // remove spaces
        .replace(/[aeiou]/g, ""); // remove vowels
    };

    const normalizedCity = normalizeCity(cityName);
    const hindiGroupName = `सकल जैन समाज ${cityName}`;

    // ✅ Check existing group by normalized name
    const allGroups = await GroupChat.find({ isCityGroup: true });
    const existingGroup = allGroups.find(
      (g) => normalizeCity(g.normalizedCity || "") === normalizedCity,
    );

    if (existingGroup) {
      return res.status(200).json({
        success: false,
        message: "City group already exists",
        group: existingGroup,
      });
    }

    // ✅ Find all users from same city
    const allUsers = await User.find().select("_id location.city");
    const cityUsers = allUsers.filter((u) => {
      if (!u.location?.city) return false;
      return normalizeCity(u.location.city) === normalizedCity;
    });

    if (cityUsers.length === 0) {
      return res.status(400).json({ message: "No users found for this city" });
    }

    const groupImage = req?.file?.location || null;

    // ✅ Sabhi members ko admin role do
    const groupMembers = cityUsers.map((u) => ({
      user: u._id,
      role: "admin",
    }));

    // ✅ Admins array me bhi sabhi users daalo
    const adminIds = cityUsers.map((u) => u._id);

    // ✅ Create group
    const newGroup = await GroupChat.create({
      groupName: hindiGroupName,
      normalizedCity,
      isCityGroup: true,
      creator,
      admins: adminIds,
      groupImage,
      createdAt: new Date(),
      groupMembers,
    });

    // 🔹 Socket emit (optional)
    const io = getIo();
    if (io) {
      groupMembers.forEach((member) => {
        io.to(member.user.toString()).emit("newGroup", {
          _id: newGroup._id,
          groupName: newGroup.groupName,
          groupImage: newGroup.groupImage,
          creator: newGroup.creator,
          createdAt: newGroup.createdAt,
        });
      });
    }

    res.status(201).json({
      success: true,
      message: "City-based 'Sakal Jain Samaj' group created successfully",
      group: newGroup,
    });
  } catch (error) {
    console.error("Error creating city group:", error);
    res.status(500).json({ error: error.message });
  }
};

exports.createSanghGlobalGroup = async (req, res) => {
  try {
    const { creator } = req.body;
    const userId = creator;

    // 1. User fetch roles check karne ke liye
    const user = await User.findById(userId);
    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    // 2. Check sanghRoles
    if (!user.sanghRoles || user.sanghRoles.length === 0) {
      return res.status(400).json({
        success: false,
        message: "User has no sangh roles.",
      });
    }

    const nameOfGroup = "अन्तर्राष्ट्रीय जैन प्रबुद्ध मंच";

    // 3. Check karein groupName se (name se nahi)
    let group = await GroupChat.findOne({
      groupName: nameOfGroup,
      isGlobal: true,
    });

    if (!group) {
      // 4. Create karte waqt groupName aur groupMembers format use karein
      group = new GroupChat({
        groupName: nameOfGroup, // 'name' ki jagah 'groupName'
        creator: userId,
        admins: [userId],
        groupMembers: [{ user: userId, role: "admin" }], // Format matched with your Gotra logic
        isGlobal: true,
        description: "Official group for all Sangh members",
      });
      await group.save();
    } else {
      // 5. Check if user already in groupMembers array
      const isAlreadyMember = group.groupMembers.some(
        (m) => m.user.toString() === userId.toString(),
      );

      if (!isAlreadyMember) {
        group.groupMembers.push({ user: userId, role: "member" });
        await group.save();
      }
    }

    res.status(200).json({
      success: true,
      message: "User processed for International Jain Prabuddha Manch group",
      groupId: group._id,
    });
  } catch (error) {
    console.error("Sangh Group Error:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
};
exports.getGroupDetails = async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!groupId) {
      return res.status(400).json({ message: "Group ID is required." });
    }

    // ⚡ DATA: groupMessages (poori chat history) yahan nahi bhejni —
    // messages paginated getGroupMessages se aate hain
    const group = await GroupChat.findById(groupId)
      .select("-groupMessages")
      .populate(
        "creator",
        "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate(
        "admins",
        "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      )
      .populate(
        "groupMembers.user",
        "fullName profilePicture accountType businessName sadhuName tirthName username jainAadharStatus",
      );

    if (!group) {
      return res.status(404).json({ message: "Group not found." });
    }

    if (group.groupImage) {
      group.groupImage = convertS3UrlToCDN(group.groupImage);
    }

    res.status(200).json({ group });
  } catch (error) {
    console.error("Error fetching group details:", error);
    res.status(500).json({ error: error.message });
  }
};

//  Create or Find Gotra Group Automatically
exports.createOrFindGotraGroup = async (req, res) => {
  try {
    const { creator } = req.body;

    // Creator ka Gotra Jain Aadhar se fetch karein
    const creatorData = await JainAadhar.findOne({ userId: creator });
    if (!creatorData || !creatorData.gotra) {
      return res
        .status(400)
        .json({ message: "Gotra not found for the creator" });
    }

    const gotra = creatorData.gotra.trim();

    // Gotra ke basis par saare Jain Aadhar users fetch karein
    const gotraUsers = await JainAadhar.find({
      gotra: { $regex: new RegExp(`^${escapeRegex(gotra)}$`, "i") },
    }).select("userId");

    if (gotraUsers.length === 0) {
      return res.status(400).json({ message: "No users found for this Gotra" });
    }

    const groupMembers = gotraUsers.map((user) => user.userId.toString());

    // 🔹 Group Name Hindi me banao
    const hindiGroupName = `${gotra} गोत्र ग्रुप`;

    // Check if group already exists (case-insensitive)
    let existingGroup = await GroupChat.findOne({
      groupName: new RegExp(`^${escapeRegex(gotra)}\\s*गोत्र\\s*ग्रुप$`, "i"),
    });

    let groupImage = req.file ? req.file.location : null;

    if (existingGroup) {
      // Update existing group members if not already in
      groupMembers.forEach((memberId) => {
        if (
          !existingGroup.groupMembers.some(
            (m) => m.user.toString() === memberId,
          )
        ) {
          existingGroup.groupMembers.push({ user: memberId, role: "member" });
        }
      });

      if (req.file) {
        existingGroup.groupImage = groupImage;
      }

      await existingGroup.save();
    } else {
      // 🔹 Gotra Group create with Hindi Name
      existingGroup = new GroupChat({
        groupName: hindiGroupName,
        groupMembers: groupMembers.map((memberId) => ({
          user: memberId,
          role: memberId === creator ? "admin" : "member",
        })),
        groupImage,
        isGotraGroup: true,
        creator,
        admins: [creator],
      });

      await existingGroup.save();
    }

    // 🔹 Notify all members via Socket.io
    const io = getIo();
    if (io) {
      groupMembers.forEach((memberId) => {
        io.to(memberId.toString()).emit("newGroup", {
          _id: existingGroup._id,
          groupName: existingGroup.groupName,
          groupImage: existingGroup.groupImage,
          creator: existingGroup.creator,
          createdAt: existingGroup.createdAt,
        });

        io.to(memberId.toString()).emit("addedToGroup", {
          groupId: existingGroup._id,
          groupName: existingGroup.groupName,
        });
      });
    } else {
      console.error("Socket.io instance not available");
    }

    return res.status(201).json({
      success: true,
      message: "Gotra-based group created or updated successfully",
      group: existingGroup,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
};

exports.createOrFindHierarchicalSanghGroup = async (req, res) => {
  try {
    const { sanghId } = req.body;

    const sangh = await HierarchicalSangh.findById(sanghId);
    if (!sangh) return res.status(404).json({ message: "Sangh not found" });

    const groupName = sangh.name?.trim(); // ✅ Sangh name
    const groupImage = sangh.sanghImage || null; // ✅ Sangh image
    const creator = sangh.createdBy;

    // ✅ Collect unique userIds from officeBearers and members
    const officeBearerUserIds = sangh.officeBearers.map((ob) =>
      ob.userId?.toString(),
    );
    const memberUserIds = sangh.members.map((m) => m.userId?.toString());
    const groupMembers = Array.from(
      new Set([...officeBearerUserIds, ...memberUserIds]),
    );

    // ✅ Check if group already exists
    let existingGroup = await GroupChat.findOne({
      groupName: new RegExp(`^${escapeRegex(groupName)}$`, "i"),
    });

    if (existingGroup) {
      // Add missing members
      groupMembers.forEach((memberId) => {
        if (
          !existingGroup.groupMembers.some(
            (m) => m.user.toString() === memberId,
          )
        ) {
          existingGroup.groupMembers.push({ user: memberId, role: "member" });
        }
      });
      existingGroup.groupImage = groupImage; // Update group image
      await existingGroup.save();
    } else {
      // ✅ Create new group
      existingGroup = new GroupChat({
        groupName, // Sangh name
        groupImage, // Sangh image
        groupMembers: groupMembers.map((memberId) => ({
          user: memberId,
          role: memberId === creator.toString() ? "admin" : "member",
        })),
        isSanghGroup: true,
        creator,
        sanghId,
        admins: [creator],
      });
      await existingGroup.save();
    }

    // ✅ Emit via Socket.io
    const io = getIo();
    if (io) {
      groupMembers.forEach((memberId) => {
        io.to(memberId).emit("newGroup", {
          _id: existingGroup._id,
          groupName: existingGroup.groupName,
          groupImage: existingGroup.groupImage,
          creator: existingGroup.creator,
          createdAt: existingGroup.createdAt,
        });
        io.to(memberId).emit("addedToGroup", {
          groupId: existingGroup._id,
          groupName: existingGroup.groupName,
        });
      });
    }

    return res.status(201).json({
      success: true,
      message: "Sangh group created or updated successfully",
      group: existingGroup,
    });
  } catch (error) {
    console.error("Error in createOrFindHierarchicalSanghGroup:", error);
    res.status(500).json({ message: error.message });
  }
};

// ✅ Get All Groups (User + Sangh Account Compatible)
exports.getAllGroups = async (req, res) => {
  try {
    const userId = req.accountType === "sangh" ? req.sangh?._id : req.user?._id;

    if (!userId) {
      return res.status(400).json({ message: "User or Sangh ID not found" });
    }

    const groups = await GroupChat.find({
      "groupMembers.user": userId,
      isGotraGroup: false,
    })
      .select(
        "groupName groupImage creator admins groupMembers isGotraGroup isCityGroup isGlobal isSanghGroup createdAt updatedAt groupMessages",
      )
      .lean();

    const gotraGroup = await GroupChat.findOne({
      isGotraGroup: true,
      $or: [{ "groupMembers.user": userId }, { creator: userId }],
    })
      .select(
        "groupName groupImage creator admins groupMembers isGotraGroup isCityGroup isGlobal isSanghGroup createdAt updatedAt groupMessages",
      )
      .lean();

    let allGroups = [...groups];
    if (gotraGroup) allGroups.push(gotraGroup);

    const uid = userId.toString();

    allGroups = allGroups.map((group) => {
      const messages = group.groupMessages || [];
      const lastMsg = messages[messages.length - 1] || null;

      const unreadCount = messages.reduce((count, msg) => {
        const senderId = msg.sender?.toString?.() || String(msg.sender || "");
        if (senderId === uid) return count;

        const deletedFor = (msg.deletedFor || []).map((id) => id.toString());
        if (deletedFor.includes(uid)) return count;

        const isRead = (msg.readBy || []).some(
          (r) => r.user && r.user.toString() === uid,
        );

        return isRead ? count : count + 1;
      }, 0);

      let lastMessage = "Tap to open group";

      if (lastMsg) {
        const hasAttachment =
          lastMsg.attachments?.length > 0 ||
          lastMsg.imageUrl ||
          lastMsg.chatImage;

        if (hasAttachment) {
          lastMessage = "📷 Photo";
        } else if (lastMsg.message) {
          lastMessage = decrypt(lastMsg.message);
        }
      }

      return {
        _id: group._id,
        groupName: group.groupName,
        groupImage: group.groupImage
          ? convertS3UrlToCDN(group.groupImage)
          : null,
        creator: group.creator,
        admins: group.admins || [],
        isGotraGroup: group.isGotraGroup,
        isCityGroup: group.isCityGroup,
        isGlobal: group.isGlobal,
        isSanghGroup: group.isSanghGroup,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,

        lastMessage,
        lastMessageTime:
          lastMsg?.createdAt || group.updatedAt || group.createdAt,
        messageCount: unreadCount,
        // 2.2.8 item 10: same number under the name the app reads first
        // (it sends no messages here, so the app's own count was always 0)
        unreadCount,
        groupMessages: [],
      };
    });

    allGroups.sort(
      (a, b) => new Date(b.lastMessageTime) - new Date(a.lastMessageTime),
    );

    res.status(200).json({ groups: allGroups });
  } catch (error) {
    console.error("❌ getAllGroups Error:", error);
    res.status(500).json({ error: error.message });
  }
};

// Fetch All Gotra Groups
exports.getUserGotraGroups = async (req, res) => {
  try {
    const userId = req.user._id;
    const gotraGroups = await GroupChat.find({
      isGotraGroup: true,
      "groupMembers.user": userId,
    })
      .select("-groupMessages") // ⚡ DATA: list me poori chat history nahi
      .populate(
        "groupMembers.user",
        "firstName lastName fullName profilePicture username jainAadharStatus",
      )
      .populate("creator", "firstName lastName fullName profilePicture username jainAadharStatus");
    res.status(200).json({ success: true, gotraGroups });
  } catch (error) {
    console.error("Error fetching user Gotra Groups:", error);
    res.status(500).json({ success: false, error: error.message });
  }
};

//  Get All Group Chats
exports.getAllGroupChats = async (req, res) => {
  try {
    const groups = await GroupChat.find()
      .populate(
        "groupMembers.user",
        "firstName lastName fullName profilePicture username jainAadharStatus",
      )
      .populate("creator", "firstName lastName fullName profilePicture username jainAadharStatus");
    res.status(200).json(groups);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

//  Send Group Message
exports.sendGroupMessage = async (req, res) => {
  try {
    const { groupId, sender, message } = req.body;
    // ✅ reply (optional) — kis group message ka jawaab
    const replyToId =
      req.body.replyTo && mongoose.Types.ObjectId.isValid(req.body.replyTo)
        ? req.body.replyTo
        : null;
    const group = await GroupChat.findById(groupId).populate(
      "groupMembers.user",
      `${DISPLAY_NAME_FIELDS} profilePicture username jainAadharStatus`,
    );
    if (!group) {
      return res.status(404).json({ message: "Group not found" });
    }
    if (!group) {
      // Delete uploaded file if group not found
      if (req.file) {
        try {
          await s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: req.file.key,
            }),
          );
        } catch (error) {
          console.error("Error deleting file:", error);
        }
      }
      return errorResponse(res, "Group not found", 404);
    }

    // Check if sender is group member
    const isMember = group.groupMembers.some(
      (member) => member.user._id.toString() === sender.toString(),
    );

    if (!isMember) {
      // Delete uploaded file if not a member
      if (req.file) {
        try {
          await s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: req.file.key,
            }),
          );
        } catch (error) {
          console.error("Error deleting file:", error);
        }
      }
      return errorResponse(res, "Not a group member", 403);
    }
    if (message && message.trim() !== "" && containsBadWords(message)) {
      return res.status(400).json({
        success: false,
        message:
          "Your message contains inappropriate or unsafe words. Please modify it.",
      });
    }
    const newMessage = {
      sender,
      message: message || "Image",
      attachments: req.file
        ? [
            {
              type: "image",
              url: convertS3UrlToCDN(req.file.location),
              name: req.file.originalname,
              size: req.file.size,
            },
          ]
        : [],
      readBy: [{ user: sender, readAt: new Date() }],
      ...(replyToId && { replyTo: replyToId }), // ✅ additive
      createdAt: new Date(),
    };
    group.groupMessages.push(newMessage);
    await group.save();
    // Get the last message (the one we just added)
    const sentMessage = group.groupMessages[group.groupMessages.length - 1];
    const plainSent = sentMessage.toObject();
    if (plainSent.message) {
      try {
        plainSent.message = decrypt(plainSent.message);
      } catch (e) {
        console.warn("Message decryption failed:", e.message);
      }
    }
    const senderInfo = group.groupMembers.find(
      (member) => member.user._id.toString() === sender.toString(),
    );

    // ✅ reply quote preview (text + sender name) resolve karo
    if (plainSent.replyTo) {
      try {
        const targetId = plainSent.replyTo.toString();
        const target = group.groupMessages.find(
          (m) => m._id.toString() === targetId,
        );
        if (target) {
          let rtext = target.message || ""; // getter decrypt kar deta hai
          const tHasImg = target.attachments && target.attachments.length > 0;
          if ((!rtext || rtext === "Image") && tHasImg) rtext = "📷 Photo";
          const tSenderMember = group.groupMembers.find(
            (mm) => mm.user._id.toString() === target.sender.toString(),
          );
          const tSender = tSenderMember
            ? {
                _id: tSenderMember.user._id,
                fullName: displayNameOf(tSenderMember.user),
                accountType: tSenderMember.user.accountType,
              }
            : null;
          plainSent.replyTo = {
            _id: targetId,
            message: rtext,
            sender: tSender,
          };
        }
      } catch (e) {}
    }
    // Prepare message data for socket emission
    const messageData = {
      groupId,
      message: {
        ...plainSent,
        sender: {
          _id: senderInfo.user._id,
          fullName: displayNameOf(senderInfo.user),
          accountType: senderInfo.user.accountType,
          businessName: senderInfo.user.businessName,
          sadhuName: senderInfo.user.sadhuName,
          tirthName: senderInfo.user.tirthName,
          profilePicture: senderInfo.user.profilePicture,
          username: senderInfo.user.username,
          jainAadharStatus: senderInfo.user.jainAadharStatus,
        },
      },
    };
    // Emit message to all group members
    const io = getIo();
    if (io) {
      console.log(`Emitting new group message to room group:${groupId}`);
      // ⚡ DATA: group room + har member ka personal room EK hi emit me.
      // Socket.IO rooms ka union leta hai, to har socket ko message sirf
      // EK baar milta hai (pehle group room + personal room = 2 baar).
      const rooms = [
        `group:${groupId}`,
        ...group.groupMembers.map((member) => member.user._id.toString()),
      ];
      io.to(rooms).emit("newGroupMessage", messageData);
    } else {
      console.error("Socket.io instance not available");
    }
    try {
      const memberIdsForPush = group.groupMembers
        .map((m) => m.user._id.toString())
        .filter((id) => id !== sender.toString());
      const senderName = displayNameOf(senderInfo.user) || "New message";
      const groupPushBody =
        plainSent.message &&
        plainSent.message !== "Image" &&
        plainSent.message.trim()
          ? plainSent.message
          : plainSent.attachments && plainSent.attachments.length
            ? "📷 Photo"
            : "New message";
      sendPushToUsers(memberIdsForPush, {
        title: group.groupName || "New group message",
        body: `${senderName}: ${groupPushBody}`,
        data: {
          type: "group",
          groupId: String(groupId),
          senderId: String(sender),
          senderName,
        },
      });
    } catch (e) {
      console.error("Group push error:", e.message);
    }
    return successResponse(
      res,
      {
        ...plainSent,
        sender: {
          _id: senderInfo.user._id,
          fullName: displayNameOf(senderInfo.user),
          accountType: senderInfo.user.accountType,
          businessName: senderInfo.user.businessName,
          sadhuName: senderInfo.user.sadhuName,
          tirthName: senderInfo.user.tirthName,
          profilePicture: senderInfo.user.profilePicture,
          username: senderInfo.user.username,
          jainAadharStatus: senderInfo.user.jainAadharStatus,
        },
      },
      "Message sent successfully",
      200,
    );
  } catch (error) {
    // Delete uploaded file if error occurs
    if (req.file) {
      try {
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: req.file.key,
          }),
        );
      } catch (deleteError) {
        console.error("Error deleting file:", deleteError);
      }
    }
    console.error("Send group message error:", error);
    return errorResponse(res, error.message, 500);
  }
};
// 2. Delete Group Chat
exports.deleteGroupChat = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user.id;

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return errorResponse(res, 400, "Invalid group ID.");
    }

    const group = await GroupChat.findById(groupId);

    if (!group) {
      return errorResponse(res, 404, "Group not found.");
    }

    // Check if user is creator or admin
    const isAdmin = group.admins
      .map((id) => id.toString())
      .includes(userId.toString());
    const isCreator = group.creator.toString() === userId.toString();

    if (!isAdmin && !isCreator) {
      return errorResponse(
        res,
        403,
        "Only creator or admins can delete the group.",
      );
    }

    // Delete image from S3 if exists
    if (group.groupImage) {
      const imageKey = group.groupImage.split("/").pop(); // Assuming file name is at the end of the URL
      const deleteCommand = new DeleteObjectCommand({
        Bucket: process.env.AWS_BUCKET_NAME,
        Key: `uploads/${imageKey}`,
      });

      await s3Client.send(deleteCommand);
      console.log("S3 image deleted.");
    }

    // Delete group from DB
    await GroupChat.findByIdAndDelete(groupId);

    // Notify members via socket
    const io = getIo();
    if (io) {
      group.groupMembers.forEach((member) => {
        io.to(member.user.toString()).emit("groupDeleted", {
          groupId,
          message: `Group "${group.groupName}" has been deleted.`,
        });
      });
    }

    return successResponse(res, null, "Group deleted successfully", 200);
  } catch (error) {
    console.error("Error deleting group:", error);
    return errorResponse(res, 500, "Failed to delete group.");
  }
};

exports.getGroupMessages = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const userId = req.user?._id || req.userId;

    const skip = (page - 1) * limit;

    const group = await GroupChat.findById(groupId)
      .populate("sanghId")
      .populate({
        path: "groupMessages.sender",
        // 2.2.8 item 9: + account type and its own names (additive)
        select: `${DISPLAY_NAME_FIELDS} profilePicture username jainAadharStatus`,
      })
      .populate({
        path: "groupMessages.readBy.user",
        select: "firstName lastName fullName profilePicture username jainAadharStatus",
      })
      .slice("groupMessages", [skip, parseInt(limit)]);

    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    const isMember = group.groupMembers.some(
      (member) => member.user.toString() === userId.toString(),
    );

    if (!isMember) {
      return errorResponse(res, "Not authorized to view messages", 403);
    }

    // ✅ Decrypt & update readBy
    const decryptedMessages = await Promise.all(
      group.groupMessages
        .filter((msg) => {
          if (!msg.deletedFor) return true;
          return !msg.deletedFor
            .map((id) => id.toString())
            .includes(userId.toString());
        })
        .map(async (msg) => {
          const plain = msg.toObject({ getters: true });

          // ✅ Check if already read
          const alreadyRead = msg.readBy.some(
            (r) => r.user.toString() === userId.toString(),
          );

          if (!alreadyRead) {
            msg.readBy.push({ user: userId, readAt: new Date() });
          }

          // ✅ Convert attachments to CDN url
          if (plain.attachments && plain.attachments.length > 0) {
            plain.attachments = plain.attachments.map((att) => ({
              ...att,
              url: convertS3UrlToCDN(att.url),
            }));
          }

          return plain;
        }),
    );

    await group.save();

    // ✅ FIX: upar wala readBy push sirf SLICE kiye hue messages par lagta hai
    // (page 1 = sabse purane 20). Isliye 20+ messages wale group me naye messages
    // kabhi read mark nahi hote the aur Home ka unread badge atka reh jata tha.
    // Ye atomic update us user ke liye group ke SAARE unread messages ko ek saath
    // read mark kar deta hai -- pagination par depend kiye bina.
    try {
      await GroupChat.updateOne(
        { _id: groupId },
        {
          $push: {
            "groupMessages.$[unreadMsg].readBy": {
              user: userId,
              readAt: new Date(),
            },
          },
        },
        {
          arrayFilters: [{ "unreadMsg.readBy.user": { $ne: userId } }],
        },
      );
    } catch (markErr) {
      // mark-read fail ho to bhi messages ka response break na ho
      console.error("group markAllRead failed:", markErr.message);
    }

    return successResponse(
      res,
      {
        messages: decryptedMessages,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total: group.groupMessages.length,
        },
      },
      "",
      200,
    );
  } catch (error) {
    console.error("Get group messages error:", error);
    return errorResponse(res, error.message, 500);
  }
};

exports.clearAllGroupMessagesForMe = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user?._id || req.userId;

    const group = await GroupChat.findById(groupId);
    if (!group) return res.status(404).json({ message: "Group not found" });

    group.groupMessages.forEach((msg) => {
      if (!msg.deletedFor) msg.deletedFor = [];
      if (!msg.deletedFor.includes(userId.toString())) {
        msg.deletedFor.push(userId.toString());
      }
    });

    await group.save();
    return res
      .status(200)
      .json({ message: "All group messages cleared for this user." });
  } catch (err) {
    console.error("Clear all messages error:", err);
    res.status(500).json({ message: "Server error" });
  }
};

// 5. Delete Group Message
exports.deleteGroupMessage = async (req, res) => {
  try {
    const { groupId, messageId } = req.params;
    const userId = req.user?._id || req.userId;
    if (!userId) {
      return res.status(401).json({ message: "User not found" });
    }
    const group = await GroupChat.findById(groupId);
    if (!group) return res.status(404).json({ message: "Group not found" });
    // Find the message
    const messageIndex = group.groupMessages.findIndex(
      (msg) => msg._id.toString() === messageId,
    );
    if (messageIndex === -1) {
      return errorResponse(res, "Message not found", 404);
    }
    const message = group.groupMessages[messageIndex];
    // Check if user is admin or message sender
    const isAdmin = group.admins.includes(userId);
    const isSender = message.sender.toString() === userId.toString();
    if (!isAdmin && !isSender) {
      return res
        .status(403)
        .json({ message: "Not authorized to delete this message" });
    }
    // Delete attachments if any
    if (message.attachments && message.attachments.length > 0) {
      for (const attachment of message.attachments) {
        if (attachment.url) {
          try {
            // Extract key using URL parsing for more reliability
            const url = new URL(attachment.url);
            const key = url.pathname.startsWith("/")
              ? url.pathname.substring(1)
              : url.pathname;
            console.log(`Attempting to delete attachment from S3: ${key}`);
            if (!key) {
              console.error(
                "Failed to extract S3 key from URL:",
                attachment.url,
              );
              continue;
            }
            await s3Client.send(
              new DeleteObjectCommand({
                Bucket: process.env.AWS_BUCKET_NAME,
                Key: key,
              }),
            );
            console.log(`Successfully deleted attachment from S3: ${key}`);
          } catch (error) {
            console.error("Error deleting attachment:", error.message);
            console.error("Attachment URL:", attachment.url);
          }
        }
      }
    }
    // Remove the message
    group.groupMessages.pull({ _id: messageId });
    await group.save();
    // Notify group members about message deletion
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupMessageDeleted", {
        groupId,
        messageId,
      });
    });
    return successResponse(res, "", "Message deleted successfully", 200);
  } catch (error) {
    console.error("Delete group message error:", error);
    return errorResponse(res, error.message, 500);
  }
};

exports.deleteGroupMessageOnlyForMe = async (req, res) => {
  try {
    const { groupId, messageId } = req.params;
    const userId = req.user?._id || req.userId;

    if (!userId) {
      return res.status(401).json({ message: "User not found" });
    }

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return res.status(404).json({ message: "Group not found" });
    }

    const message = group.groupMessages.id(messageId);
    if (!message) {
      return res.status(404).json({ message: "Message not found" });
    }

    // Check if deletedFor array exists, else initialize
    if (!message.deletedFor) {
      message.deletedFor = [];
    }

    // Avoid double insert
    if (!message.deletedFor.includes(userId.toString())) {
      message.deletedFor.push(userId.toString());
    }

    await group.save();

    return res.status(200).json({ message: "Message deleted for you only" });
  } catch (error) {
    console.error("Error in deleteGroupMessageOnlyForMe:", error.message);
    return res
      .status(500)
      .json({ message: "Internal server error", error: error.message });
  }
};

// 6. Update Group Message
exports.updateGroupMessage = async (req, res) => {
  try {
    const { groupId, messageId } = req.params;
    const { message } = req.body;
    const userId = req.user._id;

    if (!message || message.trim() === "") {
      return res.status(400).json({ message: "Message content is required" });
    }

    // Find group where message exists and user is the sender
    const group = await GroupChat.findOneAndUpdate(
      {
        _id: groupId,
        "groupMessages._id": messageId,
        "groupMessages.sender": userId,
      },
      {
        $set: {
          "groupMessages.$.message": message,
          "groupMessages.$.edited": true,
        },
      },
      { new: true },
    );

    if (!group) {
      return res
        .status(404)
        .json({ message: "Message not found or unauthorized" });
    }

    // Emit update via socket
    const io = getIo();
    io.to(groupId).emit("messageEdited", {
      messageId,
      updatedMessage: message,
    });

    res
      .status(200)
      .json({
        message: "Message updated successfully",
        groupId,
        messageId,
        updatedMessage: message,
      });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Update Group Details (Name, Image, Members)
exports.updateGroupDetails = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { groupName } = req.body;
    const userId = req.user._id;

    // Fetch group details
    const group = await GroupChat.findById(groupId);
    if (!group) {
      return res.status(404).json({ message: "Group not found" });
    }

    // 2.2.9: in a Gotra group every member can edit the group info, but
    // the name always stays the gotra name.
    const isMember = (group.groupMembers || []).some(
      (m) => m.user && m.user.toString() === userId.toString(),
    );
    const canEdit =
      group.admins.includes(userId) || (group.isGotraGroup && isMember);
    if (!canEdit) {
      return errorResponse(res, "Only admins can update group details", 403);
    }

    // ✅ Group Name Update (never for a Gotra group)
    if (groupName && !group.isGotraGroup) {
      group.groupName = groupName;
    }

    // ✅ Handle Group Image Update
    if (req.file) {
      // Delete Old Image from AWS S3
      if (group.groupImage) {
        const oldKey = group.groupImage.split(".com/")[1]; // Extract key from URL
        try {
          await s3Client.send(
            new DeleteObjectCommand({
              Bucket: process.env.AWS_BUCKET_NAME,
              Key: oldKey,
            }),
          );
        } catch (deleteError) {
          console.error("Error deleting old icon:", deleteError);
          // Continue with update even if delete fails
        }
      }
      // ✅ Save New Image
      group.groupImage = convertS3UrlToCDN(req.file.location);
    }
    await group.save();
    // Notify group members about the update
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupUpdated", {
        groupId,
        groupName: group.groupName,
        groupImage: group.groupImage,
      });
    });
    console.log("Group updated successfully:", group);
    res
      .status(200)
      .json({ message: "Group details updated successfully", group });
  } catch (error) {
    console.error("Error updating group details:", error);
    res.status(500).json({ error: error.message });
  }
};

// Add typing indicator for groups
exports.handleGroupTyping = async (socket, groupId) => {
  try {
    const group = await GroupChat.findById(groupId).select("groupMembers");
    if (!group) return;

    // ✅ typer ka naam (light query) — taaki frontend ko members ki zaroorat na pade
    let typerName = "";
    try {
      const u = await User.findById(socket.userId).select(
        "firstName lastName fullName accountType businessName sadhuName tirthName",
      );
      if (u) {
        typerName =
          u.accountType === "business"
            ? u.businessName || u.fullName
            : u.accountType === "sadhu"
              ? u.sadhuName || u.fullName
              : u.accountType === "tirth"
                ? u.tirthName || u.fullName
                : u.fullName ||
                  [u.firstName, u.lastName].filter(Boolean).join(" ").trim();
      }
    } catch (e) {}

    group.groupMembers.forEach((member) => {
      if (member.user.toString() !== socket.userId.toString()) {
        socket.to(member.user.toString()).emit("userTypingInGroup", {
          userId: socket.userId,
          groupId,
          name: typerName,
        });
      }
    });
  } catch (error) {
    console.error("Error handling group typing:", error);
  }
};

// Leave group
exports.leaveGroup = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user._id;
    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }
    // Check f user is in group
    const isMember = group.groupMembers.some(
      (member) => member.user.toString() === userId.toString(),
    );

    if (!isMember) {
      return errorResponse(res, "You are not a member of this group", 400);
    }

    // Check admin status
    const isAdmin = group.admins.includes(userId);
    if (isAdmin) {
      // If there are other admins, allow leaving
      const otherAdmins = group.admins.filter(
        (adminId) => adminId.toString() !== userId.toString(),
      );

      if (otherAdmins.length === 0) {
        // If no other admins, make the longest-standing member an admin
        const oldestMember = group.groupMembers
          .filter((member) => member.user.toString() !== userId.toString())
          .sort((a, b) => a.joinedAt - b.joinedAt)[0];

        if (oldestMember) {
          group.admins.push(oldestMember.user);
          const memberIndex = group.groupMembers.findIndex(
            (m) => m.user.toString() === oldestMember.user.toString(),
          );
          if (memberIndex !== -1) {
            group.groupMembers[memberIndex].role = "admin";
          }
        }
      }
    }

    // Remove user from group
    group.groupMembers = group.groupMembers.filter(
      (member) => member.user.toString() !== userId.toString(),
    );
    group.admins = group.admins.filter(
      (adminId) => adminId.toString() !== userId.toString(),
    );

    if (group.groupMembers.length === 0) {
      await group.deleteOne();
      return successResponse(
        res,
        "",
        "Group deleted as no members remain",
        200,
      );
    }

    await group.save();

    // Notify other members
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupMemberLeft", {
        groupId,
        userId,
        remainingMembers: group.groupMembers.length,
      });
    });

    return successResponse(res, "", "Successfully left the group", 200);
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};
// Remove a user from group (Admin only)
exports.removeUserFromGroup = async (req, res) => {
  try {
    const { groupId, userIdToRemove } = req.body;
    const adminId = req.user._id;

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    // Check if requesting user is an admin
    if (!group.admins.includes(adminId.toString())) {
      return errorResponse(res, "Only admins can remove members", 403);
    }

    // Check if user to be removed is in the group
    const isMember = group.groupMembers.some(
      (member) => member.user.toString() === userIdToRemove,
    );
    if (!isMember) {
      return errorResponse(res, "User is not a member of this group", 400);
    }

    // Prevent removing self using this endpoint
    if (adminId.toString() === userIdToRemove.toString()) {
      return errorResponse(
        res,
        "Use leaveGroup to leave the group yourself",
        400,
      );
    }

    // Remove from members
    group.groupMembers = group.groupMembers.filter(
      (member) => member.user.toString() !== userIdToRemove,
    );

    // Remove from admins (if admin)
    group.admins = group.admins.filter(
      (adminId) => adminId.toString() !== userIdToRemove,
    );

    // If no members left, delete group
    if (group.groupMembers.length === 0) {
      await group.deleteOne();
      return successResponse(
        res,
        "",
        "Group deleted as no members remain",
        200,
      );
    }

    await group.save();

    // Notify members via socket.io
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupMemberRemoved", {
        groupId,
        removedUserId: userIdToRemove,
        by: adminId,
      });
    });

    return successResponse(res, "", "User removed from group", 200);
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Update group icon
exports.updateGroupIcon = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user._id;

    if (!req.file) {
      return errorResponse(res, "No image file provided", 400);
    }

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    // 2.2.9: any member of a Gotra group can change its photo
    const isIconMember = (group.groupMembers || []).some(
      (m) => m.user && m.user.toString() === userId.toString(),
    );
    if (
      !group.admins.includes(userId) &&
      !(group.isGotraGroup && isIconMember)
    ) {
      return errorResponse(res, "Only admins can update group icon", 403);
    }

    // Delete old icon if exists
    if (group.groupImage) {
      const oldKey = group.groupImage.split(".com/")[1]; // Extract key from URL
      try {
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: oldKey,
          }),
        );
      } catch (deleteError) {
        console.error("Error deleting old icon:", deleteError);
        // Continue with update even if delete fails
      }
    }

    // Update with new icon
    group.groupImage = req.file.location;
    await group.save();

    // Notify members
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupIconUpdated", {
        groupId,
        newIcon: group.groupImage,
      });
    });

    return successResponse(
      res,
      { groupImage: group.groupImage },
      "Group icon updated successfully",
      200,
    );
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Check group membership
exports.checkMembership = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user._id;

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    const isMember = group.groupMembers.some(
      (member) => member.user.toString() === userId.toString(),
    );
    const isAdmin = group.admins.includes(userId);

    return successResponse(
      res,
      {
        isMember,
        isAdmin,
        memberCount: group.groupMembers.length,
      },
      "",
      200,
    );
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Add members to group
exports.addMembers = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { members } = req.body;
    const userId = req.user._id;

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    // Check if user is admin
    if (!group.admins.includes(userId)) {
      return errorResponse(res, "Only admins can add members", 403);
    }

    // Filter out existing members
    const newMembers = members.filter(
      (memberId) =>
        !group.groupMembers.some((m) => m.user.toString() === memberId),
    );

    // Add new members
    group.groupMembers.push(
      ...newMembers.map((memberId) => ({
        user: memberId,
        role: "member",
      })),
    );

    await group.save();

    // Notify new members
    const io = getIo();
    newMembers.forEach((memberId) => {
      io.to(memberId.toString()).emit("addedToGroup", {
        groupId: group._id,
        groupName: group.groupName,
      });
    });

    return successResponse(
      res,
      { addedMembers: newMembers },
      "Members added successfully",
      200,
    );
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

// Update group name
exports.updateGroupName = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { groupName } = req.body;
    const userId = req.user._id;

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    // 2.2.9: a Gotra group keeps its gotra name
    if (group.isGotraGroup) {
      return errorResponse(res, "A Gotra group name cannot be changed", 403);
    }

    // Check if user is admin
    if (!group.admins.includes(userId)) {
      return errorResponse(res, "Only admins can update group name", 403);
    }

    group.groupName = groupName;
    await group.save();

    // Notify members
    const io = getIo();
    group.groupMembers.forEach((member) => {
      io.to(member.user.toString()).emit("groupUpdated", {
        groupId: group._id,
        groupName: group.groupName,
      });
    });

    return successResponse(
      res,
      { groupName: group.groupName },
      "Group name updated successfully",
      200,
    );
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};
// Promote a group member to admin
exports.makeAdmin = async (req, res) => {
  const { groupId } = req.params;
  const { targetUserId } = req.body;
  const currentUserId = req.user._id;

  const group = await GroupChat.findById(groupId);
  const isCurrentUserAdmin = group.admins.includes(currentUserId);
  if (!isCurrentUserAdmin) return res.status(403).send("Not authorized");

  // Update role
  const member = group.groupMembers.find(
    (m) => m.user.toString() === targetUserId,
  );
  if (member) member.role = "admin";

  if (!group.admins.includes(targetUserId)) {
    group.admins.push(targetUserId);
  }

  await group.save();
  return res.status(200).send("User promoted to admin");
};
// Remove admin role from a group member
exports.removeAdmin = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { targetUserId } = req.body;
    const currentUserId = req.user._id;

    const group = await GroupChat.findById(groupId);
    if (!group) return res.status(404).send("Group not found");

    // Check if current user is admin
    const isCurrentUserAdmin = group.admins.includes(currentUserId.toString());
    if (!isCurrentUserAdmin) {
      return res.status(403).send("Not authorized");
    }

    // Check if target user is actually admin
    if (!group.admins.includes(targetUserId.toString())) {
      return res.status(400).send("User is not an admin");
    }

    // Update role in groupMembers
    const member = group.groupMembers.find(
      (m) => m.user.toString() === targetUserId,
    );
    if (member) {
      member.role = "member"; // 👈 downgrade
    }

    // Remove from admins array
    group.admins = group.admins.filter((id) => id.toString() !== targetUserId);

    await group.save();

    return res.status(200).send("Admin rights removed successfully");
  } catch (error) {
    console.error("Error removing admin:", error);
    return res.status(500).send("Server error");
  }
};
// ============================================================================
// ✅ NEW: Group read/unread APIs (existing logic untouched, sirf add-on)
// ============================================================================

// Helper: ek group ke andar current user ka unread count nikaalo
const computeGroupUnread = (group, uid) => {
  let count = 0;
  (group.groupMessages || []).forEach((msg) => {
    const senderId = msg.sender
      ? msg.sender._id
        ? msg.sender._id.toString()
        : msg.sender.toString()
      : null;
    if (senderId === uid) return; // apne msg unread nahi hote
    const delFor = (msg.deletedFor || []).map((id) => id.toString());
    if (delFor.includes(uid)) return; // mere liye deleted msg skip
    const alreadyRead = (msg.readBy || []).some(
      (r) => r.user && r.user.toString() === uid,
    );
    if (!alreadyRead) count++;
  });
  return count;
};

// ✅ MARK READ: user ne group khola/dekha -> us group ke saare msg read mark
exports.markGroupMessagesRead = async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.accountType === "sangh" ? req.sangh?._id : req.user?._id;

    if (!userId) {
      return errorResponse(res, "User or Sangh ID not found", 400);
    }

    const group = await GroupChat.findById(groupId);
    if (!group) {
      return errorResponse(res, "Group not found", 404);
    }

    const isMember = group.groupMembers.some(
      (m) => m.user.toString() === userId.toString(),
    );
    if (!isMember) {
      return errorResponse(res, "Not authorized for this group", 403);
    }

    const uid = userId.toString();
    let changed = false;

    group.groupMessages.forEach((msg) => {
      const delFor = (msg.deletedFor || []).map((id) => id.toString());
      if (delFor.includes(uid)) return; // mere liye deleted skip

      const alreadyRead = (msg.readBy || []).some(
        (r) => r.user && r.user.toString() === uid,
      );
      if (!alreadyRead) {
        msg.readBy.push({ user: userId, readAt: new Date() });
        changed = true;
      }
    });

    if (changed) await group.save();

    // ✅ Socket: doosron ko seen-status + khud ko unread=0 (instant)
    try {
      const io = getIo();
      io.to(`group:${groupId}`).emit("groupMessageReadStatus", {
        groupId,
        readBy: uid,
        readAt: new Date(),
      });
      io.to(uid).emit("groupUnreadCountUpdate", { groupId, unreadCount: 0 });
    } catch (e) {
      // socket fail ho to bhi response break na ho
    }

    return successResponse(
      res,
      { groupId, unreadCount: 0 },
      "Messages marked as read",
      200,
    );
  } catch (error) {
    console.error("markGroupMessagesRead error:", error);
    return errorResponse(res, error.message, 500);
  }
};

// ✅ UNREAD COUNTS: saare groups ka per-group unread + total
exports.getGroupUnreadCounts = async (req, res) => {
  try {
    const userId = req.accountType === "sangh" ? req.sangh?._id : req.user?._id;

    if (!userId) {
      return errorResponse(res, "User or Sangh ID not found", 400);
    }
    const uid = userId.toString();

    // sirf zaroori fields (light query)
    const groups = await GroupChat.find({ "groupMembers.user": userId }).select(
      "groupName groupMessages.sender groupMessages.readBy groupMessages.deletedFor",
    );

    let totalUnread = 0;
    const perGroup = groups.map((group) => {
      const unreadCount = computeGroupUnread(group, uid);
      totalUnread += unreadCount;
      return { groupId: group._id, unreadCount };
    });

    return successResponse(
      res,
      { totalUnread, groups: perGroup },
      "Group unread counts fetched",
      200,
    );
  } catch (error) {
    console.error("getGroupUnreadCounts error:", error);
    return errorResponse(res, error.message, 500);
  }
};
