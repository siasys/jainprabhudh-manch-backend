const crypto = require("crypto");
const User = require("../../model/UserRegistrationModels/userModel");
const JainAadharApplication = require("../../model/UserRegistrationModels/jainAadharModel");
const ScreenTime = require("../../model/UserRegistrationModels/screenTimeModel");
const Block = require("../../model/Block User/Block");
const MobileOtpVerification = require("../../model/UserRegistrationModels/MobileOtpVerification");
const asyncHandler = require("express-async-handler");
const { body, validationResult } = require("express-validator");
const rateLimit = require("express-rate-limit");
const dotenv = require("dotenv");
dotenv.config();
const { userValidation } = require("../../validators/validations");
const { errorResponse, successResponse } = require("../../utils/apiResponse");
const { generateToken } = require("../../helpers/authHelpers");
const {
  sendVerificationEmail,
  sendPasswordResetEmail,
} = require("../../services/nodemailerEmailService");
const { convertS3UrlToCDN } = require("../../utils/s3Utils");
// User text goes into regexes below: escape it so "(", "[", "+" or "*" can't
// crash the query (500) or match everything.
const { escapeRegex } = require("../../utils/searchQuery");
const {
  isPasswordMatched,
  validatePassword,
  getPasswordErrors,
} = require("../../helpers/userHelpers");
const stateCityData = require("./stateCityData");
const EmailVerification = require("../../model/UserRegistrationModels/EmailVerification");
const { sendVerificationSms } = require("../../services/smsHelper");
const { sendVerificationWhatsApp } = require("../../services/Whatsapphelper"); // ✅ NEW: WhatsApp helper
const { s3Client, DeleteObjectCommand } = require("../../config/s3Config");
const mongoose = require("mongoose");
const { processUserLocation } = require("../../helpers/locationHelper");
const {
  normalizeUsername,
  validateUsername,
  baseFromName,
  generateUniqueUsername,
} = require("../../utils/username");
// const authLimiter = rateLimit({
//     windowMs: 15 * 60 * 1000, // 15 minutes
//     max: 5,
//     message: { error: 'Too many login attempts. Please try again later.' }
// });

// Generate a random 6-digit code
const generateVerificationCode = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

// Function to generate fullName dynamically
function generateFullName(firstName, lastName) {
  if (!firstName && !lastName) {
    return "";
  }

  if (!firstName) firstName = "";
  if (!lastName) lastName = "";
  if (lastName.toLowerCase() === "jain") {
    return `${firstName} ${lastName}`.trim();
  } else if (lastName) {
    return `${firstName} Jain (${lastName})`.trim();
  } else {
    return `${firstName} Jain`.trim();
  }
}
const registerUser = asyncHandler(async (req, res) => {
  const {
    firstName,
    lastName,
    phoneNumber,
    email,
    password,
    birthDate,
    accountType,
    location,
  } = req.body;

  if (!phoneNumber && !email) {
    return errorResponse(res, "Phone number or email is required", 400);
  }

  const fullName = generateFullName(firstName, lastName);

  // Check duplicates
  if (phoneNumber) {
    const existingPhoneUser = await User.findOne({ phoneNumber });
    if (existingPhoneUser) {
      return errorResponse(
        res,
        "User with this phone number already exists",
        400,
      );
    }
  }

  // ✅ Only check email if it's not empty
  if (email && email?.trim()) {
    const existingEmailUser = await User.findOne({ email });
    if (existingEmailUser) {
      return errorResponse(res, "User with this email already exists", 400);
    }
  }

  // Save in OTP/email-verification collection
  const verificationCode = generateVerificationCode();
  const codeExpiry = new Date(Date.now() + 5 * 60 * 1000);

  let tempData = {
    firstName: firstName || "",
    lastName: lastName || "",
    fullName: fullName || "",
    phoneNumber,
    email,
    password,
    birthDate,
    accountType,
    location: location || {},
  };

  if (phoneNumber) {
    await MobileOtpVerification.create({
      phoneNumber,
      code: verificationCode,
      expiresAt: codeExpiry,
      isVerified: false,
      tempUserData: tempData,
    });

    await sendVerificationSms(phoneNumber, verificationCode, firstName);
    return successResponse(
      res,
      {},
      "Verification OTP sent on mobile. Please verify.",
    );
  }

  if (email) {
    await EmailVerification.create({
      email,
      code: verificationCode,
      expiresAt: codeExpiry,
      isVerified: false,
      tempUserData: tempData,
    });

    await sendVerificationEmail(email, firstName, verificationCode);
    return successResponse(
      res,
      {},
      "Verification OTP sent on email. Please verify.",
    );
  }
});
const verifyRegisterOtp = asyncHandler(async (req, res) => {
  const { phoneNumber, email, otp } = req.body;

  if (!phoneNumber && !email) {
    return errorResponse(res, "Phone number or email is required", 400);
  }

  if (!otp) {
    return errorResponse(res, "OTP is required", 400);
  }

  // ✅ Mobile OTP Verify
  if (phoneNumber) {
    const otpRecord = await MobileOtpVerification.findOne({ phoneNumber }).sort(
      { createdAt: -1 },
    );

    if (!otpRecord) {
      return errorResponse(res, "OTP not found, please request again", 404);
    }

    if (otpRecord.isVerified) {
      return errorResponse(res, "OTP already verified", 400);
    }

    if (otpRecord.expiresAt < Date.now()) {
      return errorResponse(res, "OTP expired, please request again", 400);
    }

    if (otpRecord.code !== otp) {
      return errorResponse(res, "Invalid OTP", 400);
    }

    // ✅ Mark OTP verified
    otpRecord.isVerified = true;
    await otpRecord.save();

    // ✅ Create final user with phone verified flag
    const newUser = await User.create({
      ...otpRecord.tempUserData,
      isPhoneVerified: true,
    });

    return successResponse(
      res,
      newUser,
      "Phone OTP verified successfully, user created.",
    );
  }

  // ✅ Email OTP Verify
  if (email) {
    const otpRecord = await EmailVerification.findOne({ email }).sort({
      createdAt: -1,
    });

    if (!otpRecord) {
      return errorResponse(res, "OTP not found, please request again", 404);
    }

    if (otpRecord.isVerified) {
      return errorResponse(res, "OTP already verified", 400);
    }

    if (otpRecord.expiresAt < Date.now()) {
      return errorResponse(res, "OTP expired, please request again", 400);
    }

    if (otpRecord.code !== otp) {
      return errorResponse(res, "Invalid OTP", 400);
    }

    // ✅ Mark OTP verified
    otpRecord.isVerified = true;
    await otpRecord.save();

    // ✅ Create final user with email verified flag
    const newUser = await User.create({
      ...otpRecord.tempUserData,
      isEmailVerified: true,
    });

    return successResponse(
      res,
      newUser,
      "Email OTP verified successfully, user created.",
    );
  }
});

// const registerFinalUser = asyncHandler(async (req, res) => {
//   let { userData } = req.body;

//   if (!userData) {
//     return errorResponse(res, "User data is required", 400);
//   }

//   if (typeof userData === "string") {
//     userData = JSON.parse(userData);
//   }

//   const {
//     firstName,
//     lastName,
//     fullName,
//     birthDate,
//     email,
//     phoneNumber,
//     accountType,
//     sadhuName,
//     businessName,
//     businessDate,
//     shravakId,
//     password,
//     isEmailVerified = false,
//     isPhoneVerified = false,
//   } = userData;

//   // ✅ Duplicate check only for the field user is using
//   if (phoneNumber && (!email || email.trim() === "")) {
//     const existingPhoneUser = await User.findOne({ phoneNumber: String(phoneNumber) });
//     if (existingPhoneUser) {
//       return errorResponse(res, "User with this phone number already exists", 400);
//     }
//   }

//   if (email && (!phoneNumber || phoneNumber.trim() === "")) {
//     const existingEmailUser = await User.findOne({ email: email.toLowerCase() });
//     if (existingEmailUser) {
//       return errorResponse(res, "User with this email already exists", 400);
//     }
//   }

//   //Create user object based on accountType
//   let newUserData = {
//     email: email?.trim() || undefined,
//     phoneNumber: phoneNumber?.trim() || undefined,
//     accountType,
//     isEmailVerified,
//     isPhoneVerified,
//     password
//   };

//   if (accountType === "business") {
//     newUserData.businessName = businessName?.trim() || "";
//     newUserData.businessDate = businessDate || "";
//     newUserData.shravakId = shravakId || "";
//   }
//   else if (accountType === "sadhu") {
//     newUserData.sadhuName = sadhuName?.trim() || "";
//     newUserData.shravakId = shravakId || "";
//   }
//  else {
//   // 👤 Regular User Registration
//   newUserData.firstName = firstName?.trim() || "";
//   newUserData.lastName = lastName?.trim() || "";
//   newUserData.fullName = fullName?.trim() || "";

//   // BirthDate optional — only add if provided
//   if (birthDate) {
//     newUserData.birthDate = birthDate;
//   }
// }

//   // ✅ Create user in DB
//   const newUser = await User.create(newUserData);

//   // ✅ Generate token
//   const token = generateToken(newUser);
//   newUser.token = token;
//   await newUser.save();

//   // ✅ Prepare response
//   const userResponse = newUser.toObject();
//   delete userResponse.password;
//   delete userResponse.__v;

//   return successResponse(
//     res,
//     { newUser: userResponse, token },
//     "User registered successfully."
//   );
// });

// New register without number and email check
const registerFinalUser = asyncHandler(async (req, res) => {
  let { userData } = req.body;

  if (!userData) {
    return errorResponse(res, "User data is required", 400);
  }

  if (typeof userData === "string") {
    userData = JSON.parse(userData);
  }

  const {
    firstName,
    lastName,
    fullName,
    birthDate,
    email,
    phoneNumber,
    accountType,
    sadhuName,
    businessName,
    businessDate,
    tirthName,
    shravakId,
    password,
    isEmailVerified = false,
    isPhoneVerified = false,
    country,
    username: requestedUsername,
  } = userData;

  // ✅ NEW (2.2.0, item 38): optional username at signup. If not sent, the
  // user model creates one from the name (rajjain, rajjain2, ...).
  let signupUsername;
  if (requestedUsername !== undefined && requestedUsername !== null && String(requestedUsername).trim() !== "") {
    const check = validateUsername(requestedUsername);
    if (!check.valid) {
      return errorResponse(res, check.reason, 400);
    }
    if (await User.exists({ username: check.username })) {
      return errorResponse(res, "This username is already taken", 400);
    }
    signupUsername = check.username;
  }

  // Reject impossible or future business incorporation dates ("D Month YYYY")
  if (accountType === "business" && businessDate) {
    const MONTHS = ["january", "february", "march", "april", "may", "june", "july",
      "august", "september", "october", "november", "december"];
    const [d, m, y] = String(businessDate).trim().split(/\s+/);
    const day = Number(d);
    const monthIdx = MONTHS.indexOf(String(m || "").toLowerCase());
    const year = Number(y);
    let valid;
    if (monthIdx !== -1) {
      // Web format: strict calendar check (catches 31 February etc.)
      const date = new Date(year, monthIdx, day);
      valid =
        Number.isInteger(day) && Number.isInteger(year) &&
        date.getFullYear() === year && date.getMonth() === monthIdx &&
        date.getDate() === day && date <= new Date();
    } else {
      // Other clients (e.g. ISO strings from the app): must parse and not be in the future
      const date = new Date(businessDate);
      valid = !Number.isNaN(date.getTime()) && date <= new Date();
    }
    if (!valid) {
      return errorResponse(res, "Invalid business incorporation date", 400);
    }
  }

  // Duplicate check only against accountType "user"
  if (accountType === "user") {
    const orConditions = [];

    if (phoneNumber?.trim()) {
      orConditions.push({
        phoneNumber: phoneNumber.trim(),
        accountType: "user",
      });
    }

    // ✅ Only check email if it's not empty
    if (email && email?.trim()) {
      // Schema email ko lowercase me save karta hai, isliye check bhi lowercase me
      orConditions.push({
        email: email.trim().toLowerCase(),
        accountType: "user",
      });
    }

    if (orConditions.length > 0) {
      const existingUser = await User.findOne({ $or: orConditions });

      if (existingUser) {
        const isPhoneDuplicate =
          phoneNumber?.trim() &&
          existingUser.phoneNumber === phoneNumber.trim();

        const isEmailDuplicate =
          email?.trim() && existingUser.email === email.trim().toLowerCase();

        if (isPhoneDuplicate) {
          return errorResponse(
            res,
            "This phone number is already registered, please login.",
            409,
          );
        }

        if (isEmailDuplicate) {
          return errorResponse(
            res,
            "This email is already registered, please login.",
            409,
          );
        }
      }
    }
  }

  // Prepare user object
  let newUserData = {
    email: email?.trim() || undefined,
    phoneNumber: phoneNumber?.trim() || undefined,
    accountType,
    isEmailVerified,
    isPhoneVerified,
    password,
  };

  if (accountType === "business") {
    newUserData.businessName = businessName?.trim() || "";
    newUserData.businessDate = businessDate || "";
    newUserData.shravakId = shravakId || "";
  } else if (accountType === "sadhu") {
    newUserData.sadhuName = sadhuName?.trim() || "";
    newUserData.shravakId = shravakId || "";
  } else if (accountType === "tirth") {
    newUserData.tirthName = tirthName?.trim() || "";
    newUserData.shravakId = shravakId || "";
  } else {
    newUserData.firstName = firstName?.trim() || "";
    newUserData.lastName = lastName?.trim() || "";
    newUserData.fullName = fullName?.trim() || "";
    if (birthDate) {
      newUserData.birthDate = birthDate;
    }
  }
  if (country) {
    newUserData.location = { country };
  }
  if (signupUsername) {
    newUserData.username = signupUsername;
  }

  // DB me koi purana unique index (jaise email_1) bacha ho to raw Mongo error
  // seedha app ke popup me chala jata tha. Ab friendly message jayega.
  let newUser;
  try {
    newUser = await User.create(newUserData);
  } catch (err) {
    if (err && err.code === 11000) {
      const dupField = Object.keys(err.keyPattern || err.keyValue || {})[0];
      console.error(
        `[registerFinalUser] E11000 on "${dupField}" for accountType "${accountType}". ` +
          `Check db.users.getIndexes() for a leftover unique index.`,
      );
      if (dupField === "username") {
        return errorResponse(
          res,
          "This username is already taken, please choose another.",
          409,
        );
      }
      return errorResponse(
        res,
        dupField === "phoneNumber"
          ? "This mobile number is already registered for this account type."
          : "This email is already registered for this account type.",
        409,
      );
    }
    throw err;
  }

  const token = generateToken(newUser);
  newUser.token = token;
  await newUser.save();

  const userResponse = newUser.toObject();
  delete userResponse.password;
  delete userResponse.__v;

  return successResponse(
    res,
    { newUser: userResponse, token },
    "User registered successfully.",
  );
});

// Register new user with enhanced security
// const registerUser = asyncHandler(async (req, res) => {
//   const { firstName, lastName, phoneNumber, email, password, birthDate, gender, location } = req.body;

//   // Generate fullName
//   const fullName = generateFullName(firstName, lastName);

//   // Check if phone number already exists
//   const existingPhoneUser = await User.findOne({ phoneNumber });
//   if (existingPhoneUser) {
//     return errorResponse(res, 'User with this phone number already exists', 400);
//   }

//   // If old OTP exists, delete it
//   let pending = await MobileOtpVerification.findOne({ phoneNumber });
//   if (pending && pending.isVerified === false) {
//     await MobileOtpVerification.deleteOne({ phoneNumber });
//   }

//   // Generate OTP
//   const verificationCode = generateVerificationCode();
//   const codeExpiry = new Date(Date.now() + 5 * 60 * 1000); // 5 min expiry

//   // Save in DB
//   await MobileOtpVerification.create({
//     phoneNumber,
//     code: verificationCode,
//     expiresAt: codeExpiry,
//     isVerified: false,
//     tempUserData: {
//       firstName,
//       lastName,
//       fullName,
//       phoneNumber,
//       email,
//       password,
//       birthDate,
//       gender,
//       location
//     }
//   });

//   // Send SMS
//   try {
//     await sendVerificationSms(phoneNumber, verificationCode, firstName);
//     return successResponse(res, {}, 'Verification OTP sent on mobile. Please verify.');
//   } catch (error) {
//     console.error('SMS send error:', error);
//     return errorResponse(res, 'Failed to send verification OTP', 500);
//   }
// });

// Register woith mobile new modal
const sendOtp = asyncHandler(async (req, res) => {
  const { phoneNumber, email, country = "India" } = req.body; // ✅ NEW: Country parameter add किया

  if (!phoneNumber && !email) {
    return errorResponse(res, "Phone number or email is required", 400);
  }

  // ✅ ───────── NEW BLOCK START ─────────
  // Signup screen (MobileNumber.jsx) `checkExisting: true` bhejti hai.
  // Login / resend / add-another-account ye flag nahi bhejte, isliye
  // unke liye behaviour bilkul pehle jaisa hi rahega.
  if (req.body?.checkExisting === true) {
    // DUPLICATE KA NIYAM accountType PAR TIKA HAI — registerFinalUser neeche
    // theek yahi niyam lagata hai, aur dono ka ek jaisa hona zaroori hai.
    // Warna user yahan ruk jata hai jabki account banne me koi rukawat nahi
    // thi — wahi ho raha tha, kyunki yeh check accountType dekhta hi nahi tha.
    //
    //   accountType "user"  → ek number/email par SIRF EK personal account.
    //   business/sadhu/tirth → usi type ka account pehle se ho tabhi rok.
    //
    // Yani ek vyakti apne personal account wale number se apna vyapar, sadhu
    // ya tirth account bana sakta hai — aksar wahi vyakti dono chalata hai.
    const accountType = String(req.body?.accountType || "user").trim();

    const orQuery = [];
    if (phoneNumber) {
      orQuery.push({ phoneNumber: String(phoneNumber).trim(), accountType });
    }
    if (email) {
      orQuery.push({ email: String(email).trim().toLowerCase(), accountType });
    }

    if (orQuery.length > 0) {
      const alreadyRegistered = await User.findOne({ $or: orQuery })
        .select("_id phoneNumber email accountType")
        .lean();

      if (alreadyRegistered) {
        // 409 + userExists flag — frontend isi se login notice dikhata hai
        return res.status(409).json({
          success: false,
          userExists: true,
          accountType,
          message: phoneNumber
            ? "This mobile number is already registered. Please login."
            : "This email is already registered. Please login.",
        });
      }
    }
  }
  // ✅ ───────── NEW BLOCK END ─────────

  // 📱 Phone number case
  if (phoneNumber) {
    // const existingUser = await User.findOne({ phoneNumber: String(phoneNumber) });
    // if (existingUser) {
    //   return errorResponse(res, "User with this phone number already exists", 400);
    // }

    await MobileOtpVerification.deleteMany({ phoneNumber, isVerified: false });

    const verificationCode = generateVerificationCode();
    const codeExpiry = new Date(Date.now() + 5 * 60 * 1000);

    await MobileOtpVerification.create({
      phoneNumber,
      code: verificationCode,
      expiresAt: codeExpiry,
      isVerified: false,
    });

    // ✅ NEW: Country के हिसाब से SMS या WhatsApp भेजो
    const isIndiaUser = country.toLowerCase() === "india";

    if (isIndiaUser) {
      // 📱 SMS भेजो (India के लिए)
      console.log(`[OTP] Sending SMS to India: ${phoneNumber}`);
      const smsResult = await sendVerificationSms(
        phoneNumber,
        verificationCode,
      );
      console.log(`[OTP] SMS Result:`, smsResult);
      return successResponse(res, {}, "Verification OTP sent via SMS 📱");
    } else {
      // 💬 WhatsApp भेजो (International के लिए)
      console.log(`[OTP] Sending WhatsApp to ${country}: ${phoneNumber}`);
      const whatsappResult = await sendVerificationWhatsApp(
        phoneNumber,
        verificationCode,
        req.body.firstName,
        country, // ✅ Pass country for correct formatting
      );
      console.log(`[OTP] WhatsApp Result:`, whatsappResult);

      if (whatsappResult.statusCode === 0 || whatsappResult.success) {
        return successResponse(
          res,
          {},
          `Verification OTP sent via WhatsApp for ${country} 💬`,
        );
      } else {
        return errorResponse(
          res,
          whatsappResult.message || "Failed to send OTP",
          400,
        );
      }
    }
  }

  // 📧 Email case
  if (email) {
    // const existingUser = await User.findOne({ email: email.toLowerCase() });
    // if (existingUser) {
    //   return errorResponse(res, "User with this email already exists", 400);
    // }

    await EmailVerification.deleteMany({ email, isVerified: false });

    const verificationCode = generateVerificationCode();
    const codeExpiry = new Date(Date.now() + 5 * 60 * 1000);

    try {
      await EmailVerification.create({
        email,
        code: verificationCode,
        expiresAt: codeExpiry,
        isVerified: false,
      });

      await sendVerificationEmail(email, "User", verificationCode);
      return successResponse(res, {}, "Verification OTP sent on email 📧");
    } catch (err) {
      if (err.code === 11000) {
        // ✅ FIX: EmailVerification collection me email UNIQUE hai. Pichle signup ka
        // VERIFIED OTP record reh jata hai (upar sirf isVerified:false delete hote hain),
        // isliye usi email se business / sadhu / tirth account banate waqt yahan
        // E11000 aata tha aur "User with this email already exists" dikhta tha.
        // Yeh sirf OTP ka record hai, account nahi — purana hatao, naya banao.
        // Ek email par ek hi personal account wala niyam registerFinalUser me
        // pehle jaisa hi laga hai (accountType "user" par).
        let recreated = false;
        try {
          await EmailVerification.deleteMany({
            email: { $in: [email, String(email).trim().toLowerCase()] },
          });
          await EmailVerification.create({
            email,
            code: verificationCode,
            expiresAt: codeExpiry,
            isVerified: false,
          });
          recreated = true;
        } catch (retryErr) {
          console.error("Email OTP retry error:", retryErr);
        }

        if (!recreated) {
          return errorResponse(res, "User with this email already exists", 400);
        }

        try {
          await sendVerificationEmail(email, "User", verificationCode);
          return successResponse(res, {}, "Verification OTP sent on email 📧");
        } catch (sendErr) {
          console.error("Email OTP send error:", sendErr);
          return errorResponse(
            res,
            "Something went wrong while sending OTP",
            500,
          );
        }
      }
      console.error("Email OTP error:", err);
      return errorResponse(res, "Something went wrong while sending OTP", 500);
    }
  }
});
// Resend OTP (for phone or email)
// Resend OTP (for phone or email)
const resendOtp = asyncHandler(async (req, res) => {
  const { phoneNumber, email, country = "India" } = req.body; // ✅ Add country parameter

  if (!phoneNumber && !email) {
    return errorResponse(res, "Phone number or email is required", 400);
  }

  // 📱 Phone number case
  if (phoneNumber) {
    const existingOtp = await MobileOtpVerification.findOne({ phoneNumber });

    if (!existingOtp) {
      return errorResponse(
        res,
        "No OTP request found for this phone number",
        404,
      );
    }

    // Purana OTP delete
    await MobileOtpVerification.deleteMany({ phoneNumber });

    const verificationCode = generateVerificationCode();
    const codeExpiry = new Date(Date.now() + 5 * 60 * 1000);

    await MobileOtpVerification.create({
      phoneNumber,
      code: verificationCode,
      expiresAt: codeExpiry,
      isVerified: false,
    });

    // ✅ NEW: Country के हिसाब से SMS या WhatsApp भेजो (जैसे sendOtp में)
    const isIndiaUser = country.toLowerCase() === "india";

    if (isIndiaUser) {
      // 📱 SMS भेजो (India के लिए)
      console.log(`[Resend OTP] Sending SMS to India: ${phoneNumber}`);
      await sendVerificationSms(phoneNumber, verificationCode);
      return successResponse(res, {}, "OTP resent via SMS 📱");
    } else {
      // 💬 WhatsApp भेजो (International के लिए)
      console.log(
        `[Resend OTP] Sending WhatsApp to ${country}: ${phoneNumber}`,
      );
      const whatsappResult = await sendVerificationWhatsApp(
        phoneNumber,
        verificationCode,
        req.body.firstName || "User",
        country, // ✅ Pass country for correct formatting
      );

      if (whatsappResult.statusCode === 0 || whatsappResult.success) {
        return successResponse(
          res,
          {},
          `OTP resent via WhatsApp for ${country} 💬`,
        );
      } else {
        return errorResponse(
          res,
          whatsappResult.message || "Failed to send WhatsApp OTP",
          500,
        );
      }
    }
  }

  // Email case
  if (email) {
    const existingOtp = await EmailVerification.findOne({
      email: email.toLowerCase(),
    });

    if (!existingOtp) {
      return errorResponse(res, "No OTP request found for this email", 404);
    }

    // Purana OTP delete
    await EmailVerification.deleteMany({ email });

    const verificationCode = generateVerificationCode();
    const codeExpiry = new Date(Date.now() + 5 * 60 * 1000);

    try {
      await EmailVerification.create({
        email: email.toLowerCase(),
        code: verificationCode,
        expiresAt: codeExpiry,
        isVerified: false,
      });

      await sendVerificationEmail(email, "User", verificationCode);
      return successResponse(res, {}, "OTP resent on email 📧");
    } catch (err) {
      console.error("Email OTP resend error:", err);
      return errorResponse(
        res,
        "Something went wrong while resending OTP",
        500,
      );
    }
  }
});

const verifyOtpMobileEmail = asyncHandler(async (req, res) => {
  const { phoneNumber, email, otp } = req.body;

  let record;

  if (phoneNumber) {
    // ✅ Get OTP by phone
    record = await MobileOtpVerification.findOne({ phoneNumber }).sort({
      createdAt: -1,
    });
    if (!record)
      return errorResponse(res, "No OTP request found for this number", 400);
  } else if (email) {
    // ✅ Get OTP by email
    record = await EmailVerification.findOne({ email }).sort({ createdAt: -1 });
    if (!record)
      return errorResponse(res, "No OTP request found for this email", 400);
  } else {
    return errorResponse(res, "Phone number or email is required", 400);
  }

  // ✅ Already verified
  if (record.isVerified === true)
    return errorResponse(res, "Already verified", 400);

  // ✅ Expired
  if (record.expiresAt < new Date())
    return errorResponse(res, "OTP expired", 400);

  // ✅ Wrong OTP
  if (record.code !== otp) return errorResponse(res, "Invalid OTP", 400);

  // ✅ Mark OTP as verified
  record.isVerified = true;
  await record.save();

  // ✅ Respond back (User creation ab alag API me hoga)
  if (phoneNumber) {
    return successResponse(
      res,
      { phoneNumber },
      "Phone number verified successfully ✅",
    );
  }

  if (email) {
    return successResponse(res, { email }, "Email verified successfully ✅");
  }
});

const verifyOtp = asyncHandler(async (req, res) => {
  const { phoneNumber, otp } = req.body;
  //  Fetch latest OTP request for this number
  const record = await MobileOtpVerification.findOne({ phoneNumber }).sort({
    createdAt: -1,
  });
  if (!record)
    return errorResponse(res, "No OTP request found for this number", 400);

  // ✅ Strict boolean check
  if (record.isVerified === true)
    return errorResponse(res, "Already verified", 400);

  if (record.expiresAt < new Date())
    return errorResponse(res, "OTP expired", 400);

  if (record.code !== otp) return errorResponse(res, "Invalid OTP", 400);

  // ✅ Mark OTP as verified
  record.isVerified = true;
  await record.save();

  // ✅ Create user and mark phone as verified
  const {
    firstName,
    lastName,
    phoneNumber: phone,
    email,
    password,
    birthDate,
    gender,
    location,
  } = record.tempUserData;

  const newUser = await User.create({
    firstName,
    lastName,
    fullName: generateFullName(firstName, lastName),
    phoneNumber: phone,
    email,
    password,
    birthDate,
    gender,
    location,
    isPhoneVerified: true,
    isEmailVerified: true,
  });

  const token = generateToken(newUser._id);

  return successResponse(
    res,
    { user: newUser, token },
    "User registered successfully",
  );
});

const sendVerificationCode = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return errorResponse(res, "Email is required", 400);
  }

  const user = await User.findOne({ email });

  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  if (user.isEmailVerified) {
    return errorResponse(res, "Email is already verified", 400);
  }

  // Generate new verification code
  const verificationCode = generateVerificationCode();
  const codeExpiry = new Date();
  codeExpiry.setMinutes(codeExpiry.getMinutes() + 30);

  // Save code in user record
  user.verificationCode = {
    code: verificationCode,
    expiresAt: codeExpiry,
  };
  await user.save();

  try {
    await sendVerificationEmail(email, user.firstName, verificationCode);
    return successResponse(res, {}, "Verification code sent to your email");
  } catch (error) {
    console.error("Error sending verification email:", error);
    return errorResponse(res, "Failed to send verification email", 500);
  }
});
const verifyEmails = asyncHandler(async (req, res) => {
  const { email, code } = req.body;

  const record = await EmailVerification.findOne({ email });
  if (!record) return errorResponse(res, "No pending verification found", 404);

  if (record.isVerified)
    return errorResponse(res, "Email already verified", 400);

  if (record.code !== code)
    return errorResponse(res, "Invalid verification code", 400);

  if (new Date() > record.expiresAt) {
    return errorResponse(res, "Verification code expired", 400);
  }

  // Mark verified
  record.isVerified = true;
  await record.save();

  // Create user in main User collection
  const {
    firstName,
    lastName,
    phoneNumber,
    password,
    birthDate,
    gender,
    location,
  } = record.tempUserData;
  const fullName =
    lastName.toLowerCase() === "jain"
      ? `${firstName} Jain`
      : `${firstName} Jain (${lastName})`;

  const newUser = await User.create({
    firstName,
    lastName,
    fullName,
    phoneNumber,
    email,
    password,
    birthDate,
    gender,
    location: {
      country: "India",
      state: location.state,
      district: location.district,
      city: location.city,
    },
    isEmailVerified: true,
    lastLogin: new Date(),
    accountStatus: "active",
    registrationStep: "initial",
  });

  const token = generateToken(newUser);
  newUser.token = token;
  await newUser.save();

  const userResponse = newUser.toObject();
  delete userResponse.password;
  delete userResponse.__v;

  return successResponse(
    res,
    { user: userResponse, token },
    "Email verified and user created",
  );
});

// Verify email with verification code
const verifyEmail = asyncHandler(async (req, res) => {
  const { email, code } = req.body;

  if (!email || !code) {
    return errorResponse(res, "Email and verification code are required", 400);
  }

  const user = await User.findOne({ email });

  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  if (user.isEmailVerified) {
    return errorResponse(res, "Email is already verified", 400);
  }

  if (!user.verificationCode || !user.verificationCode.code) {
    return errorResponse(
      res,
      "Verification code not found. Please request a new one.",
      400,
    );
  }

  if (new Date() > user.verificationCode.expiresAt) {
    return errorResponse(
      res,
      "Verification code has expired. Please request a new one.",
      400,
    );
  }

  if (user.verificationCode.code !== code) {
    return errorResponse(res, "Invalid verification code", 400);
  }

  // Mark email as verified and clear verification code
  user.isEmailVerified = true;
  user.verificationCode = undefined;
  user.registrationStep = "initial";

  const token = generateToken(user);
  // console.log(token)
  user.token = token;
  await user.save();

  const userResponse = user.toObject();
  userResponse.id = user._id;
  delete userResponse.password;
  delete userResponse.__v;

  return successResponse(
    res,
    {
      user: userResponse,
      token,
      nextStep: "Profile Picture",
    },
    "Email verified successfully",
    200,
  );
});
// Send OTP to new email for email change
const sendChangeEmailOtp = asyncHandler(async (req, res) => {
  const { newEmail } = req.body;

  if (!newEmail) {
    return errorResponse(res, "New email is required", 400);
  }

  // Check if email already exists
  const existingUser = await User.findOne({ email: newEmail });
  if (existingUser) {
    return errorResponse(res, "Email already in use", 400);
  }

  const user = await User.findById(req.user._id);
  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  // Generate 6-digit OTP
  const code = crypto.randomInt(100000, 1000000).toString();

  user.tempEmailChange = {
    email: newEmail,
    code,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 min
  };

  await user.save();

  try {
    // ✅ Send formatted verification email
    await sendVerificationEmail(newEmail, user.firstName, code);

    return successResponse(res, {}, "OTP sent to new email address");
  } catch (error) {
    console.error("Error sending verification email:", error);
    return errorResponse(res, "Failed to send verification email", 500);
  }
});

const verifyChangeEmail = asyncHandler(async (req, res) => {
  const { code } = req.body;

  if (!code) {
    return errorResponse(res, "Verification code is required", 400);
  }

  const user = await User.findById(req.user._id);
  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  const temp = user.tempEmailChange;

  if (!temp || !temp.email || !temp.code) {
    return errorResponse(res, "No email change request found", 400);
  }

  if (new Date() > temp.expiresAt) {
    return errorResponse(res, "Verification code expired", 400);
  }

  if (temp.code !== code) {
    return errorResponse(res, "Invalid verification code", 400);
  }

  // Update email and clear temp request
  user.email = temp.email;
  user.tempEmailChange = undefined; // clear temp data
  user.isEmailVerified = true;

  await user.save();

  return successResponse(res, null, "Email updated and verified successfully");
});

const sendChangePhoneOtp = asyncHandler(async (req, res) => {
  const { newPhoneNumber } = req.body;

  if (!newPhoneNumber) {
    return errorResponse(res, "New mobile number is required", 400);
  }

  // Check if phone number already exists
  const existingUser = await User.findOne({ phoneNumber: newPhoneNumber });
  if (existingUser) {
    return errorResponse(res, "Mobile number already in use", 400);
  }

  const user = await User.findById(req.user._id);
  if (!user) return errorResponse(res, "User not found", 404);

  // Generate 6-digit OTP
  const code = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 mins

  user.tempPhoneChange = {
    phoneNumber: newPhoneNumber,
    code,
    expiresAt,
  };

  await user.save();

  try {
    // Send OTP via SMS
    await sendVerificationSms(newPhoneNumber, code, user.firstName);

    return successResponse(res, {}, "OTP sent to new mobile number");
  } catch (error) {
    console.error("Error sending verification SMS:", error);
    return errorResponse(res, "Failed to send OTP", 500);
  }
});

const verifyChangePhone = asyncHandler(async (req, res) => {
  const { code } = req.body;

  if (!code) return errorResponse(res, "Verification code is required", 400);

  const user = await User.findById(req.user._id);
  if (!user) return errorResponse(res, "User not found", 404);

  const temp = user.tempPhoneChange;

  if (!temp || !temp.phoneNumber || !temp.code) {
    return errorResponse(res, "No phone change request found", 400);
  }

  if (new Date() > temp.expiresAt) {
    return errorResponse(res, "Verification code expired", 400);
  }

  if (temp.code !== code) {
    return errorResponse(res, "Invalid verification code", 400);
  }

  // Update phone number
  user.phoneNumber = temp.phoneNumber;
  user.tempPhoneChange = undefined;

  // Mark phone verified; consider either email or phone verification sufficient
  if (!user.isPhoneVerified) user.isPhoneVerified = true;
  if (!user.isEmailVerified) user.isEmailVerified = true; // optional, depends on your logic

  await user.save();

  return successResponse(
    res,
    null,
    "Mobile number updated and verified successfully",
  );
});
// Resend verification code
const resendVerificationCode = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return errorResponse(res, "Email is required", 400);
  }

  const user = await User.findOne({ email });

  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  if (user.isEmailVerified) {
    return errorResponse(res, "Email is already verified", 400);
  }

  // Generate new verification code
  const verificationCode = generateVerificationCode();
  const codeExpiry = new Date();
  codeExpiry.setMinutes(codeExpiry.getMinutes() + 30); // Code expires in 30 minutes

  user.verificationCode = {
    code: verificationCode,
    expiresAt: codeExpiry,
  };
  await user.save();

  // Send verification email
  try {
    await sendVerificationEmail(email, user.firstName, verificationCode);
  } catch (error) {
    return errorResponse(res, "Failed to send verification email", 500);
  }

  return successResponse(res, {}, "Verification code resent successfully", 200);
});
// ─────────────────────────────────────────────────────────────
// MOBILE PASSWORD RESET — ek number par kai account (user/business/sadhu/tirth)
//
// Flow:
//  1. POST user/password-reset         { phoneNumber, countryCode? }
//     -> us number ke SAARE accounts par same OTP save, ek hi baar bheja jata hai
//  2. POST user/verify-reset-password  { phoneNumber, countryCode?, code }
//     -> OTP sahi ho to accounts ki list (id, name, accountType, emailHint)
//  3. POST user/verify-reset-password  { phoneNumber, countryCode?, code, accountId, newPassword }
//     -> sirf chune gaye account ka password badalta hai, OTP sab accounts se hat jata hai
//
// Purana app (step 3 bina accountId) bhi chalta rahega — personal account reset hota hai.
// ─────────────────────────────────────────────────────────────
const RESET_CODE_TTL_MIN = 30;
const RESET_MAX_ATTEMPTS = 5;

// Ek hi number DB me alag format me ho sakta hai:
// "9876543210", "+919876543210", Australia ka "412345678", "+14155551234"
const resetPhoneCandidates = (raw, countryCode) => {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return [];
  const last10 = digits.slice(-10);
  const list = [digits, `+${digits}`, last10, `+91${last10}`];
  const ccDigits = String(countryCode || "").replace(/\D/g, "");
  if (ccDigits) list.push(`+${ccDigits}${digits}`, `${ccDigits}${digits}`);
  return [...new Set(list)];
};

const isIndiaAccount = (u) =>
  String(u?.location?.country || "India").toLowerCase() === "india";

// countryCode aaya ho (naya web) to us region ke accounts hi; na aaye (purana app) to sab.
// Isse US ka 10 ank ka number kisi Indian account se galti se match nahi hota.
const findResetAccounts = async (phoneNumber, countryCode) => {
  const candidates = resetPhoneCandidates(phoneNumber, countryCode);
  if (!candidates.length) return [];

  const users = await User.find({
    phoneNumber: { $in: candidates },
    accountStatus: { $ne: "merged" },
  })
    .sort({ createdAt: 1 })
    .exec();

  const ccDigits = String(countryCode || "").replace(/\D/g, "");
  if (!ccDigits) return users;

  const wantIndia = ccDigits === "91";
  return users.filter((u) => isIndiaAccount(u) === wantIndia);
};

const RESET_ACCOUNT_LABEL = {
  user: "Personal",
  business: "Business",
  sadhu: "Sadhu",
  tirth: "Tirth",
};

const resetAccountName = (u) => {
  switch (u.accountType) {
    case "business":
      return u.businessName || "Business account";
    case "sadhu":
      return u.sadhuName || "Sadhu account";
    case "tirth":
      return u.tirthName || "Tirth account";
    default:
      return (
        u.fullName ||
        [u.firstName, u.lastName].filter(Boolean).join(" ") ||
        "Personal account"
      );
  }
};

const maskEmail = (email) => {
  if (!email || !String(email).includes("@")) return "";
  const [name, domain] = String(email).split("@");
  return `${name.slice(0, 2)}${"*".repeat(Math.max(name.length - 2, 2))}@${domain}`;
};

// Frontend ko sirf itna — password/OTP/token kuch nahi
const toResetAccount = (u) => {
  const type = u.accountType || "user";
  return {
    id: String(u._id),
    name: resetAccountName(u),
    accountType: type,
    accountLabel: RESET_ACCOUNT_LABEL[type] || type,
    emailHint: maskEmail(u.email),
    profilePicture: u.profilePicture
      ? convertS3UrlToCDN(u.profilePicture)
      : null,
  };
};

// Request password reset via mobile number
const requestPasswordResetMobile = asyncHandler(async (req, res) => {
  const { phoneNumber, countryCode } = req.body;

  if (!phoneNumber) {
    return errorResponse(res, "Mobile number is required", 400);
  }

  const accounts = await findResetAccounts(phoneNumber, countryCode);

  if (!accounts.length) {
    return errorResponse(res, "This mobile number is not registered", 404);
  }

  // NOTE: pehle yahan "please verify your mobile number" (403) tha jo
  // web par "verification" screen par bhejta tha — wo screen hai hi nahi.
  // Waise bhi OTP isi number par ja raha hai, to OTP sahi daalna hi
  // number ka verification hai (reset ke baad isPhoneVerified = true).

  const resetCode = generateVerificationCode();
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MIN * 60 * 1000);

  // OTP number ka hai, kisi ek account ka nahi — isliye sab accounts par same.
  // updateMany pre-save hook nahi chalata, password ko haath nahi lagta.
  await User.updateMany(
    { _id: { $in: accounts.map((u) => u._id) } },
    {
      $set: { resetPasswordCode: { code: resetCode, expiresAt, attempts: 0 } },
    },
  );

  // Bhejne ke liye personal account (warna pehla) — country aur number wahi se
  const primary =
    accounts.find((u) => (u.accountType || "user") === "user") || accounts[0];

  // KIS RAASTE SE BHEJNA HAI, YEH ACCOUNT KHUD BATATA HAI (registration wali country).
  // Purane accounts par location.country nahi hota; unke liye India.
  const country = primary.location?.country || "India";
  const isIndiaUser = String(country).toLowerCase() === "india";

  // Number WAHI jo account par darj hai (+91 khud se nahi jodna)
  const targetNumber = primary.phoneNumber;
  const firstName = primary.firstName || "User";

  try {
    if (isIndiaUser) {
      console.log(`[reset] Sending SMS to India: ${targetNumber}`);
      await sendVerificationSms(targetNumber, resetCode, firstName);
    } else {
      console.log(`[reset] Sending WhatsApp to ${country}: ${targetNumber}`);
      const whatsappResult = await sendVerificationWhatsApp(
        targetNumber,
        resetCode,
        firstName,
        country, // ✅ sahi formatting ke liye country
      );
      if (!(whatsappResult.statusCode === 0 || whatsappResult.success)) {
        return errorResponse(
          res,
          whatsappResult.message || "Failed to send password reset OTP",
          500,
        );
      }
    }
  } catch (error) {
    console.error("Error sending password reset OTP:", error);
    return errorResponse(res, "Failed to send password reset OTP", 500);
  }

  return successResponse(
    res,
    {
      channel: isIndiaUser ? "sms" : "whatsapp",
      country,
      accountCount: accounts.length,
    },
    isIndiaUser
      ? "Password reset OTP has been sent to your mobile number"
      : "Password reset OTP has been sent on WhatsApp",
  );
});

// Request password reset
const requestPasswordReset = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return errorResponse(res, "Email is required", 400);
  }

  const user = await User.findOne({ email });

  // Security-friendly response
  if (!user) {
    return errorResponse(res, "This email is not registered", 404);
  }

  // ✅ Add this check
  if (!user.isEmailVerified) {
    return errorResponse(
      res,
      "Please verify your email before resetting your password",
      403,
    );
  }

  // Continue generating code
  const resetCode = generateVerificationCode();
  const codeExpiry = new Date();
  codeExpiry.setMinutes(codeExpiry.getMinutes() + 30);

  user.resetPasswordCode = {
    code: resetCode,
    expiresAt: codeExpiry,
  };
  await user.save();

  try {
    await sendPasswordResetEmail(email, user.firstName, resetCode);
  } catch (error) {
    console.error("Error sending password reset email:", error);
    return errorResponse(res, "Failed to send password reset email", 500);
  }

  return successResponse(
    res,
    {},
    "Password reset code has been sent to your email",
  );
});

// Verify reset code (step 2) and reset password (step 3) via mobile number
const verifyResetPassword = asyncHandler(async (req, res) => {
  const { phoneNumber, countryCode, code, accountId, newPassword } = req.body;

  if (!phoneNumber || !code) {
    return errorResponse(res, "Mobile number and reset code are required", 400);
  }

  const accounts = await findResetAccounts(phoneNumber, countryCode);
  if (!accounts.length) {
    return errorResponse(res, "User not found", 404);
  }

  const withCode = accounts.filter((u) => u.resetPasswordCode?.code);
  if (!withCode.length) {
    return errorResponse(
      res,
      "Reset code not found. Please request a new one.",
      400,
    );
  }

  const now = new Date();
  const live = withCode.filter(
    (u) => u.resetPasswordCode.expiresAt && u.resetPasswordCode.expiresAt > now,
  );
  if (!live.length) {
    return errorResponse(
      res,
      "Reset code has expired. Please request a new one.",
      400,
    );
  }

  const liveIds = live.map((u) => u._id);
  const clearCodes = () =>
    User.updateMany(
      { _id: { $in: liveIds } },
      { $unset: { resetPasswordCode: 1 } },
    );

  // 6 ank ka OTP — bina limit ke koi bhi guess kar sakta tha
  const attempts = Math.max(
    ...live.map((u) => Number(u.resetPasswordCode.attempts) || 0),
  );
  if (attempts >= RESET_MAX_ATTEMPTS) {
    await clearCodes();
    return errorResponse(
      res,
      "Too many wrong attempts. Please request a new code.",
      429,
    );
  }

  const enteredCode = String(code).trim();
  const matched = live.filter((u) => u.resetPasswordCode.code === enteredCode);

  if (!matched.length) {
    await User.updateMany(
      { _id: { $in: liveIds } },
      { $inc: { "resetPasswordCode.attempts": 1 } },
    );
    return errorResponse(res, "Invalid reset code", 400);
  }

  // ── Step 2: sirf code aaya — accounts ki list do, code abhi consume nahi ──
  if (!newPassword) {
    return successResponse(
      res,
      { accounts: matched.map(toResetAccount) },
      matched.length > 1
        ? "Code verified. Choose the account to reset."
        : "Code verified.",
    );
  }

  // ── Step 3: password set karo ──
  let target;
  if (accountId) {
    target = matched.find((u) => String(u._id) === String(accountId));
    if (!target) {
      return errorResponse(
        res,
        "Selected account is not linked to this mobile number",
        400,
      );
    }
  } else {
    // Purana app (sirf phone + code + newPassword): personal account, warna pehla
    target =
      matched.find((u) => (u.accountType || "user") === "user") || matched[0];
  }

  if (String(newPassword).length < 4) {
    return errorResponse(res, "Password must be at least 4 characters", 400);
  }

  target.password = newPassword; // pre-save hook hash karega
  target.resetPasswordCode = undefined;
  target.isPhoneVerified = true; // OTP isi number par aaya tha
  await target.save();

  // OTP ek hi baar chale — baaki accounts se bhi hatao
  await clearCodes();

  return successResponse(
    res,
    {
      accountId: String(target._id),
      accountType: target.accountType || "user",
    },
    "Password has been reset successfully",
    200,
  );
});

// Verify reset code and reset password
const resetPassword = asyncHandler(async (req, res) => {
  const { email, code, newPassword } = req.body;

  if (!email || !code || !newPassword) {
    return errorResponse(
      res,
      "Email, reset code, and new password are required",
      400,
    );
  }

  const user = await User.findOne({ email });

  if (!user) {
    return errorResponse(res, "User not found", 404);
  }

  if (!user.resetPasswordCode || !user.resetPasswordCode.code) {
    return errorResponse(
      res,
      "Reset code not found. Please request a new one.",
      400,
    );
  }

  if (new Date() > user.resetPasswordCode.expiresAt) {
    return errorResponse(
      res,
      "Reset code has expired. Please request a new one.",
      400,
    );
  }

  if (user.resetPasswordCode.code !== code) {
    return errorResponse(res, "Invalid reset code", 400);
  }

  // Update password and clear reset code
  user.password = newPassword;
  user.resetPasswordCode = undefined;
  await user.save();

  return successResponse(res, {}, "Password has been reset successfully", 200);
});

// const loginUser = [
//   userValidation.login,
//   asyncHandler(async (req, res) => {
//     let { phoneNumber, password } = req.body;

//     if (!phoneNumber) {
//       return errorResponse(res, "Phone number is required", 400);
//     }

//     // Normalize number (sirf digits rakho)
//     phoneNumber = phoneNumber.replace(/\D/g, "");
//     const last10Digits = phoneNumber.slice(-10);

//     // Possible formats
//     const plainNumber = last10Digits;          // e.g. "7415147930"
//     const withPrefix = "+91" + last10Digits;   // e.g. "+917415147930"

//     try {
//       // DB me dono format check karo
//       const user = await User.findOne({
//         phoneNumber: { $in: [plainNumber, withPrefix] }
//       });

//       if (!user) {
//         return errorResponse(res, "Phone number not found", 401);
//       }

//       const isMatch = await user.isPasswordMatched(password);
//       if (!isMatch) {
//         return errorResponse(res, "Incorrect password", 401);
//       }

//       if (!user.isEmailVerified && !user.isPhoneVerified) {
//         return errorResponse(
//           res,
//           "Please verify your email or phone number before logging in",
//           401,
//           { requiresVerification: true }
//         );
//       }

//       // Generate token
//       const token = generateToken(user);
//       user.token = token;
//       user.lastLogin = new Date();
//       await user.save();

//       const userResponse = user.toObject();
//       delete userResponse.password;
//       delete userResponse.__v;

//       const roleInfo = {
//         hasSanghRoles: user.sanghRoles?.length > 0,
//         hasPanchRoles: user.panchRoles?.length > 0,
//         hasTirthRoles: user.tirthRoles?.length > 0,
//         hasVyaparRoles: user.vyaparRoles?.length > 0,
//       };

//       return successResponse(
//         res,
//         { user: userResponse, token, roles: roleInfo },
//         "Login successful",
//         200
//       );
//     } catch (error) {
//       return errorResponse(res, "Login failed", 500, error.message);
//     }
//   }),
// ];

// login with number and email
const loginUser = [
  userValidation.login,
  asyncHandler(async (req, res) => {
    let { phoneNumber, email, password } = req.body;

    if (!phoneNumber && !email) {
      return errorResponse(res, "Phone number or email is required", 400);
    }

    let query = {};

    // ================= PHONE LOGIN =================
    if (phoneNumber) {
      phoneNumber = phoneNumber.replace(/\D/g, "");
      const last10Digits = phoneNumber.slice(-10);

      query.phoneNumber = {
        $in: [last10Digits, `+91${last10Digits}`],
      };
    }

    // ================= EMAIL LOGIN =================
    if (email) {
      query.email = email.toLowerCase();
    }

    try {
      // 🔴 CHANGE #1: findOne ❌ → find ✅
      const users = await User.find(query);

      if (!users || users.length === 0) {
        return errorResponse(res, "User not found", 401);
      }

      // 🔴 CHANGE #2: check password for ALL matched users
      let matchedUser = null;

      for (const user of users) {
        const isMatch = await user.isPasswordMatched(password);
        if (isMatch) {
          matchedUser = user;
          break;
        }
      }

      if (!matchedUser) {
        return errorResponse(res, "Incorrect password", 401);
      }
      // ================= SUSPENDED CHECK =================
      if (matchedUser.accountStatus === "deactivated") {
        return errorResponse(
          res,
          "Your account has been suspended. Please contact Jain Prabudh Manch for help.",
          403,
        );
      }
      // ================= VERIFICATION CHECK =================
      // if (!matchedUser.isEmailVerified && !matchedUser.isPhoneVerified) {
      //   return errorResponse(
      //     res,
      //     "Please verify your email or phone number before logging in",
      //     401,
      //     { requiresVerification: true }
      //   );
      // }

      // ================= TOKEN =================
      const token = generateToken(matchedUser);
      matchedUser.token = token;
      matchedUser.lastLogin = new Date();
      await matchedUser.save();

      const userResponse = matchedUser.toObject();
      delete userResponse.password;
      delete userResponse.__v;

      userResponse.token = token;

      return successResponse(res, userResponse, "Login successful", 200);
    } catch (error) {
      console.error("Login Error:", error);
      return errorResponse(res, "Login failed", 500, error.message);
    }
  }),
];

const getAllUsers = asyncHandler(async (req, res) => {
  const {
    search,
    country,
    state,
    district,
    city,
    gender,
    role,
    accountType,
    page = 1,
    limit = 20,
    forSearch,
  } = req.query;

  // ✅ NEW (opt-in): mobile search screen ke liye.
  // Ye endpoint admin panel ke liye bana tha, isliye wo un users ko PEHLE
  // bhejta hai jinka Jain Aadhar nahi bana (_statusOrder sort, neeche).
  // Search me ye ulta chahiye. forSearch=true par normal createdAt order
  // milega aur limit ka cap bhi bada. Admin panel ye param bhejta hi nahi,
  // isliye uske liye behaviour bilkul purana rehta hai.
  const isSearchMode =
    forSearch === "true" ||
    forSearch === true ||
    (Object.prototype.hasOwnProperty.call(req.query, "search") &&
      Number(limit) === 1000 &&
      !accountType);

  const currentUserId = req.user._id.toString();
  let query = {};

  // ✅ PERF (opt-in): ?slim=1 aaye tabhi list me bhaari arrays aur secret
  // fields nahi jaate. Param na ho to response bilkul purane jaisa hi hai.
  const isSlim = req.query.slim === "1" || req.query.slim === "true";

  if (search) {
    const searchRegex = new RegExp(escapeRegex(String(search)), "i");
    query.$or = [
      { firstName: searchRegex },
      { lastName: searchRegex },
      { fullName: searchRegex },
      { username: searchRegex },
      { businessName: searchRegex },
      { tirthName: searchRegex },
      { sadhuName: searchRegex },
      { "location.country": searchRegex },
      { "location.state": searchRegex },
      { "location.district": searchRegex },
      { "location.city": searchRegex },
    ];
  }

  if (country) query["location.country"] = new RegExp(escapeRegex(String(country)), "i");
  if (state) query["location.state"] = new RegExp(escapeRegex(String(state)), "i");
  if (district) query["location.district"] = new RegExp(escapeRegex(String(district)), "i");
  if (city) query["location.city"] = new RegExp(escapeRegex(String(city)), "i");

  if (gender) query.gender = gender;
  if (role) query.role = role;
  if (accountType) query.accountType = accountType;

  const blockRelations = await Block.find({
    $or: [{ blocker: currentUserId }, { blocked: currentUserId }],
  }).lean();

  const blockedUserIds = blockRelations.map((rel) =>
    rel.blocker.toString() === currentUserId
      ? rel.blocked.toString()
      : rel.blocker.toString(),
  );

  query._id = { $nin: [...blockedUserIds, currentUserId] };

  // Search Feed ke existing Android/Web eligibility rules, pagination se pehle.
  // Admin requests unchanged.
  if (isSearchMode) {
    query.accountStatus = { $ne: "deactivated" };
    query.$and = [
      ...(query.$and || []),
      {
        $or: [
          { accountType: { $in: ["business", "sadhu", "tirth"] } },
          { accountType: "user", jainAadharStatus: "verified" },
          { accountType: null, jainAadharStatus: "verified" },
          { accountType: { $exists: false }, jainAadharStatus: "verified" },
        ],
      },
    ];
  }

  // ✅ NEW: search mode me 100 ka cap bahut chhota padta tha (frontend
  // limit=1000 bhejta hai par 100 par kat jata tha).
  const maxLimit = accountType ? 10000 : isSearchMode ? 2000 : 100;
  const parsedLimit = Math.min(Math.max(parseInt(limit) || 20, 1), maxLimit);

  const parsedPage = Math.max(parseInt(page) || 1, 1);
  const skip = (parsedPage - 1) * parsedLimit;

  // ✅ Aggregation $match auto-cast nahi karta ObjectId — manually convert karna padega
  const aggregateQuery = {
    ...query,
    _id: {
      $nin: [...blockedUserIds, currentUserId].map(
        (id) => new mongoose.Types.ObjectId(id),
      ),
    },
  };

  const [users, total, noCardCount] = await Promise.all([
    // ✅ find() ki jagah aggregate() — taki status-priority sort kar sake
    User.aggregate([
      { $match: aggregateQuery },
      ...(!isSearchMode
        ? [
            {
              $addFields: {
                _statusOrder: {
                  $switch: {
                    branches: [
                      {
                        case: {
                          $or: [
                            { $eq: ["$jainAadharStatus", "none"] },
                            { $eq: ["$jainAadharStatus", null] },
                            { $eq: ["$jainAadharStatus", ""] },
                            { $not: ["$jainAadharStatus"] },
                          ],
                        },
                        then: 0, // none → sabse pehle
                      },
                      {
                        case: { $eq: ["$jainAadharStatus", "pending"] },
                        then: 1,
                      },
                      {
                        case: { $eq: ["$jainAadharStatus", "verified"] },
                        then: 2,
                      },
                      {
                        case: { $eq: ["$jainAadharStatus", "approved"] },
                        then: 2,
                      },
                      {
                        case: { $eq: ["$jainAadharStatus", "rejected"] },
                        then: 3,
                      },
                    ],
                    default: 99,
                  },
                },
              },
            },
          ]
        : []),
      // ✅ NEW: search mode -> sirf createdAt (naye pehle).
      // Admin mode -> bilkul purana: pehle status, phir latest.
      {
        $sort: isSearchMode
          ? { createdAt: -1 }
          : { _statusOrder: 1, createdAt: -1 },
      },
      { $skip: skip },
      { $limit: parsedLimit },
      {
        $project: isSlim
          ? {
              password: 0,
              __v: 0,
              _statusOrder: 0,
              token: 0,
              verificationCode: 0,
              resetPasswordCode: 0,
              tempPhoneChange: 0,
              tempEmailChange: 0,
              fcmTokens: 0,
              loginAttempts: 0,
              lockUntil: 0,
              addresses: 0,
              activity: 0,
              likedPosts: 0,
              posts: 0,
              story: 0,
              mutedStoryUsers: 0,
              hiddenStoriesFrom: 0,
              blockedUsers: 0,
              boosts: 0,
              activeBoosts: 0,
              activityJudge: 0,
            }
          : {
              password: 0,
              __v: 0,
              _statusOrder: 0, // helper field hide (purana)
              // 🔒 secrets + heavy arrays kabhi list me nahi bhejne
              token: 0,
              fcmTokens: 0,
              verificationCode: 0,
              resetPasswordCode: 0,
              tempPhoneChange: 0,
              activity: 0,
              likedPosts: 0,
            },
      },
    ]),
    User.countDocuments(query),
    User.countDocuments({
      ...query,
      accountType: { $nin: ["business", "sadhu", "tirth"] },
      $and: [
        ...(query.$and || []),
        {
          $or: [
            { jainAadharStatus: "none" },
            { jainAadharStatus: { $exists: false } },
            { jainAadharStatus: null },
            { jainAadharStatus: "" },
          ],
        },
      ],
    }),
  ]);

  users.forEach((user) => {
    if (user.profilePicture) {
      user.profilePicture = convertS3UrlToCDN(user.profilePicture);
    }
  });

  return res.status(200).json({
    success: true,
    users,
    totalUsers: total,
    noCardCount,
    currentPage: parsedPage,
    totalPages: Math.ceil(total / parsedLimit),
    limit: parsedLimit,
    hasNextPage: parsedPage < Math.ceil(total / parsedLimit),
    hasPrevPage: parsedPage > 1,
  });
});
// Enhanced user profile retrieval

// Enhanced user profile retrieval
const getUserById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const currentUserId = req.user._id.toString();

  /* =================================================================
   * 🆕 SLIM MODE — sirf tab chalta hai jab ?slim=1 aaye.
   *
   * Param na ho to niche wala PURANA code jaisa ka waisa chalta hai,
   * isliye web / ActivityHistoryScreen / ActivityPostsScreen / koi bhi
   * purana caller nahi tootega.
   *
   * Slim me kya alag hai:
   *  - posts sirf `postsLimit` (default 12) aate hain, saare nahi
   *  - activity / likedPosts / token / OTP codes / fcmTokens / addresses
   *    skip — Profile screen inhe use hi nahi karti
   *  - friends populate nahi hota (sirf count chahiye tha)
   *  - .lean() — double toObject() ka kaam bach jata hai
   *  - block + currentUser + count queries Promise.all me parallel
   * ================================================================= */
  // ⚡ PERF (opt-in): ?basic=1 sirf apni profile ke liye — Sangh / Veer Sena
  // jaise screens ko bas location + roles chahiye; posts/counts ki 3 queries
  // aur populate ki zaroorat nahi. Dusre user ke liye niche wala normal flow.
  if (
    (req.query.basic === "1" || req.query.basic === "true") &&
    id === currentUserId
  ) {
    const basicUser = await User.findById(id)
      .select(
        "firstName lastName fullName profilePicture location accountType " +
          "role sanghRoles panchRoles tirthRoles vyaparRoles sadhuRoles jainAadharNumber " +
          "businessName sadhuName tirthName gender phoneNumber " +
          "username usernameChangedAt jainAadharStatus jobRole " +
          // 2.2.7 build 80: the Home story row hides these people's stories
          "hiddenStoriesFrom",
      )
      .lean();
    if (!basicUser) {
      return res.status(404).json({ error: "User not found" });
    }
    if (basicUser.profilePicture) {
      basicUser.profilePicture = convertS3UrlToCDN(basicUser.profilePicture);
    }
    return res.json(basicUser);
  }

  if (req.query.slim === "1" || req.query.slim === "true") {
    const postsLimit = Math.min(
      Math.max(parseInt(req.query.postsLimit, 10) || 12, 1),
      50,
    );

    const [slimUser, countsDoc, currentUserDoc] = await Promise.all([
      User.findById(id)
        .select(
          "-password -__v -activity -likedPosts -token -verificationCode " +
            "-resetPasswordCode -tempPhoneChange -tempEmailChange -fcmTokens " +
            "-addresses -blockedUsers -mutedStoryUsers -hiddenStoriesFrom " +
            "-loginAttempts -lockUntil",
        )
        .populate({
          path: "posts",
          select: "-__v",
          options: { sort: { createdAt: -1 }, limit: postsLimit },
        })
        .populate("story", "content createdAt")
        .lean(),
      // sirf ObjectId arrays — counts ke liye, bahut halki query hai
      User.findById(id).select("posts friends").lean(),
      User.findById(currentUserId).select("hiddenStoriesFrom").lean(),
    ]);

    if (!slimUser) {
      return res.status(404).json({ error: "User not found" });
    }

    if (slimUser.profilePicture) {
      slimUser.profilePicture = convertS3UrlToCDN(slimUser.profilePicture);
    }

    // .lean() ke saath Mongoose Map already plain object ban jata hai,
    // phir bhi purane data ke liye safety check rakha hai
    if (Array.isArray(slimUser.posts) && slimUser.posts.length > 0) {
      slimUser.posts = slimUser.posts.map((post) => {
        if (post.pollVotes instanceof Map) {
          post.pollVotes = Object.fromEntries(post.pollVotes);
        }
        return post;
      });
    }

    const totalPosts = Array.isArray(countsDoc?.posts)
      ? countsDoc.posts.length
      : 0;

    slimUser.friendCount = Array.isArray(countsDoc?.friends)
      ? countsDoc.friends.length
      : 0;
    slimUser.postCount = totalPosts;
    slimUser.hasMorePosts = totalPosts > (slimUser.posts?.length || 0);
    slimUser.postsReturned = slimUser.posts?.length || 0;
    slimUser.isStoryHidden = Boolean(
      currentUserDoc?.hiddenStoriesFrom?.some(
        (hiddenId) => hiddenId.toString() === id.toString(),
      ),
    );

    return res.json(slimUser);
  }
  /* ==================== 🆕 SLIM MODE END ==================== */

  // 🔐 First check block status
  const blockRelation = await Block.findOne({
    $or: [
      { blocker: currentUserId, blocked: id },
      { blocker: id, blocked: currentUserId },
    ],
  });

  // // ❌ If either blocked → hide whole profile
  // if (blockRelation) {
  //   return res.status(403).json({
  //     error: "This profile is not available."
  //   });
  // }

  // 🔍 Fetch user if not blocked
  // 🔒 token / fcmTokens / OTP & reset codes kisi ko bhi bhejne ki zaroorat nahi
  // (pehle kisi bhi logged-in user ko dusre user ka token + OTP dikh jata tha)
  const user = await User.findById(id)
    .select(
      "-password -__v -token -fcmTokens -verificationCode -resetPasswordCode -tempPhoneChange",
    )
    .populate(
      "friends",
      "firstName lastName profilePicture accountType businessName accountTitle sadhuName tirthName username jainAadharStatus",
    )
    .populate({
      path: "posts",
      select: "-__v",
      options: { sort: { createdAt: -1 } },
    })
    .populate("story", "content createdAt");

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  if (user.profilePicture) {
    user.profilePicture = convertS3UrlToCDN(user.profilePicture);
  }

  const userResponse = user.toObject({ flattenMaps: true });

  // Fix posts map flattening
  if (userResponse.posts?.length > 0) {
    userResponse.posts = userResponse.posts.map((post) => {
      const postObj = post.toObject
        ? post.toObject({ flattenMaps: true })
        : post;
      if (postObj.pollVotes instanceof Map) {
        postObj.pollVotes = Object.fromEntries(postObj.pollVotes);
      }
      return postObj;
    });
  }

  userResponse.friendCount = user.friends.length;
  userResponse.postCount = user.posts.length;
  const currentUser =
    await User.findById(currentUserId).select("hiddenStoriesFrom");

  const isStoryHidden = currentUser?.hiddenStoriesFrom?.some(
    (hiddenId) => hiddenId.toString() === id.toString(),
  );

  userResponse.isStoryHidden = isStoryHidden;
  res.json(userResponse);
});

// Get User Activity by type (including saved)
const getUserActivityByType = asyncHandler(async (req, res) => {
  const { id, type } = req.params;

  if (!["likes", "comments", "shares", "saved"].includes(type)) {
    return res.status(400).json({ error: "Invalid activity type" });
  }

  const user = await User.findById(id).populate({
    path: `activity.${type}.postId`,
    select: "caption media createdAt user likes comments postType type sanghId postLocation",
    populate: [
      {
        path: "user",
        select:
          "fullName profilePicture accountType sadhuName tirthName businessName username jainAadharStatus",
      },
      {
        path: "sanghId",
        select: "name sanghImage",
      },
    ],
  });

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  const activities = user.activity[type] || [];
  let posts = activities
    .map((a) => {
      if (a.postId) {
        const post = a.postId.toObject ? a.postId.toObject() : a.postId;

        //Convert media URLs to CDN
        if (post.media && Array.isArray(post.media)) {
          post.media = post.media.map((m) => ({
            ...m,
            url: convertS3UrlToCDN(m.url),
          }));
        }

        return {
          _id: post._id,
          caption: post.caption || "",
          media: post.media || [],
          postType: post.postType || "post",

          type: post.type,
          sanghId: post.sanghId,

          createdAt: post.createdAt,
          user: post.user,

          likes: post.likes || [],
          likeCount: post.likes?.length || 0,
          comments: post.comments || [],
          commentCount: post.comments?.length || 0,

          activityCreatedAt: a.createdAt,
        };
      }
      return null;
    })
    .filter((p) => p !== null);

  // 🔹 Sort recent first
  posts = posts.sort(
    (a, b) => new Date(b.activityCreatedAt) - new Date(a.activityCreatedAt),
  );

  res.json({ posts });
});

// Get user by Jain Aadhar Number
const getUserByJainAadharNumber = asyncHandler(async (req, res) => {
  const { number } = req.params;

  if (!number || !String(number).trim()) {
    return res.status(400).json({
      success: false,
      message: "Jain Aadhar number is required",
    });
  }

  const aadharNumber = String(number).trim();

  // exact match, bas case ignore (JAIN41986503 / jain41986503 dono)
  const numberRegex = new RegExp(
    `^${aadharNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
    "i",
  );

  // ── ✅ PRIMARY: seedha JainAadhar application se ──
  const jainAadhar = await JainAadharApplication.findOne({
    jainAadharNumber: numberRegex,
    status: { $in: ["approved", "verified"] },
  }).lean();

  if (jainAadhar) {
    const loc = jainAadhar.location || {};

    // age: DB me string ('41') hoti hai; na mile to dob se nikaal lo
    let age = null;
    const parsedAge = Number(jainAadhar.age);
    if (Number.isFinite(parsedAge) && parsedAge > 0) {
      age = parsedAge;
    } else if (jainAadhar.dob) {
      const dobDate = new Date(jainAadhar.dob);
      if (!isNaN(dobDate.getTime())) {
        const ageDate = new Date(Date.now() - dobDate.getTime());
        age = Math.abs(ageDate.getUTCFullYear() - 1970);
      }
    }

    const linkedUserId = jainAadhar.userId || jainAadhar.createdBy || null;

    // profileImage ke liye User se fallback (application me na ho to)
    let userDoc = null;
    if (!jainAadhar.userProfile && linkedUserId) {
      userDoc = await User.findById(linkedUserId)
        .select("profileImage location")
        .lean();
    }

    return res.json({
      success: true,
      data: {
        _id: linkedUserId || jainAadhar._id,
        name: jainAadhar.name || "Unknown",
        gender: jainAadhar.gender || "",
        dob: jainAadhar.dob || "",
        age,
        profileImage: jainAadhar.userProfile || userDoc?.profileImage || "",
        jainAadharNumber: jainAadhar.jainAadharNumber,

        // ✅ Location — ab JainAadhar se, User se nahi
        location: {
          country: loc.country || "",
          state: loc.state || "",
          district: loc.district || "",
          city: loc.city || "",
          address: loc.address || "",
          pinCode: loc.pinCode || "",
        },

        // ✅ additive — Razorpay prefill ke liye
        email: jainAadhar.contactDetails?.email || "",
        phoneNumber: jainAadhar.contactDetails?.number || "",
        bloodGroup: jainAadhar.bloodGroup || "",
      },
    });
  }

  // ── FALLBACK: purana User-based flow (jaisa tha waisa hi) ──
  const user = await User.findOne({
    jainAadharNumber: number,
    jainAadharStatus: "verified",
  }).populate("jainAadharApplication");

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found or not verified",
    });
  }

  const gender = user?.jainAadharApplication?.gender || "";
  const dob = user?.jainAadharApplication?.dob || "";

  let age = null;

  if (dob) {
    const dobDate = new Date(dob);
    const diffMs = Date.now() - dobDate.getTime();
    const ageDate = new Date(diffMs);
    age = Math.abs(ageDate.getUTCFullYear() - 1970);
  }

  res.json({
    success: true,
    data: {
      _id: user._id,
      name: user?.jainAadharApplication?.name || "Unknown",
      gender,
      dob,
      age,
      profileImage: user?.profileImage || "",
      jainAadharNumber: user.jainAadharNumber,

      // ✅ Location Added
      location: {
        country: user?.location?.country || "",
        state: user?.location?.state || "",
        district: user?.location?.district || "",
        city: user?.location?.city || "",
        address: user?.location?.address || "",
        pinCode: user?.location?.pinCode || "",
      },
    },
  });
});

const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res
      .status(400)
      .json({ message: "Both current and new password are required" });
  }

  const user = await User.findById(req.user._id);
  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }

  // ✅ Step 1: Check current password
  const isMatch = await user.isPasswordMatched(currentPassword);
  if (!isMatch) {
    return res.status(400).json({ message: "Current password is incorrect" });
  }

  // ✅ Step 3: Update and save new password
  user.password = newPassword; // Will be hashed via pre-save middleware
  await user.save();

  return res.status(200).json({ message: "Password updated successfully" });
});

const updateUserById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const updates = req.body || {};
  const files = req.files || {};

  // 🔐 Auth checks
  if (!req.user || !req.user._id) {
    return res.status(401).json({ error: "Unauthorized: No valid token" });
  }

  if (req.user._id.toString() !== id) {
    return res
      .status(403)
      .json({ error: "Forbidden: You can only update your own profile" });
  }

  // ✅ Get uploaded images
  const newProfilePicture = files.profilePicture?.[0]
    ? convertS3UrlToCDN(files.profilePicture[0].location)
    : null;

  const newCoverPicture = files.coverPicture?.[0]
    ? convertS3UrlToCDN(files.coverPicture[0].location)
    : null;

  // ❌ Never allow direct override
  delete updates.password;
  delete updates.token;
  delete updates.profilePicture;
  delete updates.coverPicture;
  // ✅ NEW (2.2.0): fields only the server / admins may change. Without this a
  // user could mark their own Shravak card "verified" (the verified badge,
  // item 32) or give themselves roles. They are silently ignored.
  [
    "role",
    "adminPermissions",
    "adminVerifiedAt",
    "jainAadharStatus",
    "jainAadharApplication",
    "jainAadharNumber",
    "sanghRoles",
    "panchRoles",
    "tirthRoles",
    "vyaparRoles",
    "sadhuRoles",
    "accountStatus",
    "mergedInto",
    "usernameChangedAt",
    "loginAttempts",
    "lockUntil",
    "fcmTokens",
    "deletedAt",
    "_id",
  ].forEach((f) => delete updates[f]);

  const user = await User.findById(id);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  // ====================================================
  // ✅ NEW (2.2.0, item 38): username — validated, unique, and the user may
  // change it only once after it is set.
  // ====================================================
  let usernameChanged = false;
  if (Object.prototype.hasOwnProperty.call(updates, "username")) {
    const raw = updates.username;
    delete updates.username;
    const wanted = normalizeUsername(raw);
    if (wanted && wanted !== (user.username || "")) {
      if (user.username && user.usernameChangedAt) {
        return res.status(400).json({
          success: false,
          message: "Username can be changed only once",
        });
      }
      const check = validateUsername(wanted);
      if (!check.valid) {
        return res.status(400).json({ success: false, message: check.reason });
      }
      const taken = await User.exists({
        username: check.username,
        _id: { $ne: user._id },
      });
      if (taken) {
        return res.status(400).json({
          success: false,
          message: "This username is already taken",
        });
      }
      updates.username = check.username;
      usernameChanged = true;
    }
  }

  // ✅ NEW (2.2.0, item 35): job role
  if (Object.prototype.hasOwnProperty.call(updates, "jobRole")) {
    updates.jobRole = String(updates.jobRole ?? "").trim().slice(0, 60);
  }
  if (Object.prototype.hasOwnProperty.call(updates, "businessName")) {
    updates.businessName = String(updates.businessName ?? "").trim();
  }

  // ✅ NEW (2.2.0, item 35): location may arrive as an object, a JSON string
  // (FormData), or as "location.city" / "location.state" keys.
  if (typeof updates.location === "string") {
    try {
      const parsed = JSON.parse(updates.location);
      if (parsed && typeof parsed === "object") updates.location = parsed;
      else delete updates.location;
    } catch {
      delete updates.location;
    }
  }
  const dottedLocation = {};
  ["city", "state"].forEach((k) => {
    const key = `location.${k}`;
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      const v = updates[key];
      delete updates[key];
      if (typeof v === "string" || typeof v === "number") {
        dottedLocation[k] = String(v).trim();
      }
    }
  });

  // Helper to delete from S3
  const deleteFromS3 = async (fileUrl) => {
    try {
      let oldKey;

      if (fileUrl.includes("cloudfront.net")) {
        oldKey = fileUrl.split(".net/")[1];
      } else if (fileUrl.includes(".s3.")) {
        oldKey = fileUrl.split(".com/")[1];
      }

      if (oldKey) {
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: oldKey,
          }),
        );
      }
    } catch (err) {
      console.error("❌ S3 delete failed:", err.message);
    }
  };

  const updateData = { ...updates };

  // ====================================================
  // ✅ LOCATION: country-wise field names (Aadhar form jaisa)
  // India -> state/district/city | USA -> state/county/city
  // Canada -> province/region/city | Japan -> prefecture/city
  // address aur postal yahan store nahi hote.
  // ====================================================
  if (updates.location && typeof updates.location === "object") {
    // Only city/state from the edit screen? Keep the rest of the saved location.
    const incoming = { ...updates.location };
    const keys = Object.keys(incoming);
    const onlyCityState =
      keys.length > 0 && keys.every((k) => k === "city" || k === "state");
    const merged = onlyCityState
      ? {
          ...(user.location?.toObject ? user.location.toObject() : user.location || {}),
          ...incoming,
        }
      : incoming;
    const processed = processUserLocation(merged);
    if (processed && Object.keys(processed).length > 0) {
      updateData.location = processed;
    } else {
      delete updateData.location;
    }
  }
  // "location.city" / "location.state" keys: update only those sub-fields
  Object.entries(dottedLocation).forEach(([k, v]) => {
    if (updateData.location && typeof updateData.location === "object") {
      updateData.location[k] = v;
    } else {
      updateData[`location.${k}`] = v;
    }
  });
  if (usernameChanged && user.username) {
    // first change of an existing username: no more changes after this
    updateData.usernameChangedAt = new Date();
  }

  // ====================================================
  // ✅ CASE 1: New Profile Picture Uploaded
  // ====================================================
  if (newProfilePicture) {
    if (user.profilePicture) {
      await deleteFromS3(user.profilePicture);
    }
    updateData.profilePicture = newProfilePicture;
  }

  // ====================================================
  // ✅ CASE 2: Profile Picture Removed
  // Frontend must send: removeProfilePicture = "true"
  // ====================================================
  if (updates.removeProfilePicture === "true") {
    if (user.profilePicture) {
      await deleteFromS3(user.profilePicture);
    }
    updateData.profilePicture = null;
  }

  // ====================================================
  // Cover Picture Same Logic
  // ====================================================
  if (newCoverPicture) {
    if (user.coverPicture) {
      await deleteFromS3(user.coverPicture);
    }
    updateData.coverPicture = newCoverPicture;
  }

  if (updates.removeCoverPicture === "true") {
    if (user.coverPicture) {
      await deleteFromS3(user.coverPicture);
    }
    updateData.coverPicture = null;
  }

  let updatedUser;
  try {
    updatedUser = await User.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true },
    ).select("-password -__v");
  } catch (err) {
    if (err && err.code === 11000 && /username/.test(err.message || "")) {
      return res.status(400).json({
        success: false,
        message: "This username is already taken",
      });
    }
    throw err;
  }

  res.json({
    success: true,
    message: "Profile updated successfully",
    data: updatedUser,
  });
});
// Enhanced privacy settings
const updatePrivacy = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { privacy } = req.body;

  // 2.2.7 build 80: the route lets only the owner in (utils/ownership), and
  // the reply never carries the stored login token or reset / push codes.
  const user = await User.findByIdAndUpdate(
    id,
    { privacy },
    { new: true },
  ).select("-password -__v -token -resetPasswordCode -verificationCode -fcmTokens");

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  res.json({
    message: "Privacy settings updated successfully",
    user,
  });
});

// Upload profile picture with registration step tracking
const uploadProfilePicture = asyncHandler(async (req, res) => {
  try {
    const userId = req.user?._id || req.body.userId;
    let imageUrl = null;

    if (req.file) {
      imageUrl = convertS3UrlToCDN(req.file.location); // S3 URL of the uploaded file
    }

    const updateData = {
      registrationStep: "completed",
      ...(imageUrl && { profilePicture: imageUrl }),
    };

    const user = await User.findByIdAndUpdate(userId, updateData, {
      new: true,
    }).select("-password -__v");

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    res.status(200).json({
      success: true,
      message: imageUrl
        ? "Profile picture uploaded successfully"
        : "Profile picture upload skipped",
      data: {
        user,
        registrationComplete: true,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error processing profile picture",
      error: error.message,
    });
  }
});

// Skip profile picture upload
const skipProfilePicture = asyncHandler(async (req, res) => {
  try {
    const userId = req.user._id;

    const user = await User.findByIdAndUpdate(
      userId,
      { registrationStep: "completed" },
      { new: true },
    ).select("-password -__v");

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }
    res.status(200).json({
      success: true,
      message: "Profile picture upload skipped",
      data: {
        user,
        registrationComplete: true,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error skipping profile picture",
      error: error.message,
    });
  }
});
const logoutUser = asyncHandler(async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return errorResponse(res, "User not found", 404);
    }

    // Clear tokens
    user.token = null;
    await user.save();

    return successResponse(res, {}, "Logged out successfully", 200);
  } catch (error) {
    return errorResponse(res, "Logout failed", 500, error.message);
  }
});

// Search users by name, email, or phone - for suggestion/complaint recipient selection
const searchUsers = asyncHandler(async (req, res) => {
  try {
    const { query } = req.query;

    if (!query || query.length < 3) {
      return errorResponse(
        res,
        "Search query must be at least 3 characters",
        400,
      );
    }

    const users = await User.find({
      $or: [
        { firstName: { $regex: escapeRegex(String(query)), $options: "i" } },
        { lastName: { $regex: escapeRegex(String(query)), $options: "i" } },
        { fullName: { $regex: escapeRegex(String(query)), $options: "i" } },
        { username: { $regex: escapeRegex(String(query)), $options: "i" } },
        { phoneNumber: { $regex: escapeRegex(String(query)), $options: "i" } },
        { email: { $regex: escapeRegex(String(query)), $options: "i" } },
      ],
    })
      .select("_id firstName lastName phoneNumber email roles profilePicture username jainAadharStatus")
      .limit(10);

    // Format user data for frontend
    const formattedUsers = users.map((user) => ({
      _id: user._id,
      name: `${user.firstName} ${user.lastName}`,
      phone: user.phoneNumber,
      email: user.email || "",
      roles: user.role || [],
      profilePicture: user.profilePicture || "",
      username: user.username || "",
      jainAadharStatus: user.jainAadharStatus,
    }));

    return successResponse(res, formattedUsers, "Users retrieved successfully");
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
});
// ✅ NEW (2.2.0, item 38): GET /api/user/username-available?username=<name>
// Works with or without a login (signup screens use it too).
const checkUsernameAvailable = asyncHandler(async (req, res) => {
  const raw = req.query.username;
  const check = validateUsername(raw);
  const suggest = async (base) => {
    try {
      return await generateUniqueUsername(base, async (name) =>
        Boolean(await User.exists({ username: name })),
      );
    } catch {
      return undefined;
    }
  };
  if (!check.valid) {
    const fromText = normalizeUsername(raw);
    const suggestion =
      fromText.length > 0 ? await suggest(baseFromName(fromText)) : undefined;
    return res.json({
      success: true,
      available: false,
      reason: check.reason,
      ...(suggestion ? { suggestion } : {}),
    });
  }
  const owner = await User.findOne({ username: check.username })
    .select("_id")
    .lean();
  const me = req.user || req.viewer;
  const mine = owner && me && String(owner._id) === String(me._id);
  if (!owner || mine) {
    return res.json({ success: true, available: true });
  }
  const suggestion = await suggest(check.username);
  return res.json({
    success: true,
    available: false,
    reason: "This username is already taken",
    ...(suggestion ? { suggestion } : {}),
  });
});

const getCitiesByState = asyncHandler(async (req, res) => {
  const { state } = req.query;

  if (!state) {
    return res.status(400).json({ message: "State name is required" });
  }

  const cities = stateCityData[state];

  if (!cities) {
    return res.status(404).json({ message: "No cities found for this state" });
  }

  res.status(200).json({ state, cities });
});

const getCitiesByMultipleStates = asyncHandler(async (req, res) => {
  const { states } = req.query;

  // ✅ Expect: states=Madhya Pradesh,Gujarat
  if (!states) {
    return res.status(400).json({
      success: false,
      message: "States are required",
    });
  }

  const stateArray = states.split(",").map((s) => s.trim());

  const result = {};
  let allCities = [];

  stateArray.forEach((stateName) => {
    if (stateCityData[stateName]) {
      result[stateName] = stateCityData[stateName];
      allCities = allCities.concat(stateCityData[stateName]);
    }
  });

  if (Object.keys(result).length === 0) {
    return res.status(404).json({
      success: false,
      message: "No cities found for provided states",
    });
  }

  return res.status(200).json({
    success: true,
    states: result, // ✅ state-wise
    cities: allCities, // ✅ combined list
  });
});

/* ==================================================================
 * 🆕 SCREEN TIME ("Time spent" - Instagram style)
 * Purane kisi bhi function ko touch nahi kiya gaya.
 * ================================================================== */

const ST_DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ST_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ST_MAX_PER_CALL = 6 * 60 * 60; // 6 ghante ka safety cap
const ST_MAX_PER_DAY = 24 * 60 * 60; // 24 ghante se zyada possible hi nahi

// 'YYYY-MM-DD' se n din aage/piche
const stShiftDate = (dateStr, days) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate(),
  ).padStart(2, "0")}`;
};

const stDayName = (dateStr) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return ST_DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};

const stTodayStr = () => {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
    d.getUTCDate(),
  ).padStart(2, "0")}`;
};

/**
 * POST /api/user/screentime/track
 * body: { seconds, date: 'YYYY-MM-DD' (client ki LOCAL date), platform }
 * App har 60 sec par / background jaate hi ye hit karta hai.
 */
const trackScreenTime = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.id;
  if (!userId) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  let { seconds, date, platform } = req.body || {};
  seconds = Math.floor(Number(seconds) || 0);

  if (seconds <= 0) {
    return res.status(400).json({ success: false, error: "Invalid seconds" });
  }
  if (seconds > ST_MAX_PER_CALL) seconds = ST_MAX_PER_CALL;
  if (!date || !ST_DATE_RE.test(String(date))) date = stTodayStr();

  try {
    const doc = await ScreenTime.findOneAndUpdate(
      { userId, date },
      {
        $inc: { seconds },
        $set: { lastActiveAt: new Date(), platform: platform || "unknown" },
        $setOnInsert: { userId, date },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).exec();

    if (doc && doc.seconds > ST_MAX_PER_DAY) {
      doc.seconds = ST_MAX_PER_DAY;
      await doc.save();
    }

    return res.status(200).json({
      success: true,
      date,
      seconds: doc ? doc.seconds : seconds,
    });
  } catch (err) {
    // do requests ek saath aayin to duplicate-key aa sakta hai -> ek retry
    if (err && err.code === 11000) {
      await ScreenTime.updateOne(
        { userId, date },
        { $inc: { seconds } },
      ).exec();
      return res.status(200).json({ success: true, date, retried: true });
    }
    throw err;
  }
});

/**
 * GET /api/user/:id/screentime/weekly?endDate=YYYY-MM-DD
 * Response: { success, days: [{date, day, seconds, minutes}], summary: {...} }
 */
const getWeeklyScreenTime = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ success: false, error: "Invalid user id" });
  }

  const endDate = ST_DATE_RE.test(String(req.query.endDate || ""))
    ? req.query.endDate
    : stTodayStr();

  const startDate = stShiftDate(endDate, -6); // aaj samet 7 din
  const prevStart = stShiftDate(endDate, -13);
  const prevEnd = stShiftDate(endDate, -7);

  const rows = await ScreenTime.find({
    userId: id,
    date: { $gte: prevStart, $lte: endDate },
  })
    .select("date seconds")
    .lean()
    .exec();

  const map = {};
  rows.forEach((r) => {
    map[r.date] = (map[r.date] || 0) + (Number(r.seconds) || 0);
  });

  const days = [];
  let weekTotalSeconds = 0;
  for (let i = 6; i >= 0; i--) {
    const d = stShiftDate(endDate, -i);
    const secs = map[d] || 0;
    weekTotalSeconds += secs;
    days.push({
      date: d,
      day: stDayName(d),
      seconds: secs,
      minutes: Math.round(secs / 60),
    });
  }

  let lastWeekTotal = 0;
  let cursor = prevStart;
  while (cursor <= prevEnd) {
    lastWeekTotal += map[cursor] || 0;
    cursor = stShiftDate(cursor, 1);
  }

  return res.status(200).json({
    success: true,
    startDate,
    endDate,
    days,
    summary: {
      todaySeconds: map[endDate] || 0,
      yesterdaySeconds: map[stShiftDate(endDate, -1)] || 0,
      weekTotalSeconds,
      dailyAverageSeconds: Math.round(weekTotalSeconds / 7),
      lastWeekTotalSeconds: lastWeekTotal,
      lastWeekAverageSeconds: Math.round(lastWeekTotal / 7),
    },
  });
});

/**
 * GET /api/user/:id/screentime/summary?days=30&endDate=YYYY-MM-DD
 * Lambi range ka total / average / sabse zyada use wala din.
 */
const getScreenTimeSummary = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ success: false, error: "Invalid user id" });
  }

  const endDate = ST_DATE_RE.test(String(req.query.endDate || ""))
    ? req.query.endDate
    : stTodayStr();

  let range = parseInt(req.query.days, 10);
  if (!range || range < 1 || range > 365) range = 30;
  const startDate = stShiftDate(endDate, -(range - 1));

  const rows = await ScreenTime.find({
    userId: id,
    date: { $gte: startDate, $lte: endDate },
  })
    .select("date seconds")
    .sort({ date: 1 })
    .lean()
    .exec();

  let total = 0;
  let longest = { date: null, seconds: 0 };
  rows.forEach((r) => {
    const s = Number(r.seconds) || 0;
    total += s;
    if (s > longest.seconds) longest = { date: r.date, seconds: s };
  });

  return res.status(200).json({
    success: true,
    startDate,
    endDate,
    rangeDays: range,
    totalSeconds: total,
    dailyAverageSeconds: Math.round(total / range),
    activeDays: rows.length,
    longestDay: longest,
  });
});

module.exports = {
  checkUsernameAvailable,
  registerUser,
  loginUser,
  verifyOtp,
  getCitiesByState,
  getAllUsers,
  getUserById,
  getUserByJainAadharNumber,
  updateUserById,
  changePassword,
  updatePrivacy,
  uploadProfilePicture,
  skipProfilePicture,
  logoutUser,
  searchUsers,
  verifyEmail,
  verifyEmails,
  resendVerificationCode,
  requestPasswordReset,
  requestPasswordResetMobile,
  resetPassword,
  verifyResetPassword,
  sendVerificationCode,
  sendChangeEmailOtp,
  sendChangePhoneOtp,
  verifyChangePhone,
  verifyChangeEmail,
  verifyRegisterOtp,
  verifyOtpMobileEmail,
  sendOtp,
  registerFinalUser,
  resendOtp,
  getUserActivityByType,
  getCitiesByMultipleStates,
  trackScreenTime,
  getWeeklyScreenTime,
  getScreenTimeSummary,
};
