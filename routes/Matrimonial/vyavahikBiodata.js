const express = require("express");
const {
  createBiodata,
  updateBiodata,
  getBiodata,
  getAllBiodatas,
  checkUserBiodata,
  getBiodataByUserId,
  deleteBiodata,
  updateBiodataImages,
  getAllBiodata,
  getMyBiodata,
  getBiodataById,
  createBiodatas,
  likeProfile,
  unlikeProfile,
  getLikedProfiles,
  sendInterest,
  respondToInterest,
  withdrawInterest,
  getSentInterests,
  getReceivedInterests,
  editBiodata,
  getShravakBasicDetails,
  getMyProfiles,
  searchCities,
} = require("../../controller/Matrimonial/vyavahikBiodataController");
const upload = require("../../middlewares/upload");
const {
  createBiodataPaymentOrder,
  verifyBiodataPayment,
  completeBiodataRegistration,
} = require("../../controller/PaymentControllers/paymentController");
const { authMiddleware } = require("../../middlewares/authMiddlewares");
const router = express.Router();

router.use(authMiddleware);

// 2.2.7 build 80: only the profile's owner (or an admin) may change or delete
// a biodata. Before, any signed-in user could edit or delete anyone's.
const { VyavahikBiodata: VyavahikBiodataModel } = require("../../model/Matrimonial/VyavahikBiodata");
const { isSelf } = require("../../utils/ownership");
const biodataOwner = async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!require("mongoose").Types.ObjectId.isValid(String(id))) {
      return res.status(400).json({ success: false, message: "Invalid biodata id" });
    }
    const doc = await VyavahikBiodataModel.findById(id).select("userId").lean();
    if (!doc) return res.status(404).json({ success: false, message: "Biodata not found" });
    const role = req.user && req.user.role;
    if (role === "admin" || role === "superadmin" || isSelf(req, doc.userId)) return next();
    return res.status(403).json({ success: false, message: "You can only change your own biodata" });
  } catch (e) {
    return next(e);
  }
};
// Check if user has a biodata
router.get("/check-status", checkUserBiodata);
// ✅ Login user ki profiles (max 3) — /:id se PEHLE
router.get("/my-profiles", getMyProfiles);
// ✅ Birth Place city search — /:id se PEHLE
router.get("/cities", searchCities);
// ✅ Candidate Shravak ID se name/gender/dob (/:id se PEHLE rehna chahiye)
router.get("/shravak-details/:shravakId", getShravakBasicDetails);
// New payment flow routes
router.post("/", upload.biodataImageUpload, createBiodata);
router.post("/create", upload.biodataImageUpload, createBiodatas);
router.patch("/edit/:id", upload.biodataImageUpload, editBiodata);
router.post("/create-payment", createBiodataPaymentOrder);
router.post("/verify-payment", verifyBiodataPayment);
router.post(
  "/complete-registration/:orderId",
  upload.biodataImageUpload,
  completeBiodataRegistration,
);
router.get("/getall", getAllBiodata);
router.get("/me", getMyBiodata);
router.get("/get/:id", getBiodataById);
router.post("/like/:targetId", likeProfile);
router.get("/liked", getLikedProfiles);
// Update a biodata by ID
router.put("/:id", biodataOwner, updateBiodata);
router.put("/images/:id", biodataOwner, upload.biodataImageUpload, updateBiodataImages);
router.post("/interest/:targetId", sendInterest);
// ✅ Galti se bheja (pending) interest wapas lo
router.delete("/interest/:targetId", withdrawInterest);
router.patch("/interest/:senderBiodataId/respond", respondToInterest);
router.get("/interests/sent", getSentInterests);
router.get("/interests/received", getReceivedInterests);
// Get a single biodata by ID
router.get("/:id", getBiodata);
router.get("/user/:userId", getBiodataByUserId);
router.delete("/delete/:id", biodataOwner, deleteBiodata);
router.delete("/unlike/:targetId", unlikeProfile);
// Get all biodatas
router.get("/", getAllBiodatas);

module.exports = router;
