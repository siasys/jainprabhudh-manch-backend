const mongoose = require("mongoose");
const schema = new mongoose.Schema(
  {
    host: { type: String, required: true },
    guest: { type: String, default: null },
    inviteHash: { type: String, required: true, select: false },
    minutes: { type: Number, required: true },
    offer: mongoose.Schema.Types.Mixed,
    answer: mongoose.Schema.Types.Mixed,
    hostIce: [mongoose.Schema.Types.Mixed],
    guestIce: [mongoose.Schema.Types.Mixed],
    startedAt: Date,
    endedAt: Date,
    // NEW: call extension (customer ne kitne minute badhaye)
    extendedMinutes: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);
module.exports = mongoose.model("ConsultantCall", schema);
