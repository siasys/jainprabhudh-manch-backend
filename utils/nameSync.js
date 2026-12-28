// Keeps a person's three name fields in step (2.2.5 name-change fix).
//
// The app shows a person's name from fullName in some places and from
// "firstName lastName" in others (likes lists, comments, chat, group chat,
// story row, Sangh / Tirth / Sadhu comments, socket messages). Edit Profile in
// the store app sends only fullName, so after a rename those places kept the
// old name. Whatever a client sends, the server now saves all three.
//
// Business, Sadhu and Tirth accounts show businessName / sadhuName / tirthName
// and are not touched here.

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

/** "Raj Kumar Jain" -> { firstName: "Raj", lastName: "Kumar Jain" } */
const splitFullName = (fullName) => {
  const parts = clean(fullName).split(" ").filter(Boolean);
  return { firstName: parts[0] || "", lastName: parts.slice(1).join(" ") };
};

const joinName = (firstName, lastName) =>
  [clean(firstName), clean(lastName)].filter(Boolean).join(" ");

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Fills in the name fields the client left out, in place.
 * - only fullName sent              -> firstName + lastName made from it
 * - only firstName and/or lastName  -> fullName made from them (the missing
 *                                      half is taken from the saved user)
 * - all three sent                  -> kept as sent (trimmed)
 * An empty or blank name never wipes the saved name parts.
 * @returns {boolean} true when a name field is being changed
 */
const syncPersonNameFields = (updates, user = {}) => {
  if (!updates || typeof updates !== "object") return false;
  const sentFull = has(updates, "fullName");
  const sentFirst = has(updates, "firstName");
  const sentLast = has(updates, "lastName");
  if (!sentFull && !sentFirst && !sentLast) return false;

  if (sentFull) {
    const full = clean(updates.fullName);
    if (!full) {
      // blank name: keep what is saved (same as before for fullName-less apps)
      delete updates.fullName;
      if (!clean(updates.firstName)) delete updates.firstName;
      if (!clean(updates.lastName)) delete updates.lastName;
      if (!has(updates, "firstName") && !has(updates, "lastName")) return false;
    } else {
      updates.fullName = full;
      if (!sentFirst && !sentLast) {
        Object.assign(updates, splitFullName(full));
        return true;
      }
      if (sentFirst) updates.firstName = clean(updates.firstName);
      if (sentLast) updates.lastName = clean(updates.lastName);
      return true;
    }
  }

  // firstName / lastName without fullName
  const first = has(updates, "firstName") ? clean(updates.firstName) : clean(user.firstName);
  const last = has(updates, "lastName") ? clean(updates.lastName) : clean(user.lastName);
  if (has(updates, "firstName")) updates.firstName = first;
  if (has(updates, "lastName")) updates.lastName = last;
  const full = joinName(first, last);
  if (full) updates.fullName = full;
  return true;
};

const isPersonAccount = (accountType) =>
  !["business", "sadhu", "tirth", "sangh"].includes(accountType || "user");

/**
 * For the one-time repair script: what to $set so a stored user's three
 * name fields agree, or null when they already do.
 * fullName wins (it is the field Edit Profile always changed).
 */
const planNameRepair = (u = {}) => {
  if (!isPersonAccount(u.accountType)) return null;
  const full = clean(u.fullName);
  const joined = joinName(u.firstName, u.lastName);
  if (full) {
    // same words already (only spacing could differ): nothing to fix
    if (joined === full) return null;
    return splitFullName(full);
  }
  if (joined) return { fullName: joined };
  return null;
};

module.exports = {
  syncPersonNameFields,
  splitFullName,
  joinName,
  planNameRepair,
  isPersonAccount,
};
