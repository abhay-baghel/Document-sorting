// Text signals for Indian identity cards. Aadhaar and PAN both map to one
// Identification / ID card type. Checks follow the public structure used by
// UIDAI and the Income Tax Department:
//   - Aadhaar: the word Aadhaar / UIDAI, or a 12-digit number whose first digit
//     is 2-9 and which passes the Verhoeff check, next to card wording.
//   - PAN: "Permanent Account Number" or "Income Tax Department", or a
//     10-character PAN (5 letters, 4 digits, 1 letter) next to card wording.
// A bare number is not enough, so a bank statement that merely prints a PAN
// stays a financial document.

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** True when a 12-digit string has a valid Verhoeff check digit. */
export function verhoeffValid(digits) {
  let checksum = 0;
  const reversed = String(digits).split('').reverse();
  for (let i = 0; i < reversed.length; i++) {
    const digit = reversed[i].charCodeAt(0) - 48;
    if (digit < 0 || digit > 9) return false;
    checksum = VERHOEFF_D[checksum][VERHOEFF_P[i % 8][digit]];
  }
  return checksum === 0;
}

function hasValidAadhaarNumber(text) {
  const matches = text.match(/\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g) || [];
  return matches.some((match) => verhoeffValid(match.replace(/\D/g, '')));
}

function hasPanNumber(text) {
  // Fourth character is the holder type (P person, C company, H HUF, ...).
  return /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/.test(text.toUpperCase());
}

/**
 * Score OCR or embedded text as an identity card.
 * @param {string} text
 * @returns {number} 0..1
 */
export function scoreIdCard(text) {
  if (!text) return 0;
  const body = text.replace(/\s+/g, ' ');

  const aadhaarPhrase =
    /aadha?\s*ar/i.test(body) ||
    /आधार/.test(body) ||
    /unique\s+identif/i.test(body) ||
    /\buidai\b/i.test(body) ||
    /proof of identity/i.test(body);

  // "INCOMETAXDEPARTMENT" is how a small-card scan often glues the heading.
  // "Permanent Accour Number" is the same heading with the t dropped.
  const panPhrase =
    /perman[ae]nt\s+accou\w{0,8}\s+number/i.test(body) ||
    /income\s*tax\s*dep/i.test(body);

  const aadhaarContext =
    /government of india|govt\.?\s+of\s+india|enrol+ment no|proof of identity|\bDOB\b|year of birth/i.test(
      body
    );
  const panContext = /father'?s name|govt\.?\s+of\s+india|signature|pan\s*card/i.test(body);

  if (panPhrase) return 1;
  // The Aadhaar letter prints these together even when OCR splits "Aadhaar".
  if (
    /government of india|govt\.?\s+of\s+india/i.test(body) &&
    /enrol+ment\s+no|unique\s+identif|proof of identity/i.test(body)
  ) {
    return 1;
  }
  if (/govt\.?\s+of\s+india/i.test(body) && /father'?s name/i.test(body)) return 0.95;
  if (aadhaarPhrase && (hasValidAadhaarNumber(body) || aadhaarContext)) return 1;
  if (aadhaarPhrase) return 0.9;
  if (hasValidAadhaarNumber(body) && aadhaarContext) return 0.85;
  if (hasPanNumber(body) && panContext) return 0.9;
  return 0;
}
