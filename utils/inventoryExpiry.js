/**
 * Tirth inventory: expiry dates and stock batches.
 * One rule for the item list, the filters, the counts and the Overview.
 * Same rules in the app: Frontend/src/Utils/inventoryExpiry.js (keep equal;
 * this copy is made from it).
 *
 * - An expiry date is a calendar day, saved as 'YYYY-MM-DDT00:00:00.000Z'.
 * - Stock can be used until the end of that day in Indian time (UTC+5:30).
 * - "Expires today" = that day; "Expiring" = today up to 30 days ahead;
 *   "Expired" = the day is over.
 * - An item's stock is kept in batches [{quantity, expiryDate, receivedAt}];
 *   their quantities always add up to the item's stock. An item saved
 *   before batches existed counts as one batch with its own expiry date.
 * - Using stock takes from the earliest batch that has not expired.
 */
const IST_OFFSET_MS = 330 * 60000;
const SOON_DAYS = 30;
const DAY_MS = 86400000;

/* the default groups whose items need an expiry date (see isKitchen) */
const KITCHEN_GROUPS = ['kitchen stock', 'ghee'];

const isKitchenGroupName = name =>
  KITCHEN_GROUPS.includes(
    String(name || '')
      .trim()
      .toLowerCase(),
  );

/* a group is "kitchen" by its saved flag; a group saved before the flag
   existed is kitchen when it has a default kitchen name */
const isKitchenGroup = group =>
  !!group &&
  (typeof group.isKitchen === 'boolean'
    ? group.isKitchen
    : isKitchenGroupName(group.name));

const r3 = n => Math.round(Number(n) * 1000) / 1000;

/** 'YYYY-MM-DD' of a saved expiry date (or of a 'YYYY-MM-DD' text) */
const dayKey = v => {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    return v.slice(0, 10);
  }
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/** today's date in India, 'YYYY-MM-DD' */
const todayKeyIST = (now = new Date()) =>
  new Date(new Date(now).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** days from today (India) to the expiry day: 0 = today, -1 = yesterday */
const daysLeft = (expiry, now = new Date()) => {
  const k = dayKey(expiry);
  if (!k) return null;
  return Math.round((Date.parse(k) - Date.parse(todayKeyIST(now))) / DAY_MS);
};

/** 'expired' | 'today' | 'soon' (1-30 days) | 'ok' | 'none' (no date) */
const expiryState = (expiry, now = new Date()) => {
  const d = daysLeft(expiry, now);
  if (d === null) return 'none';
  if (d < 0) return 'expired';
  if (d === 0) return 'today';
  if (d <= SOON_DAYS) return 'soon';
  return 'ok';
};

/** usage order: earliest expiry first, no expiry last, then oldest first */
const usageOrder = (a, b) => {
  const ka = dayKey(a.expiryDate);
  const kb = dayKey(b.expiryDate);
  if (ka !== kb) {
    if (!ka) return 1;
    if (!kb) return -1;
    return ka < kb ? -1 : 1;
  }
  return (
    (Date.parse(a.receivedAt || 0) || 0) - (Date.parse(b.receivedAt || 0) || 0)
  );
};

/** the batches that hold stock, in usage order */
const batchesOf = item => {
  if (!item) return [];
  let list;
  if (item.batchesReady || (item.batches && item.batches.length)) {
    list = item.batches || [];
  } else {
    // saved before batches: the whole stock is one batch
    const stock = Number(item.stock) || 0;
    list =
      stock > 0
        ? [
            {
              quantity: stock,
              expiryDate: item.expiryDate || null,
              receivedAt: item.updatedAt || item.createdAt || null,
            },
          ]
        : [];
  }
  return list.filter(b => Number(b.quantity) > 0).sort(usageOrder);
};

/**
 * The item's expiry: its earliest batch that still has stock.
 * {date: 'YYYY-MM-DD'|null, state, daysLeft, expiredQty, hasStock}
 */
const itemExpiry = (item, now = new Date()) => {
  const list = batchesOf(item);
  const first = list[0];
  const date = first ? dayKey(first.expiryDate) : null;
  const expiredQty = r3(
    list
      .filter(b => expiryState(b.expiryDate, now) === 'expired')
      .reduce((s, b) => s + Number(b.quantity), 0),
  );
  return {
    date,
    state: list.length ? expiryState(date, now) : 'none',
    daysLeft: daysLeft(date, now),
    expiredQty,
    hasStock: list.length > 0,
  };
};

/** "Expiring" list and count: expires today or in the next 30 days */
const isExpiring = (item, now = new Date()) =>
  ['today', 'soon'].includes(itemExpiry(item, now).state);
const isExpired = (item, now = new Date()) =>
  itemExpiry(item, now).state === 'expired';
const isLowStock = item =>
  Number(item?.stock) <= Number(item?.minStock);

/** items for a filter, the Expiring / Expired ones closest date first */
const filterItems = (items, filter, now = new Date()) => {
  const list = items || [];
  if (filter === 'low') return list.filter(isLowStock);
  if (filter !== 'expiring' && filter !== 'expired') return list;
  const test = filter === 'expiring' ? isExpiring : isExpired;
  return list
    .map(it => ({it, e: itemExpiry(it, now)}))
    .filter(x => test(x.it, now))
    .sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : 0))
    .map(x => x.it);
};

/** the numbers on the Inventory and Overview cards */
const inventoryCounts = (items, now = new Date()) => {
  const out = {totalItems: 0, lowStock: 0, expiringSoon: 0, expired: 0};
  (items || []).forEach(it => {
    out.totalItems += 1;
    if (isLowStock(it)) out.lowStock += 1;
    const s = itemExpiry(it, now).state;
    if (s === 'expired') out.expired += 1;
    else if (s === 'today' || s === 'soon') out.expiringSoon += 1;
  });
  return out;
};

/**
 * Take `qty` out of the batches.
 * Normal use: stock that has not expired goes first (earliest expiry
 * first), expired stock only when nothing else is left.
 * expiredFirst (written off as "Expired"): expired stock goes first.
 * Returns {batches (left), taken [{batchId, quantity, expiryDate}], short}
 */
const takeFromBatches = (
  batches,
  qty,
  {expiredFirst = false, now = new Date()} = {},
) => {
  const list = (batches || [])
    .map(b => ({...b, quantity: r3(b.quantity)}))
    .filter(b => b.quantity > 0)
    .sort(usageOrder);
  const expired = b => expiryState(b.expiryDate, now) === 'expired';
  const good = list.filter(b => !expired(b));
  const bad = list.filter(expired);
  const from = expiredFirst ? [...bad, ...good] : [...good, ...bad];
  let left = r3(qty);
  const taken = [];
  for (const b of from) {
    if (left <= 0) break;
    const t = Math.min(left, b.quantity);
    b.quantity = r3(b.quantity - t);
    left = r3(left - t);
    taken.push({
      batchId: b._id ? String(b._id) : null,
      quantity: t,
      expiryDate: b.expiryDate || null,
    });
  }
  return {
    batches: list.filter(b => b.quantity > 0),
    taken,
    short: left > 0 ? left : 0,
  };
};

/** quantities of the batches added up (must equal the item's stock) */
const batchTotal = batches =>
  r3((batches || []).reduce((s, b) => s + (Number(b.quantity) || 0), 0));

module.exports = {
  IST_OFFSET_MS,
  SOON_DAYS,
  KITCHEN_GROUPS,
  isKitchenGroupName,
  isKitchenGroup,
  dayKey,
  todayKeyIST,
  daysLeft,
  expiryState,
  batchesOf,
  itemExpiry,
  isExpiring,
  isExpired,
  isLowStock,
  filterItems,
  inventoryCounts,
  takeFromBatches,
  batchTotal,
};
