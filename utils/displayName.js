// One name rule for chat, group chat, pushes and in-app alerts (2.2.8 item 9).
//
// A business account is shown by its business name, a Sadhu by the Sadhu
// name, a Tirth by the Tirth name, everyone else by the person's name. When
// that special name is empty, the person's name is used. The recent chats
// list already followed this rule; chat messages, group messages and their
// pushes used "firstName lastName" and showed a business as the owner.

// Fields a populate / select needs for displayNameOf.
const DISPLAY_NAME_FIELDS =
  "firstName lastName fullName accountType businessName sadhuName tirthName";

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

/** The person's own name: fullName, else "firstName lastName". */
const personNameOf = (u) => {
  if (!u || typeof u !== "object") return "";
  return clean(u.fullName) || clean([u.firstName, u.lastName].filter(Boolean).join(" "));
};

/** The name to show for this account ("" when nothing is known). */
const displayNameOf = (u) => {
  if (!u || typeof u !== "object") return "";
  const own =
    u.accountType === "business"
      ? u.businessName
      : u.accountType === "sadhu"
        ? u.sadhuName
        : u.accountType === "tirth"
          ? u.tirthName
          : "";
  return clean(own) || personNameOf(u);
};

module.exports = { DISPLAY_NAME_FIELDS, displayNameOf, personNameOf };
