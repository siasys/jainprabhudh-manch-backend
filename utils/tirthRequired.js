const { getCountryConfig, validatePostal } = require("../config/countryConfig");
const { parseTirthPhone, phoneCountryFor } = require("./tirthPhone");

/**
 * Boxes that must be filled before a Tirth can be saved.
 * Same rules in the app: Frontend/src/Utils/tirthRequired.js — change both.
 */
const TEAM_PEOPLE = [
  ["presName", "presPhone", "President"],
  ["secName", "secPhone", "Secretary"],
  ["managerName", "managerPhone", "Manager"],
];
const NEARBY = [
  ["railway", "railwayDist", "Nearest railway station"],
  ["airport", "airportDist", "Nearest airport"],
  ["busStand", "busDist", "Nearest bus station"],
];

const text = (v) => String(v ?? "").trim();

/**
 * Returns what is missing or wrong, in form order:
 * [{key: 'team.presName', section: 'team', msg}]
 * Only the parts present in `form` are checked.
 */
function findTirthErrors(form) {
  const out = [];
  const add = (key, section, msg) => out.push({ key, section, msg });
  const need = (obj, name, part, section, label) => {
    if (text(obj[name])) return true;
    add(`${part}.${name}`, section, `${label} is required`);
    return false;
  };
  const { basic, contact, address, nearbyInfo, team, photoCount } = form;
  // `country` alone: a save without the address part still knows the country
  const country = address?.country || form.country || "India";
  const minDigits = text(country) === "India" ? 10 : 7;
  const phone = (obj, name, part, section, label) => {
    if (!need(obj, name, part, section, label)) return;
    const n = text(obj[name]).replace(/\D/g, "").length;
    if (n < minDigits || n > 15) {
      add(
        `${part}.${name}`,
        section,
        `${label}: enter a valid number (at least ${minDigits} digits)`
      );
    }
  };

  // Tirth primary (compulsory) and secondary (optional) number: checked for
  // the phone country picked next to it, else the address country, else India
  const tirthPhone = (name, label, required) => {
    const v = text(contact[name]);
    if (!v) {
      if (required) need(contact, name, "contact", "contact-info", label);
      return;
    }
    const r = parseTirthPhone(
      v,
      phoneCountryFor(contact[`${name}Country`], country)
    );
    if (!r.valid) {
      add(`contact.${name}`, "contact-info", `${label}: ${r.error.message}`);
    }
  };

  if (basic) need(basic, "name", "basic", "basic-info", "Tirth name");
  if (contact) {
    tirthPhone("primary", "Primary phone number", true);
    tirthPhone("secondary", "Secondary phone number", false);
  }

  if (address) {
    const s = "address";
    const cfg = getCountryConfig(address.country || "India");
    need(address, "country", s, s, "Country");
    need(address, "state", s, s, cfg.region1Label || "State");
    need(address, "district", s, s, cfg.region2Label || "District");
    need(address, "city", s, s, "City");
    const pin = text(address.pincode);
    if (text(address.country) === "India") {
      if (!/^\d{6}$/.test(pin)) {
        add(
          "address.pincode",
          s,
          pin ? "Enter a valid 6-digit pincode" : "Pincode is required"
        );
      }
    } else if (text(address.country)) {
      const r = validatePostal(address.country, pin);
      if (!r.valid) add("address.pincode", s, r.message);
    }
    need(address, "fullAddress", s, s, "Full address");
    need(address, "mapLink", s, s, "Location (Google Map link)");
  }

  if (nearbyInfo) {
    NEARBY.forEach(([name, dist, label]) => {
      need(nearbyInfo, name, "nearbyInfo", "nearby", label);
      const d = text(nearbyInfo[dist]);
      if (!/\d/.test(d)) {
        add(`nearbyInfo.${dist}`, "nearby", `${label}: distance is required`);
      }
    });
  }

  if (team) {
    TEAM_PEOPLE.forEach(([name, tel, role]) => {
      need(team, name, "team", "team", `${role} name`);
      phone(team, tel, "team", "team", `${role} phone`);
    });
    phone(team, "bookingContact", "team", "team", "Booking contact");
    phone(team, "emergencyContact", "team", "team", "Emergency contact");
    need(team, "officeTiming", "team", "team", "Office timing");
    if (
      need(team, "officeEmail", "team", "team", "Office email") &&
      !/^\S+@\S+\.\S+$/.test(text(team.officeEmail))
    ) {
      add("team.officeEmail", "team", "Enter a valid office email");
    }
  }

  if (photoCount !== undefined && !(photoCount > 0)) {
    add("photos", "gallery", "Add at least one photo");
  }
  return out;
}

/**
 * Primary / secondary number in the one saved format (+919876543210), and
 * the phone country next to each. Numbers that cannot be read stay as sent
 * (findTirthErrors has refused them before this is used).
 */
function normalizeContactPhones(contact, addressCountry) {
  if (!contact || typeof contact !== "object") return contact;
  const out = { ...contact };
  ["primary", "secondary"].forEach((name) => {
    const v = text(out[name]);
    if (!v) return;
    const r = parseTirthPhone(
      v,
      phoneCountryFor(out[`${name}Country`], addressCountry)
    );
    if (r.valid) {
      out[name] = r.e164;
      out[`${name}Country`] = r.country;
    }
  });
  return out;
}

module.exports = { findTirthErrors, normalizeContactPhones };
