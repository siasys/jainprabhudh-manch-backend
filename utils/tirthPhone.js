const {
  COUNTRY_CONFIG,
  COUNTRY_OPTIONS,
  getCountryConfig,
  validatePhone,
} = require("../config/countryConfig");

/**
 * Tirth primary / secondary phone numbers.
 * Saved as one format: +<country code><number>, e.g. +919876543210.
 * Same rules in the app: Frontend/src/Utils/tirthPhone.js — change both.
 */

/* Countries the phone picker offers: India first, the rest A-Z */
const PHONE_COUNTRIES = COUNTRY_OPTIONS.map(o => o.value).filter(
  c => COUNTRY_CONFIG[c] && /^\+\d+$/.test(COUNTRY_CONFIG[c].dialCode || ''),
);

const dialCodeOf = country =>
  String(getCountryConfig(country).dialCode || '').replace(/\D/g, '');

/** The phone country to use: the one picked, else the address country, else India */
const phoneCountryFor = (picked, addressCountry) => {
  if (PHONE_COUNTRIES.includes(picked)) return picked;
  if (PHONE_COUNTRIES.includes(addressCountry)) return addressCountry;
  return 'India';
};

/* country whose code starts these digits (longest code wins, `preferred` first) */
const countryFromCode = (digits, preferred) => {
  if (PHONE_COUNTRIES.includes(preferred)) {
    const own = dialCodeOf(preferred);
    if (own && digits.startsWith(own)) return preferred;
  }
  let best = null;
  PHONE_COUNTRIES.forEach(c => {
    const code = dialCodeOf(c);
    if (code && digits.startsWith(code)) {
      if (!best || code.length > dialCodeOf(best).length) best = c;
    }
  });
  return best;
};

const lengthsOf = country => getCountryConfig(country).phoneLength || [];
// The leading 0 of a local number is dropped after the country code,
// except in Italy, where it is part of the number.
const KEEPS_TRUNK_ZERO = ['Italy'];

/**
 * Reads a typed or pasted number for `country`.
 * Returns {country, national, e164, valid, empty, error}
 *  - country: may change when the number starts with another "+code"
 *  - error: {code, message, params} when not valid (message is English)
 *
 *  9876543210, +91 98765 43210, 919876543210, 09876543210 → +919876543210
 *  9198765432 (already 10 digits) stays as it is → +919198765432
 */
function parseTirthPhone(raw, country) {
  let c = PHONE_COUNTRIES.includes(country) ? country : 'India';
  // "(+91) 98765 43210": the code in brackets
  const s = String(raw ?? '')
    .trim()
    .replace(/^\(\s*(\+\d{1,4})\s*\)/, '$1 ');
  const fail = (code, message, params = {}) => ({
    country: c,
    national: s.replace(/\D/g, ''),
    e164: '',
    valid: false,
    empty: false,
    error: {code, message, params},
  });
  const expect = () => {
    const lengths = lengthsOf(c);
    return {
      country: c,
      digits: lengths.join(' or '),
      code: `+${dialCodeOf(c)}`,
    };
  };

  if (!s) {
    return {country: c, national: '', e164: '', valid: false, empty: true};
  }
  // only digits, spaces, ( ) - . and one + at the start
  if (/[^\d\s()\-.+]/.test(s) || s.lastIndexOf('+') > 0) {
    const p = expect();
    return fail(
      'letters',
      `Use digits only: ${p.country} numbers have ${p.digits} digits after ${p.code}`,
      p,
    );
  }

  let digits = s.replace(/\D/g, '');
  let intl = s.startsWith('+');
  if (!intl && digits.startsWith('00') && digits.length > 9) {
    intl = true; // 0091 98765 43210
    digits = digits.slice(2);
  }

  let national;
  if (intl) {
    const found = countryFromCode(digits, c);
    if (!found) {
      return fail(
        'unknownCode',
        'This country code is not in the list. Pick the country first.',
        {},
      );
    }
    c = found;
    national = digits.slice(dialCodeOf(c).length);
    // +91 09876543210: drop the trunk 0
    if (
      national.startsWith('0') &&
      !KEEPS_TRUNK_ZERO.includes(c) &&
      lengthsOf(c).includes(national.length - 1)
    ) {
      national = national.slice(1);
    }
  } else {
    const code = dialCodeOf(c);
    const lengths = lengthsOf(c);
    if (
      digits.startsWith('0') &&
      !KEEPS_TRUNK_ZERO.includes(c) &&
      lengths.includes(digits.length - 1)
    ) {
      national = digits.slice(1); // 09876543210, UK 07946 095812
    } else if (lengths.includes(digits.length)) {
      national = digits; // already the right length: never strip the code
    } else if (
      code &&
      digits.startsWith(code) &&
      lengths.includes(digits.length - code.length)
    ) {
      national = digits.slice(code.length); // 919876543210
    } else {
      national = digits;
    }
  }

  // validatePhone counts every digit it gets: give it the number without code
  const v = validatePhone(c, national);
  if (!v.valid) {
    const p = expect();
    const tooShort = national.length < Math.min(...lengthsOf(c));
    return {
      ...fail(
        tooShort ? 'short' : 'long',
        `${p.country} numbers have ${p.digits} digits after ${p.code}`,
        p,
      ),
      country: c,
      national,
    };
  }
  if (c === 'India' && national.startsWith('0')) {
    const p = expect();
    return {
      ...fail(
        'leadingZero',
        `${p.country} numbers have ${p.digits} digits after ${p.code}, without a leading 0`,
        p,
      ),
      country: c,
      national,
    };
  }
  return {
    country: c,
    national,
    e164: `+${dialCodeOf(c)}${national}`,
    valid: true,
    empty: false,
  };
}

/**
 * For the edit form: a saved number (+919876543210, or an older one without
 * code such as 9876543210 or "+91 98765-43210") → what the box shows.
 */
function splitSavedPhone(saved, country) {
  const p = parseTirthPhone(saved, country);
  if (p.valid) return {country: p.country, national: p.national};
  return {country: p.country, national: String(saved ?? '').trim()};
}

/** Text that `tel:` can dial, for new and older saved numbers */
const telNumber = v => {
  const s = String(v ?? '').trim();
  const plus = s.startsWith('+') ? '+' : '';
  return plus + s.replace(/\D/g, '');
};

module.exports = {
  PHONE_COUNTRIES,
  dialCodeOf,
  phoneCountryFor,
  parseTirthPhone,
  splitSavedPhone,
  telNumber,
};
