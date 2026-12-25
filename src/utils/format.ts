import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export type DateFormatHint = "auto" | "MDY" | "DMY";

/**
 * Convert a decimal currency amount into exact integer cents to avoid IEEE 754 drift.
 */
export function toCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100);
}

/**
 * Convert integer cents back to a clean 2-decimal number (avoiding -0).
 */
export function fromCents(cents: number): number {
  const val = cents / 100;
  return Object.is(val, -0) ? 0 : Number(val.toFixed(2));
}

/**
 * Format a numeric amount to fixed 2-decimal string (e.g. -42.50).
 */
export function formatAmount(value: number): string {
  const normalized = fromCents(toCents(value));
  return normalized.toFixed(2);
}

/**
 * Strip UTF-8 BOM if present and normalize line endings to \n.
 */
export function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Resolve either inline text content or a local file path (100% local, zero network).
 */
export function resolveTextInput(
  content?: string,
  filePath?: string,
  fieldLabel = "content"
): string {
  if (typeof content === "string" && content.trim().length > 0) {
    return normalizeText(content);
  }
  if (typeof filePath === "string" && filePath.trim().length > 0) {
    const fileData = readFileSync(filePath.trim(), "utf8");
    return normalizeText(fileData);
  }
  throw new Error(`Provide either '${fieldLabel}' or 'filePath'.`);
}

/**
 * Parse a bank amount string in US, UK, EU, or accounting formats.
 * Examples: "$1,234.56", "(45.20)", "-1.234,56 EUR", "120.00 DR", "85.50 CR", "−19.99"
 */
export function parseAmount(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? fromCents(toCents(raw)) : null;
  }
  if (raw == null) return null;

  let s = String(raw).trim();
  if (!s || s === "-" || s === "--" || s.toLowerCase() === "n/a") return null;

  // Normalize unicode minus/dashes to ASCII hyphen
  s = s.replace(/[−–—]/g, "-");

  // Detect accounting parentheses: (123.45) => negative
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Detect trailing or leading CR/DR indicators
  const drMatch = /\b(DR|DEBIT)\b/i.test(s);
  const crMatch = /\b(CR|CREDIT)\b/i.test(s);
  if (drMatch) negative = true;
  if (crMatch) negative = false;
  s = s.replace(/\b(DR|CR|DEBIT|CREDIT)\b/gi, "").trim();

  // Strip currency codes & symbols (USD, EUR, GBP, $, €, £, ¥, etc.) and spaces
  s = s.replace(/[A-Za-z$€£¥₹CHF\s\u00A0]/g, "");

  // Handle explicit leading or trailing minus/plus signs
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }

  if (!s) return null;

  // Determine decimal separator vs thousands separator
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");

  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      // European format: 1.234,56
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // US/UK format: 1,234.56
      s = s.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    // Only comma present: check whether decimal (1 or 2 digits after last comma) or thousands
    const digitsAfter = s.length - lastComma - 1;
    const commaCount = (s.match(/,/g) || []).length;
    if (commaCount === 1 && (digitsAfter === 1 || digitsAfter === 2)) {
      s = s.replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  }

  const parsed = Number(s);
  if (!Number.isFinite(parsed)) return null;

  const signed = negative ? -Math.abs(parsed) : parsed;
  return fromCents(toCents(signed));
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function expandTwoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Infer whether ambiguous slash/dash numeric dates in a dataset are MDY or DMY.
 */
export function inferDateFormatFromSamples(samples: string[]): "MDY" | "DMY" {
  let dmyEvidence = 0;
  let mdyEvidence = 0;

  for (const raw of samples) {
    const s = raw.trim();
    const m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-' ](\d{2,4})/.exec(s);
    if (!m) continue;
    const first = Number(m[1]);
    const second = Number(m[2]);
    if (first > 12 && second <= 12) dmyEvidence++;
    if (second > 12 && first <= 12) mdyEvidence++;
  }

  if (dmyEvidence > mdyEvidence) return "DMY";
  return "MDY";
}

/**
 * Normalize a bank statement date string into ISO YYYY-MM-DD.
 * Returns null if unparseable.
 */
export function normalizeDate(
  raw: string,
  hint: DateFormatHint = "auto"
): string | null {
  const s = raw.trim();
  if (!s) return null;

  // 1. ISO YYYY-MM-DD or YYYY/MM/DD (optionally with timestamp)
  let m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // 2. OFX compact date: YYYYMMDD... (e.g., 20260315120000[-5:EST])
  m = /^(\d{4})(\d{2})(\d{2})(?:\d{0,6})?(?:\.\d+)?(?:\[.*\])?$/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // 3. Quicken apostrophe year format: MM/DD'YY or M/D'26 or DD/MM'26
  m = /^(\d{1,2})[\/.\-\s]+(\d{1,2})'(\d{1,2})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = 2000 + Number(m[3]);
    let mo: number;
    let d: number;
    if (hint === "DMY" || (hint === "auto" && a > 12)) {
      d = a;
      mo = b;
    } else {
      mo = a;
      d = b;
    }
    if (isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // 4. Slash / dot / dash numeric date: MM/DD/YYYY or DD/MM/YYYY (with optional time)
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})(?:\s+.*)?$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const rawY = Number(m[3]);
    const y = m[3].length === 2 ? expandTwoDigitYear(rawY) : rawY;

    let mo: number;
    let d: number;
    if (hint === "DMY") {
      d = a;
      mo = b;
    } else if (hint === "MDY") {
      mo = a;
      d = b;
    } else if (a > 12 && b <= 12) {
      d = a;
      mo = b;
    } else {
      mo = a;
      d = b;
    }
    if (isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // 5. "15 Mar 2026" or "15-Mar-2026"
  m = /^(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-,]+(\d{2,4})$/.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[m[2].toLowerCase()];
    const rawY = Number(m[3]);
    const y = m[3].length === 2 ? expandTwoDigitYear(rawY) : rawY;
    if (mo && isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // 6. "Mar 15, 2026" or "March 15 2026"
  m = /^([A-Za-z]{3,9})[\s\-]+(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{2,4})$/.exec(s);
  if (m) {
    const mo = MONTH_MAP[m[1].toLowerCase()];
    const d = Number(m[2]);
    const rawY = Number(m[3]);
    const y = m[3].length === 2 ? expandTwoDigitYear(rawY) : rawY;
    if (mo && isValidYmd(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  return null;
}

/**
 * Convert ISO YYYY-MM-DD into OFX date YYYYMMDD120000.
 */
export function toOfxDate(isoDate: string): string {
  const clean = isoDate.replace(/[^0-9]/g, "");
  if (clean.length >= 8) {
    return `${clean.slice(0, 8)}120000`;
  }
  const now = new Date();
  return `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}120000`;
}

/**
 * Escape a cell value according to RFC 4180 CSV rules.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Build an RFC 4180 CSV string from header + row arrays.
 */
export function buildCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  return lines.join("\n") + "\n";
}

/**
 * Escape XML special characters for OFX 2.x.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Sanitize text for OFX 1.02 SGML leaf tags (strips angle brackets and newlines).
 */
export function sanitizeOfxSgml(value: string): string {
  return value.replace(/[<>]/g, "").replace(/[\r\n]+/g, " ").trim();
}

/**
 * Unescape XML/HTML character entities found inside OFX/QFX tags.
 */
export function unescapeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Generate a deterministic OFX FITID for deduplication across accounting imports.
 */
export function generateFitId(
  date: string,
  amount: number,
  description: string,
  occurrenceIndex: number
): string {
  const digest = createHash("sha256")
    .update(`${date}|${formatAmount(amount)}|${description.trim()}|${occurrenceIndex}`)
    .digest("hex")
    .slice(0, 16)
    .toUpperCase();
  const datePart = date.replace(/[^0-9]/g, "").slice(0, 8) || "00000000";
  return `${datePart}${digest}`;
}
