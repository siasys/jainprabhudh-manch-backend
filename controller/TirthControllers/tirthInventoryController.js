const mongoose = require("mongoose");
const {
  UNITS,
  IN_REASONS,
  OUT_REASONS,
  TirthCategory,
  TirthItem,
  TirthMovement,
} = require("../../model/TirthModels/tirthInventoryModel");
const { successResponse, errorResponse } = require("../../utils/apiResponse");
const { isUserTirthManager } = require("../../middlewares/tirthBookingAccess");
const X = require("../../utils/inventoryExpiry");

const DEFAULT_CATEGORIES = [
  "Ghee",
  "Pooja Stock",
  "Kitchen Stock",
  "Flowers",
  "Cleaning",
];

/* 'YYYY-MM-DD' -> UTC midnight */
const toDay = (v) => {
  if (!v) return null;
  const d = new Date(`${String(v).slice(0, 10)}T00:00:00.000Z`);
  return isNaN(d.getTime()) ? null : d;
};

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

/* an error with an HTTP status, for the stock helpers below */
const httpErr = (status, message) =>
  Object.assign(new Error(message), { status });

/* the item's stock lots to save; stock saved before lots is one lot */
const currentBatches = (item) =>
  X.batchesOf(item).map((b) => ({
    ...(b._id ? { _id: b._id } : {}),
    quantity: r3(b.quantity),
    expiryDate: b.expiryDate || null,
    receivedAt: b.receivedAt || new Date(),
  }));

/* earliest expiry of the stock — kept on the item for older apps */
const earliestExpiry = (batches) =>
  X.batchesOf({ batchesReady: true, batches })[0]?.expiryDate || null;

/**
 * Change an item's stock safely: read, work out the new lots, and write
 * only if nobody changed the stock in between (stockRev); else read again.
 * change(item) -> {batches, extraSet?}. Lots always add up to the stock.
 */
const changeStock = async (itemId, change) => {
  for (let i = 0; i < 8; i += 1) {
    const item = await TirthItem.findById(itemId).lean();
    if (!item || item.status === "deleted") throw httpErr(404, "Item not found");
    const out = await change(item);
    const batches = out.batches.filter((b) => Number(b.quantity) > 0);
    const rev = item.stockRev || 0;
    const r = await TirthItem.updateOne(
      {
        _id: item._id,
        status: "active",
        stockRev: rev === 0 ? { $in: [0, null] } : rev,
      },
      {
        $set: {
          batches,
          stock: X.batchTotal(batches),
          batchesReady: true,
          expiryDate: earliestExpiry(batches),
          ...(out.extraSet || {}),
        },
        $inc: { stockRev: 1 },
      },
    );
    if ((r.matchedCount ?? r.n ?? 0) > 0) {
      return { before: item, out, item: await TirthItem.findById(itemId).lean() };
    }
    // someone else changed it first: wait a little (spread out) and read again
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 25 * (i + 1)));
  }
  throw httpErr(409, "The stock changed at the same time. Please try again.");
};

/* item for the app: its lots and expiry worked out by the shared rule */
const withExpiry = (i, kitchenIds, now) => ({
  ...i,
  id: String(i._id),
  isKitchen: kitchenIds ? kitchenIds.has(String(i.categoryId)) : undefined,
  expiry: X.itemExpiry(i, now),
  batches: X.batchesOf(i).map((b) => ({
    ...b,
    id: b._id ? String(b._id) : undefined,
    state: X.expiryState(b.expiryDate, now),
    daysLeft: X.daysLeft(b.expiryDate, now),
  })),
});

const escapeRx = (s) =>
  String(s)
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* pehli baar khali tirth ke liye default categories bana do */
const ensureCategories = async (tirthId, userId) => {
  const count = await TirthCategory.countDocuments({
    tirthId,
    status: "active",
  });
  if (count > 0) return;

  await TirthCategory.insertMany(
    DEFAULT_CATEGORIES.map((name) => ({
      tirthId,
      name,
      isKitchen: X.isKitchenGroupName(name),
      createdBy: userId,
    })),
  );
};

/* groups saved before `isKitchen` existed: their default name decides,
   once; after that a rename keeps the flag */
const markKitchenGroups = async (tirthId) => {
  const unset = { tirthId, isKitchen: { $exists: false } };
  if (!(await TirthCategory.exists(unset))) return;
  await TirthCategory.updateMany(
    { ...unset, name: { $in: [/^\s*kitchen stock\s*$/i, /^\s*ghee\s*$/i] } },
    { $set: { isKitchen: true } },
  );
  await TirthCategory.updateMany(unset, { $set: { isKitchen: false } });
};

/* ==================================================================
   CATEGORIES
================================================================== */

/**
 * GET /api/tirth-booking/manage/:tirthId/inventory/categories
 */
const getCategories = async (req, res) => {
  try {
    const { tirthId } = req.params;
    await ensureCategories(tirthId, req.user?._id);
    await markKitchenGroups(tirthId);

    const categories = await TirthCategory.find({ tirthId, status: "active" })
      .sort({ name: 1 })
      .lean();

    // har category me kitne item hain
    const counts = await TirthItem.aggregate([
      {
        $match: {
          tirthId: new mongoose.Types.ObjectId(String(tirthId)),
          status: "active",
        },
      },
      { $group: { _id: "$categoryId", count: { $sum: 1 } } },
    ]);

    const map = {};
    counts.forEach((c) => {
      map[String(c._id)] = c.count;
    });

    return successResponse(res, {
      categories: categories.map((c) => ({
        ...c,
        id: String(c._id),
        itemCount: map[String(c._id)] || 0,
      })),
    });
  } catch (error) {
    console.error("❌ getCategories error:", error);
    return errorResponse(res, error.message, 500);
  }
};

/**
 * POST /api/tirth-booking/manage/:tirthId/inventory/categories
 */
const createCategory = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const { name } = req.body;

    if (!name || !String(name).trim()) {
      return errorResponse(res, "Category name is required", 400);
    }

    const clean = String(name).trim();

    const exists = await TirthCategory.findOne({
      tirthId,
      status: "active",
      name: new RegExp(`^${escapeRx(clean)}$`, "i"),
    });
    if (exists) return errorResponse(res, "Ye category pehle se hai", 400);

    const category = await TirthCategory.create({
      tirthId,
      name: clean,
      isKitchen: X.isKitchenGroupName(clean),
      createdBy: req.user?._id,
    });

    return successResponse(res, {
      message: "Category added successfully",
      category,
    });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/**
 * PUT /api/tirth-booking/manage/inventory/categories/:categoryId
 */
const updateCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;
    const { name } = req.body;

    const category = await TirthCategory.findById(categoryId);
    if (!category || category.status === "deleted") {
      return errorResponse(res, "Category not found", 404);
    }
    if (!isUserTirthManager(req.user, category.tirthId)) {
      return errorResponse(
        res,
        "You do not have permission to manage this Tirth",
        403,
      );
    }
    if (!name || !String(name).trim()) {
      return errorResponse(res, "Category name is required", 400);
    }

    // a kitchen group stays a kitchen group after a rename
    if (typeof category.isKitchen !== "boolean") {
      category.isKitchen = X.isKitchenGroupName(category.name);
    }
    category.name = String(name).trim();
    await category.save();

    // items ka snapshot bhi update karo
    await TirthItem.updateMany(
      { categoryId: category._id },
      { $set: { categoryName: category.name } },
    );

    return successResponse(res, {
      message: "Category updated successfully",
      category,
    });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/**
 * DELETE /api/tirth-booking/manage/inventory/categories/:categoryId
 */
const deleteCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;

    const category = await TirthCategory.findById(categoryId);
    if (!category || category.status === "deleted") {
      return errorResponse(res, "Category not found", 404);
    }
    if (!isUserTirthManager(req.user, category.tirthId)) {
      return errorResponse(
        res,
        "You do not have permission to manage this Tirth",
        403,
      );
    }

    // items hain to delete block — warna wo orphan ho jayenge
    const itemCount = await TirthItem.countDocuments({
      categoryId,
      status: "active",
    });
    if (itemCount > 0) {
      return errorResponse(
        res,
        `Is category me ${itemCount} item hain. Pehle unhe hatao ya doosri category me le jao.`,
        400,
      );
    }

    category.status = "deleted";
    await category.save();

    return successResponse(res, { message: "Category deleted successfully" });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/* ==================================================================
   ITEMS
================================================================== */

/**
 * GET /api/tirth-booking/manage/:tirthId/inventory/items
 *      ?categoryId=&search=&filter=low|expiring|expired&page=&limit=
 */
const getItems = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const { categoryId, search, filter } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Number(req.query.limit) || 100);

    // Expiry depends on the lots and on today's date in India, so the
    // list, the filters and the counts all use utils/inventoryExpiry.js
    const now = new Date();
    const [allItems, categories] = await Promise.all([
      TirthItem.find({ tirthId, status: "active" })
        .sort({ createdAt: -1 })
        .lean(),
      TirthCategory.find({ tirthId, status: "active" })
        .select("name isKitchen")
        .lean(),
    ]);
    const kitchenIds = new Set(
      categories.filter(X.isKitchenGroup).map((c) => String(c._id)),
    );

    let list = allItems;
    if (categoryId && categoryId !== "all") {
      list = list.filter((i) => String(i.categoryId) === String(categoryId));
    }
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRx(search), "i");
      list = list.filter((i) =>
        [i.name, i.itemCode, i.supplier].some((v) => rx.test(v || "")),
      );
    }
    // low | expiring (today..30 days, closest first) | expired
    list = X.filterItems(list, filter, now);

    const total = list.length;
    const items = list.slice((page - 1) * limit, page * limit);

    const stats = {
      ...X.inventoryCounts(allItems, now),
      categories: categories.length,
    };

    return successResponse(res, {
      items: items.map((i) => withExpiry(i, kitchenIds, now)),
      stats,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("❌ getItems error:", error);
    return errorResponse(res, error.message, 500);
  }
};

/**
 * POST /api/tirth-booking/manage/:tirthId/inventory/items
 * Opening stock diya ho to uski movement bhi ban jati hai.
 */
const createItem = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const {
      name,
      categoryId,
      unit,
      stock,
      minStock,
      supplier,
      supplierPhone,
      expiryDate,
      noExpiry,
      note,
    } = req.body;

    if (!name || !String(name).trim()) {
      return errorResponse(res, "Item name is required", 400);
    }
    if (!categoryId) return errorResponse(res, "Category is required", 400);

    const category = await TirthCategory.findOne({
      _id: categoryId,
      tirthId,
      status: "active",
    });
    if (!category) return errorResponse(res, "Category not found", 404);

    // kitchen items: an expiry date, or "Does not expire"
    const doesNotExpire = noExpiry === true || noExpiry === "true";
    const expiry = doesNotExpire ? null : toDay(expiryDate);
    if (expiryDate && !doesNotExpire && !expiry) {
      return errorResponse(res, "The expiry date is not valid", 400);
    }
    if (X.isKitchenGroup(category) && !doesNotExpire && !expiry) {
      return errorResponse(
        res,
        "Please choose the expiry date of this kitchen item, or choose 'Does not expire'. If you do not see these boxes, please update the app.",
        400,
      );
    }

    // INV1000 se shuru, har tirth ki apni series
    const count = await TirthItem.countDocuments({ tirthId });
    const itemCode = `INV${1000 + count}`;

    const openingStock = Math.max(0, Number(stock) || 0);

    const item = await TirthItem.create({
      tirthId,
      itemCode,
      name: String(name).trim(),
      categoryId,
      categoryName: category.name,
      unit: UNITS.includes(unit) ? unit : "pcs",
      stock: openingStock,
      minStock: Math.max(0, Number(minStock) || 0),
      supplier: supplier || "",
      supplierPhone: supplierPhone || "",
      expiryDate: expiry,
      noExpiry: doesNotExpire,
      batches:
        openingStock > 0
          ? [{ quantity: openingStock, expiryDate: expiry, receivedAt: new Date() }]
          : [],
      batchesReady: true,
      note: note || "",
      createdBy: req.user?._id,
    });

    if (openingStock > 0) {
      await TirthMovement.create({
        tirthId,
        itemId: item._id,
        itemName: item.name,
        unit: item.unit,
        type: "in",
        quantity: openingStock,
        reason: "correction",
        stockAfter: openingStock,
        expiryDate: expiry,
        note: "Opening stock",
        createdBy: req.user?._id,
      });
    }

    return successResponse(res, {
      message: "Item added successfully",
      item,
    });
  } catch (error) {
    console.error("❌ createItem error:", error);
    return errorResponse(res, error.message, 500);
  }
};

/**
 * PUT /api/tirth-booking/manage/inventory/items/:itemId
 * NOTE: `stock` yahan se nahi badalta — uske liye stock-in/out hai.
 */
const updateItem = async (req, res) => {
  try {
    const { itemId } = req.params;

    const item = await TirthItem.findById(itemId);
    if (!item || item.status === "deleted") {
      return errorResponse(res, "Item not found", 404);
    }
    if (!isUserTirthManager(req.user, item.tirthId)) {
      return errorResponse(
        res,
        "You do not have permission to manage this Tirth",
        403,
      );
    }

    const {
      name,
      categoryId,
      unit,
      minStock,
      supplier,
      supplierPhone,
      expiryDate,
      noExpiry,
      note,
    } = req.body;

    // plain fields: written with $set, so the stock and its lots are never
    // overwritten by an edit made at the same time as a Stock In / Out
    const set = {};
    if (name !== undefined) set.name = String(name).trim();

    let category = null;
    if (
      categoryId !== undefined &&
      String(categoryId) !== String(item.categoryId)
    ) {
      category = await TirthCategory.findOne({
        _id: categoryId,
        tirthId: item.tirthId,
        status: "active",
      });
      if (!category) return errorResponse(res, "Category not found", 404);
      set.categoryId = category._id;
      set.categoryName = category.name;
    } else {
      category = await TirthCategory.findById(item.categoryId).lean();
    }

    if (unit !== undefined && UNITS.includes(unit)) set.unit = unit;
    if (minStock !== undefined) set.minStock = Math.max(0, Number(minStock) || 0);
    if (supplier !== undefined) set.supplier = supplier;
    if (supplierPhone !== undefined) set.supplierPhone = supplierPhone;
    if (note !== undefined) set.note = note;

    /* ---- expiry ---- */
    const doesNotExpire =
      noExpiry === undefined
        ? !!item.noExpiry
        : noExpiry === true || noExpiry === "true";
    if (noExpiry !== undefined) set.noExpiry = doesNotExpire;
    let newExpiry; // undefined = not changed
    if (doesNotExpire && noExpiry !== undefined) newExpiry = null;
    else if (expiryDate !== undefined) {
      newExpiry = toDay(expiryDate);
      if (expiryDate && !newExpiry) {
        return errorResponse(res, "The expiry date is not valid", 400);
      }
    }
    // the new app sends noExpiry; then a kitchen item needs one of the two
    if (
      noExpiry !== undefined &&
      expiryDate !== undefined &&
      !doesNotExpire &&
      !newExpiry &&
      X.isKitchenGroup(category)
    ) {
      return errorResponse(
        res,
        "Please choose the expiry date of this kitchen item, or choose 'Does not expire'.",
        400,
      );
    }
    const expiryChanged =
      newExpiry !== undefined &&
      X.dayKey(newExpiry) !== X.dayKey(item.expiryDate);

    try {
      if (expiryChanged) {
        // the date belongs to the stock: only one lot can take a new date
        await changeStock(item._id, (cur) => {
          const lots = currentBatches(cur);
          if (lots.length > 1) {
            throw httpErr(
              400,
              `This item has stock with ${lots.length} different expiry dates. Add new stock with Stock In, or write off expired stock.`,
            );
          }
          if (lots.length === 1) lots[0].expiryDate = newExpiry;
          return {
            batches: lots,
            // no stock: the date waits for the next Stock In
            extraSet: lots.length ? set : { ...set, expiryDate: newExpiry },
          };
        });
      } else if (Object.keys(set).length) {
        await TirthItem.updateOne({ _id: item._id }, { $set: set });
      }
    } catch (e) {
      if (e.status) return errorResponse(res, e.message, e.status);
      throw e;
    }

    return successResponse(res, {
      message: "Item updated successfully",
      item: withExpiry(await TirthItem.findById(item._id).lean(), null, new Date()),
    });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/**
 * DELETE /api/tirth-booking/manage/inventory/items/:itemId
 */
const deleteItem = async (req, res) => {
  try {
    const { itemId } = req.params;

    const item = await TirthItem.findById(itemId);
    if (!item || item.status === "deleted") {
      return errorResponse(res, "Item not found", 404);
    }
    if (!isUserTirthManager(req.user, item.tirthId)) {
      return errorResponse(
        res,
        "You do not have permission to manage this Tirth",
        403,
      );
    }

    item.status = "deleted";
    await item.save();

    return successResponse(res, { message: "Item deleted successfully" });
  } catch (error) {
    return errorResponse(res, error.message, 500);
  }
};

/* ==================================================================
   MOVEMENTS
================================================================== */

/**
 * POST /api/tirth-booking/manage/inventory/items/:itemId/movement
 * body: { type: 'in'|'out', quantity, reason, person, note, date }
 */
const addMovement = async (req, res) => {
  try {
    const { itemId } = req.params;
    const { type, quantity, reason, person, note, date, expiryDate } =
      req.body;

    if (!["in", "out"].includes(type)) {
      return errorResponse(res, "Type 'in' ya 'out' hona chahiye", 400);
    }

    const qty = Number(quantity);
    if (!qty || qty <= 0) {
      return errorResponse(res, "Valid quantity is required", 400);
    }

    const item = await TirthItem.findById(itemId);
    if (!item || item.status === "deleted") {
      return errorResponse(res, "Item not found", 404);
    }
    if (!isUserTirthManager(req.user, item.tirthId)) {
      return errorResponse(
        res,
        "You do not have permission to manage this Tirth",
        403,
      );
    }

    const allowed = type === "in" ? IN_REASONS : OUT_REASONS;
    const cleanReason = allowed.includes(reason) ? reason : "other";

    /* ---- stock in: a new lot with its expiry date ---- */
    let lotExpiry = null;
    if (type === "in") {
      if (expiryDate) {
        lotExpiry = toDay(expiryDate);
        if (!lotExpiry) {
          return errorResponse(res, "The expiry date is not valid", 400);
        }
      }
      const category = await TirthCategory.findById(item.categoryId).lean();
      if (!lotExpiry && !item.noExpiry && X.isKitchenGroup(category)) {
        return errorResponse(
          res,
          "Please enter the expiry date of this stock. If you do not see the box, please update the app.",
          400,
        );
      }
    }

    let result;
    try {
      result = await changeStock(item._id, (cur) => {
        const lots = currentBatches(cur);
        if (type === "in") {
          lots.push({
            quantity: qty,
            expiryDate: lotExpiry,
            receivedAt: new Date(),
          });
          return { batches: lots };
        }
        if (qty > X.batchTotal(lots)) {
          throw httpErr(
            400,
            `Sirf ${cur.stock} ${cur.unit} stock hai, itna nikaal nahi sakte`,
          );
        }
        // use: earliest good stock first; "Expired": expired stock first
        const t = X.takeFromBatches(lots, qty, {
          expiredFirst: cleanReason === "expired",
        });
        return { batches: t.batches, taken: t.taken };
      });
    } catch (e) {
      if (e.status) return errorResponse(res, e.message, e.status);
      throw e;
    }
    const saved = result.item;

    const movement = await TirthMovement.create({
      tirthId: saved.tirthId,
      itemId: saved._id,
      itemName: saved.name,
      unit: saved.unit,
      type,
      quantity: qty,
      reason: cleanReason,
      stockAfter: saved.stock,
      expiryDate: type === "in" ? lotExpiry : null,
      batches: type === "out" ? result.out.taken : undefined,
      person: person || "",
      note: note || "",
      date: toDay(date) || new Date(),
      createdBy: req.user?._id,
    });

    return successResponse(res, {
      message:
        type === "in"
          ? `${qty} ${saved.unit} stock added`
          : `${qty} ${saved.unit} stock issued`,
      movement,
      item: withExpiry(saved, null, new Date()),
    });
  } catch (error) {
    console.error("❌ addMovement error:", error);
    return errorResponse(res, error.message, 500);
  }
};

/**
 * GET /api/tirth-booking/manage/:tirthId/inventory/movements
 *      ?itemId=&type=&from=&to=&page=&limit=
 */
const getMovements = async (req, res) => {
  try {
    const { tirthId } = req.params;
    const { itemId, type, from, to } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Number(req.query.limit) || 50);

    const query = { tirthId };
    if (itemId && itemId !== "all") query.itemId = itemId;
    if (type && type !== "all") query.type = type;

    if (from || to) {
      query.date = {};
      if (from) query.date.$gte = toDay(from);
      if (to) {
        const t = toDay(to);
        if (t) query.date.$lte = new Date(t.getTime() + 86399999);
      }
    }

    const [movements, total] = await Promise.all([
      TirthMovement.find(query)
        .sort({ date: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      TirthMovement.countDocuments(query),
    ]);

    return successResponse(res, {
      movements: movements.map((m) => ({ ...m, id: String(m._id) })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("❌ getMovements error:", error);
    return errorResponse(res, error.message, 500);
  }
};

module.exports = {
  UNITS,
  IN_REASONS,
  OUT_REASONS,

  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,

  getItems,
  createItem,
  updateItem,
  deleteItem,

  addMovement,
  getMovements,
};
