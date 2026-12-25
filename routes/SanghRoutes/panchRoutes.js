const express = require('express');
const router = express.Router();
const {
    validateSangh,
    createPanchGroup,
    getPanchGroup,
    getPanchMembers,
    updatePanchStatus,
    editPanchMember,
    deletePanchGroup,
    getAllPanchGroups
} = require('../../controller/SanghControllers/panchController');
const { authenticate } = require('../../middlewares/authMiddlewares');
const { isPresident } = require('../../middlewares/sanghPermissions');
const { panchGroupDocs } = require('../../middlewares/upload');

// Protect all routes
router.use(authenticate);

// 2.2.7: the Sangh list (slim, with Panch names) is cached for 60 s. Any
// Panch write clears it, so a new or removed Panch shows at once.
const memoCache = require('../../utils/memoCache');
router.use((req, res, next) => {
    if (req.method !== 'GET') memoCache.clearPrefix('sanghs:');
    next();
});

// Validate Sangh ID
// router.get('/validate/:sanghId', validateSangh);

// Panch group management
router.post('/:sanghId/group', panchGroupDocs, createPanchGroup);
router.get('/:sanghId/group', getPanchGroup);
router.get('/panch-groups', getAllPanchGroups);
router.delete('/:sanghId/group', isPresident, deletePanchGroup);

// Member management routes
router.get('/:sanghId/members', getPanchMembers);
router.put('/:sanghId/members/:panchId/status', isPresident, panchGroupDocs, updatePanchStatus);
router.put('/:sanghId/members/:panchId', isPresident, editPanchMember);

module.exports = router; 