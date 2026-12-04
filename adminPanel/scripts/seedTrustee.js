/**
 * Makes the first Trustee from an existing app user.
 *
 * Run:  node adminPanel/scripts/seedTrustee.js <email-or-phone>
 *
 * Example:
 *   node adminPanel/scripts/seedTrustee.js jainprabuddhmanch@gmail.com
 *   node adminPanel/scripts/seedTrustee.js 9876543210
 */

require("dotenv").config();
const mongoose = require("mongoose");
const AdminUser = require("../model/adminUserModel");
const User = require("../../model/UserRegistrationModels/userModel");

const input = process.argv[2];

(async () => {
  try {
    if (!input) {
      console.error("\n❌ Email ya phone number do.\n");
      console.error("   node adminPanel/scripts/seedTrustee.js <email-or-phone>\n");
      process.exit(1);
    }

    const uri = process.env.MONGODB_URL;
    if (!uri) {
      console.error("❌ .env me MONGODB_URL nahi mila");
      process.exit(1);
    }

    await mongoose.connect(uri);
    console.log("✅ MongoDB connected");

    // Match on email or on the last 10 digits of the phone number
    const digits = String(input).replace(/\D/g, "");
    const last10 = digits.slice(-10);

    const query = input.includes("@")
      ? { email: input.toLowerCase().trim() }
      : { phoneNumber: { $in: [last10, `+91${last10}`] } };

    const user = await User.findOne(query);

    if (!user) {
      console.error(`\n❌ Is ${input.includes("@") ? "email" : "number"} ka koi app user nahi mila.`);
      console.error("   Pehle app me account banao, phir ye script chalao.\n");
      process.exit(1);
    }

    const name =
      user.fullName ||
      `${user.firstName || ""} ${user.lastName || ""}`.trim() ||
      "User";

    const existing = await AdminUser.findOne({ user: user._id });
    if (existing) {
      console.log(`\nℹ️  ${name} ke paas pehle se admin access hai (${existing.role})\n`);
      process.exit(0);
    }

    const trustee = await AdminUser.create({
      user: user._id,
      role: "trustee",
      designation: "Trustee",
    });

    console.log("\n✅ Trustee ban gaya!");
    console.log("   Naam  :", name);
    console.log("   Email :", user.email || "—");
    console.log("   Phone :", user.phoneNumber || "—");
    console.log("\n👉 Ab wo app me normal login kare. Sidebar me");
    console.log('   "Switch to Admin Panel" ka button aa jayega.\n');

    process.exit(0);
  } catch (err) {
    console.error("❌ Error:", err.message);
    process.exit(1);
  }
})();