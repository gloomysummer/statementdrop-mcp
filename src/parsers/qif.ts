import type { NormalizedTransaction, ParsedQifResult } from "../types.js";
import {
  type DateFormatHint,
  buildCsv,
  formatAmount,
  fromCents,
  inferDateFormatFromSamples,
  normalizeDate,
  normalizeText,
  parseAmount,
  toCents,
} from "../utils/format.js";
import { buildStatementSummary } from "./csv.js";

interface RawQifRecord {
  date?: string;
  amountT?: string;
  amountU?: string;
  payee?: string;
  memo?: string;
  number?: string;
  category?: string;
  cleared?: string;
  splits: Array<{ category?: string; memo?: string; amount?: string }>;
}

/**
 * Parse Quicken Interchange Format (.qif) statements and export clean RFC 4180 CSV.
 */
export function parseQifToCsv(
  rawQif: string,
  options: { dateFormat?: DateFormatHint } = {}
): ParsedQifResult {
  const text = normalizeText(rawQif);
  if (!text.trim()) {
    throw new Error("QIF content is empty.");
  }

  const lines = text.split("\n");
  let accountType = "Bank";
  let inAccountHeaderBlock = false;
  const rawRecords: RawQifRecord[] = [];
  let current: RawQifRecord = { splits: [] };

  const hasRecordData = (rec: RawQifRecord): boolean =>
    Boolean(rec.date || rec.amountT || rec.amountU || rec.payee || rec.memo);

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;

    const code = line[0];
    const value = line.slice(1).trim();

    if (code === "!") {
      const header = line.slice(1).trim();
      if (/^Account$/i.test(header)) {
        inAccountHeaderBlock = true;
      } else if (/^Type:/i.test(header)) {
        accountType = header.slice(5).trim() || "Bank";
        inAccountHeaderBlock = false;
      }
      continue;
    }

    if (code === "^") {
      if (!inAccountHeaderBlock && hasRecordData(current)) {
        rawRecords.push(current);
      }
      inAccountHeaderBlock = false;
      current = { splits: [] };
      continue;
    }

    if (inAccountHeaderBlock) continue;

    switch (code) {
      case "D":
        current.date = value;
        break;
      case "T":
        current.amountT = value;
        break;
      case "U":
        current.amountU = value;
        break;
      case "P":
        current.payee = value;
        break;
      case "M":
        current.memo = current.memo ? `${current.memo} ${value}` : value;
        break;
      case "N":
        current.number = value;
        break;
      case "L":
        current.category = value;
        break;
      case "C":
        current.cleared = value;
        break;
      case "S":
        current.splits.push({ category: value });
        break;
      case "E": {
        const last = current.splits[current.splits.length - 1];
        if (last) last.memo = value;
        break;
      }
      case "$": {
        const last = current.splits[current.splits.length - 1];
        if (last) last.amount = value;
        break;
      }
      default:
        // Ignore address lines (A) or unknown non-transaction codes
        break;
    }
  }

  if (!inAccountHeaderBlock && hasRecordData(current)) {
    rawRecords.push(current);
  }

  if (rawRecords.length === 0) {
    throw new Error("No valid QIF transactions found (expected records delimited by '^').");
  }

  const rawDates = rawRecords.map((r) => r.date ?? "").filter(Boolean);
  const effectiveHint: "MDY" | "DMY" =
    options.dateFormat && options.dateFormat !== "auto"
      ? options.dateFormat
      : inferDateFormatFromSamples(rawDates);

  const warnings: string[] = [];
  const transactions: NormalizedTransaction[] = [];

  for (let i = 0; i < rawRecords.length; i++) {
    const rec = rawRecords[i];
    const rowNumber = i + 1;
    const amount = parseAmount(rec.amountT ?? rec.amountU);

    if (amount === null) {
      warnings.push(`Skipped QIF record #${rowNumber}: missing or invalid amount (T/U field).`);
      continue;
    }

    const rawDate = rec.date ?? "";
    const date = rawDate ? (normalizeDate(rawDate, effectiveHint) ?? rawDate) : "";
    const description = rec.payee || rec.memo || "(No payee)";

    let memo = rec.memo && rec.memo !== description ? rec.memo : undefined;
    let category = rec.category;

    if (rec.splits.length > 0) {
      const splitSummary = rec.splits
        .map((s) => `${s.category ?? "Split"}:${s.amount ?? ""}${s.memo ? ` (${s.memo})` : ""}`)
        .join("; ");
      memo = memo ? `${memo} | Splits: ${splitSummary}` : `Splits: ${splitSummary}`;
      if (!category) {
        category = rec.splits.map((s) => s.category).filter(Boolean).join(" / ") || undefined;
      }
    }

    const debit = amount < 0 ? fromCents(Math.abs(toCents(amount))) : null;
    const credit = amount > 0 ? amount : null;

    transactions.push({
      rowNumber,
      date,
      rawDate,
      description,
      ...(memo ? { memo } : {}),
      amount,
      debit,
      credit,
      balance: null,
      ...(category ? { category } : {}),
      ...(rec.number ? { checkNum: rec.number } : {}),
      ...(rec.cleared ? { cleared: rec.cleared } : {}),
    });
  }

  const csvHeaders = [
    "Date",
    "Payee",
    "Memo",
    "Amount",
    "Debit",
    "Credit",
    "Category",
    "Number",
    "Cleared",
    "AccountType",
  ];

  const csvRows = transactions.map((tx) => [
    tx.date,
    tx.description,
    tx.memo ?? "",
    formatAmount(tx.amount),
    tx.debit !== null ? formatAmount(tx.debit) : "",
    tx.credit !== null ? formatAmount(tx.credit) : "",
    tx.category ?? "",
    tx.checkNum ?? "",
    tx.cleared ?? "",
    accountType,
  ]);

  const csv = buildCsv(csvHeaders, csvRows);

  return {
    accountType,
    transactions,
    csv,
    summary: buildStatementSummary(transactions, warnings),
  };
}
