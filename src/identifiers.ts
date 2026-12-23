/**
 * Checks and tidies the identifiers people paste into a chat before they reach the API.
 *
 * A bad identifier costs nothing at the API (failed calls are free), but a clear message
 * here lets the assistant fix the input or search by name instead of guessing.
 */

/** The result of reading an identifier: the tidy value, or why it was refused. */
export type Parsed = { ok: true; value: string } | { ok: false; message: string };

const CIN = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const LLPIN = /^[A-Z]{3}-\d{4}$/;
const DIN = /^\d{8}$/;

/** Spaces and dots people copy from documents, which no identifier contains. */
function squash(raw: string): string {
  return raw.replace(/[\s.]+/g, "").toUpperCase();
}

/**
 * Reads a company CIN: 21 characters, starting with L (listed) or U (unlisted).
 *
 * @param raw - the CIN as given, in any case, with stray spaces.
 * @returns the upper-case CIN, or a message saying what is wrong.
 */
export function parseCin(raw: string): Parsed {
  const value = squash(raw);
  if (CIN.test(value)) return { ok: true, value };
  if (/^F\d{5}$/.test(value)) {
    return {
      ok: false,
      message: `${value} is an FCRN (a foreign company registered in India). Verizol covers Indian companies and LLPs only.`,
    };
  }
  if (LLPIN.test(value) || /^[A-Z]{3}\d{4}$/.test(value)) {
    return { ok: false, message: `${value} looks like an LLPIN. Use get_llp for LLPs.` };
  }
  return {
    ok: false,
    message: `"${raw}" is not a CIN. A CIN has 21 characters, like L85110KA1981PLC013115. Use search_companies to find one by name.`,
  };
}

/**
 * Reads an LLPIN: three letters, a hyphen and four digits. The hyphen is optional on input.
 *
 * @param raw - the LLPIN as given.
 * @returns the LLPIN with its hyphen, or a message saying what is wrong.
 */
export function parseLlpin(raw: string): Parsed {
  const squashed = squash(raw);
  const value = /^[A-Z]{3}\d{4}$/.test(squashed) ? `${squashed.slice(0, 3)}-${squashed.slice(3)}` : squashed;
  if (LLPIN.test(value)) return { ok: true, value };
  if (CIN.test(value)) return { ok: false, message: `${value} is a company CIN. Use get_company for companies.` };
  return {
    ok: false,
    message: `"${raw}" is not an LLPIN. An LLPIN looks like AAB-1234. Use search_companies to find an LLP by name.`,
  };
}

/** A company or LLP identifier, read and sorted by kind. */
export type RegistryId = { ok: true; kind: "company" | "llp"; value: string } | { ok: false; message: string };

/**
 * Reads a CIN or an LLPIN and says which it is. FCRNs are recognised and refused with a reason.
 *
 * @param raw - the identifier as given.
 */
export function parseRegistryId(raw: string): RegistryId {
  const squashed = squash(raw);
  if (/^F\d{5}$/.test(squashed)) {
    return {
      ok: false,
      message: `${squashed} is an FCRN (a foreign company registered in India). Verizol covers Indian companies and LLPs only, so it has no record for it.`,
    };
  }
  const cin = parseCin(raw);
  if (cin.ok) return { ok: true, kind: "company", value: cin.value };
  const llpin = parseLlpin(raw);
  if (llpin.ok) return { ok: true, kind: "llp", value: llpin.value };
  return {
    ok: false,
    message: `"${raw}" is not a CIN or an LLPIN. A CIN has 21 characters (like L85110KA1981PLC013115); an LLPIN looks like AAB-1234. Use search_companies to find one by name.`,
  };
}

/**
 * Reads a DIN: eight digits. Shorter numbers are padded, since DINs are often written without leading zeros.
 *
 * @param raw - the DIN as given.
 * @returns the eight-digit DIN, or a message saying what is wrong.
 */
export function parseDin(raw: string): Parsed {
  const squashed = squash(raw);
  const value = /^\d{1,8}$/.test(squashed) ? squashed.padStart(8, "0") : squashed;
  if (DIN.test(value)) return { ok: true, value };
  return {
    ok: false,
    message: `"${raw}" is not a DIN. A DIN is an 8-digit number. Use get_company to see a company's directors and their DINs.`,
  };
}
