// Kitchen inventory expiry and stock lots (item 6): kitchen items need an
// expiry date (or "Does not expire"), Stock In asks for the lot's date,
// using stock takes the earliest good lot first, "Expired" write-off,
// the Expiring list is sorted closest first, counts match the list, an
// item saved before lots works, and lots always add up to the stock even
// with many changes at the same time. Real handlers, throw-away local
// database (skipped when no MongoDB is running); dropped at the end.
const test = require("node:test");
const assert = require("node:assert/strict");

const MONGO = process.env.STORY_PRIVACY_TEST_MONGO || "mongodb://127.0.0.1:27017";
const DB = `jaintva_invexp_test_${process.pid}`;

const call = (fn, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(fn(req, res)).catch(reject);
  });
const dataOf = (r) => r.body.data || r.body;

/* 'YYYY-MM-DD', n days from today in India */
const dayIST = (n) =>
  new Date(Date.now() + 330 * 60000 + n * 864e5).toISOString().slice(0, 10);

test("kitchen expiry, lots, write-off, counts, old items, concurrent changes", async (t) => {
  const mongoose = require("mongoose");
  try {
    await mongoose.connect(`${MONGO}/${DB}`, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    t.skip(`no local MongoDB (${e.message})`);
    return;
  }
  assert.ok(mongoose.connection.db.databaseName.includes("_test_"));
  try {
    const { ObjectId } = mongoose.Types;
    const c = require("../controller/TirthControllers/tirthInventoryController");
    const { TirthCategory, TirthItem, TirthMovement } = require("../model/TirthModels/tirthInventoryModel");
    const X = require("../utils/inventoryExpiry");
    const tirthId = new ObjectId();
    const user = { _id: new ObjectId(), role: "user", tirthRoles: [{ tirthId }] };
    const tp = { tirthId: String(tirthId) };

    // a group saved before isKitchen existed, then renamed: still kitchen
    await TirthCategory.collection.insertOne({ tirthId, name: "Kitchen Stock", status: "active" });
    await TirthCategory.collection.insertOne({ tirthId, name: "Flowers", status: "active" });
    const cats = dataOf(await call(c.getCategories, { params: tp, user })).categories;
    const kitchen = cats.find((x) => x.name === "Kitchen Stock");
    const flowers = cats.find((x) => x.name === "Flowers");
    assert.equal(kitchen.isKitchen, true);
    assert.equal(flowers.isKitchen, false);
    await call(c.updateCategory, { params: { categoryId: String(kitchen._id) }, body: { name: "Rasoi" }, user });
    assert.equal((await TirthCategory.findById(kitchen._id).lean()).isKitchen, true);

    // 1. a kitchen item needs an expiry date or "Does not expire"
    const add = (body) => call(c.createItem, { params: tp, body, user });
    const noDate = await add({ name: "Ghee", categoryId: String(kitchen._id), unit: "kg", stock: 5 });
    assert.equal(noDate.code, 400);
    assert.match(noDate.body.message, /expiry date/);
    const salt = await add({ name: "Salt", categoryId: String(kitchen._id), stock: 2, noExpiry: true });
    assert.equal(salt.code, 200);
    const flower = await add({ name: "Rose", categoryId: String(flowers._id), stock: 1 });
    assert.equal(flower.code, 200, "other groups: expiry optional");
    const ghee = await add({
      name: "Ghee", categoryId: String(kitchen._id), unit: "kg", stock: 5, expiryDate: dayIST(-1),
    });
    assert.equal(ghee.code, 200);
    const gheeId = String(ghee.body.data.item._id);
    const move = (body, itemId = gheeId) =>
      call(c.addMovement, { params: { itemId }, body: { date: dayIST(0), ...body }, user });

    // 2. Stock In to a kitchen item asks for the lot's expiry
    assert.equal((await move({ type: "in", quantity: 3 })).code, 400);
    assert.equal((await move({ type: "in", quantity: 3, expiryDate: dayIST(10) })).code, 200);
    assert.equal((await move({ type: "in", quantity: 4, expiryDate: dayIST(40) })).code, 200);
    assert.equal(
      (await move({ type: "in", quantity: 1 }, String(salt.body.data.item._id))).code,
      200,
      "Does not expire: no date asked",
    );

    let item = await TirthItem.findById(gheeId).lean();
    assert.equal(item.stock, 12);
    assert.equal(X.batchTotal(item.batches), 12);
    // the oldest date is kept on the item for older apps
    assert.equal(X.dayKey(item.expiryDate), dayIST(-1));

    // 3. using stock: the earliest lot that has not expired goes first
    assert.equal((await move({ type: "out", quantity: 2, reason: "bhojanshala" })).code, 200);
    item = await TirthItem.findById(gheeId).lean();
    const lot = (d) => item.batches.find((b) => X.dayKey(b.expiryDate) === d)?.quantity;
    assert.equal(lot(dayIST(-1)), 5, "expired lot not used");
    assert.equal(lot(dayIST(10)), 1);
    assert.equal(lot(dayIST(40)), 4);
    const usedMove = await TirthMovement.findOne({ itemId: gheeId, reason: "bhojanshala" }).lean();
    assert.equal(X.dayKey(usedMove.batches[0].expiryDate), dayIST(10));

    // 4. the list: status, lots, Expired filter and counts use one rule
    const list = async (filter) =>
      dataOf(await call(c.getItems, { params: tp, query: { filter }, user }));
    const all = await list("all");
    const g = all.items.find((i) => i.id === gheeId);
    assert.equal(g.expiry.state, "expired");
    assert.equal(g.expiry.expiredQty, 5);
    assert.equal(g.isKitchen, true);
    assert.equal(g.batches.length, 3);
    assert.equal(all.stats.expired, 1);
    assert.deepEqual((await list("expired")).items.map((i) => i.id), [gheeId]);

    // 5. write-off as "Expired" takes the expired lot; History shows it
    const off = await move({ type: "out", quantity: 5, reason: "expired" });
    assert.equal(off.code, 200);
    item = await TirthItem.findById(gheeId).lean();
    assert.equal(item.stock, 5);
    assert.equal(lot(dayIST(-1)), undefined);
    const hist = dataOf(await call(c.getMovements, { params: tp, query: {}, user })).movements;
    assert.ok(hist.some((m) => m.reason === "expired" && m.quantity === 5));
    assert.equal(X.dayKey(item.expiryDate), dayIST(10));

    // 6. Expiring: today .. 30 days, closest first
    await add({ name: "Milk", categoryId: String(kitchen._id), stock: 1, expiryDate: dayIST(0) });
    await add({ name: "Curd", categoryId: String(kitchen._id), stock: 1, expiryDate: dayIST(3) });
    await add({ name: "Rice", categoryId: String(kitchen._id), stock: 1, expiryDate: dayIST(31) });
    const expiring = await list("expiring");
    assert.deepEqual(expiring.items.map((i) => i.name), ["Milk", "Curd", "Ghee"]);
    assert.equal(expiring.stats.expiringSoon, 3);
    assert.equal(expiring.stats.expired, 0);
    assert.equal(expiring.items[0].expiry.state, "today");

    // 7. an item saved before lots: its stock is one lot with its date
    const old = new ObjectId();
    await TirthItem.collection.insertOne({
      _id: old, tirthId, name: "Old ghee", categoryId: kitchen._id, categoryName: "Kitchen Stock",
      unit: "kg", stock: 6, minStock: 0, expiryDate: new Date(`${dayIST(5)}T00:00:00.000Z`),
      status: "active", createdAt: new Date(), updatedAt: new Date(),
    });
    const oldShown = (await list("all")).items.find((i) => i.id === String(old));
    assert.equal(oldShown.batches.length, 1);
    assert.equal(oldShown.batches[0].quantity, 6);
    assert.equal(oldShown.expiry.state, "soon");
    // an older app editing the name sends the same date back: accepted
    const edit = await call(c.updateItem, {
      params: { itemId: String(old) },
      body: { name: "Old ghee 2", expiryDate: dayIST(5) },
      user,
    });
    assert.equal(edit.code, 200);

    // 8. many changes at the same time: nothing lost, lots = stock
    await move({ type: "in", quantity: 10, expiryDate: dayIST(20) }, String(old));
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () => move({ type: "out", quantity: 1, reason: "pooja" }, String(old))),
      ...Array.from({ length: 4 }, () => move({ type: "in", quantity: 2, expiryDate: dayIST(25) }, String(old))),
    ]);
    const okCount = results.filter((r) => r.code === 200).length;
    const busy = results.filter((r) => r.code === 409).length;
    assert.equal(okCount + busy, 10);
    const outs = results.slice(0, 6).filter((r) => r.code === 200).length;
    const ins = results.slice(6).filter((r) => r.code === 200).length;
    const after = await TirthItem.findById(old).lean();
    assert.equal(after.stock, 16 - outs + 2 * ins);
    assert.equal(X.batchTotal(after.batches), after.stock);

    // 9. more than one lot: the date cannot be changed from Edit
    const many = await call(c.updateItem, {
      params: { itemId: gheeId },
      body: { expiryDate: dayIST(60), noExpiry: false },
      user,
    });
    assert.equal(many.code, 400);
    assert.match(many.body.message, /different expiry dates/);

    // 10. too much out: refused, nothing changes
    const before = (await TirthItem.findById(gheeId).lean()).stock;
    assert.equal((await move({ type: "out", quantity: before + 1 })).code, 400);
    assert.equal((await TirthItem.findById(gheeId).lean()).stock, before);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test("end of the expiry day in India", () => {
  const X = require("../utils/inventoryExpiry");
  // 28 Dec, 23:59 in India = 18:29 UTC: still usable
  assert.equal(X.expiryState("2026-12-28", new Date("2026-12-28T18:29:00Z")), "today");
  // 29 Dec, 00:01 in India = 18:31 UTC on 28 Dec: expired
  assert.equal(X.expiryState("2026-12-28", new Date("2026-12-28T18:31:00Z")), "expired");
  assert.equal(X.expiryState("2026-12-29", new Date("2026-12-28T18:31:00Z")), "today");
  assert.equal(X.expiryState(null), "none");
  assert.equal(X.daysLeft("2027-01-27", new Date("2026-12-28T06:00:00Z")), 30);
  assert.equal(X.expiryState("2027-01-27", new Date("2026-12-28T06:00:00Z")), "soon");
  assert.equal(X.expiryState("2027-01-28", new Date("2026-12-28T06:00:00Z")), "ok");
});
