import type {
  DetectedCsvColumns,
  NormalizedTransaction,
  ParsedCsvResult,
  StatementSummary,
} from "../types.js";
import {
  type DateFormatHint,
  fromCents,
  inferDateFormatFromSamples,
  normalizeDate,
  normalizeText,
  parseAmount,
  toCents,
} from "../utils/format.js";

/**
 * Parse RFC-4180 CSV text using the specified delimiter, supporting quoted multiline fields.
 */
export function parseRawCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  // Final cell / row
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }

  return rows;
}

/**
 * Detect the most likely delimiter among comma, semicolon, and tab.
 */
export function detectCsvDelimiter(text: string): string {
  const sampleLines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 12);

  const candidates = [",", ";", "\t"];
  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => parseRawCsvRows(line, delim)[0]?.length ?? 1);
    const multiColLines = counts.filter((c) => c >= 3);
    if (multiColLines.length === 0) continue;

    // Reward high consistency of column counts and higher column count
    const freq = new Map<number, number>();
    for (const c of multiColLines) {
      freq.set(c, (freq.get(c) ?? 0) + 1);
    }
    const maxConsistency = Math.max(...freq.values());
    const avgCols = multiColLines.reduce((a, b) => a + b, 0) / multiColLines.length;
    const score = maxConsistency * 10 + Math.min(avgCols, 12);

    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const COLUMN_SYNONYMS: Record<keyof DetectedCsvColumns, string[]> = {
  date: [
    "date",
    "transaction date",
    "trans date",
    "posting date",
    "posted date",
    "post date",
    "value date",
    "booking date",
    "completed date",
    "started date",
    "settlement date",
    "entry date",
  ],
  description: [
    "description",
    "details",
    "narrative",
    "payee",
    "merchant",
    "name",
    "counterparty",
    "particulars",
    "transaction details",
    "transaction description",
    "merchant name",
    "beneficiary",
    "title",
  ],
  memo: ["memo", "notes", "note", "comment", "additional info", "extended details"],
  amount: [
    "amount",
    "transaction amount",
    "net amount",
    "value",
    "sum",
    "total",
    "amount usd",
    "amount eur",
    "amount gbp",
  ],
  debit: [
    "debit",
    "debits",
    "withdrawal",
    "withdrawals",
    "money out",
    "paid out",
    "outflow",
    "charge",
    "charges",
    "debit amount",
    "spent",
  ],
  credit: [
    "credit",
    "credits",
    "deposit",
    "deposits",
    "money in",
    "paid in",
    "inflow",
    "credit amount",
    "received",
  ],
  balance: [
    "balance",
    "running balance",
    "ending balance",
    "closing balance",
    "account balance",
    "available balance",
    "ledger balance",
    "new balance",
  ],
  type: [
    "type",
    "transaction type",
    "trans type",
    "dr cr",
    "direction",
    "credit debit",
    "debit credit",
    "category",
  ],
  reference: [
    "reference",
    "ref",
    "check number",
    "check no",
    "cheque no",
    "fitid",
    "transaction id",
    "trans id",
    "id",
  ],
};

function matchColumns(headers: string[]): {
  detected: DetectedCsvColumns;
  indices: Record<keyof DetectedCsvColumns, number>;
  matchCount: number;
} {
  const normalizedHeaders = headers.map(normalizeHeader);
  const used = new Set<number>();

  const indices: Record<keyof DetectedCsvColumns, number> = {
    date: -1,
    description: -1,
    memo: -1,
    amount: -1,
    debit: -1,
    credit: -1,
    balance: -1,
    type: -1,
    reference: -1,
  };

  // Pass 1: exact match against synonym lists
  const keys = Object.keys(COLUMN_SYNONYMS) as Array<keyof DetectedCsvColumns>;
  for (const key of keys) {
    const syns = COLUMN_SYNONYMS[key];
    for (const syn of syns) {
      const idx = normalizedHeaders.findIndex((h, i) => !used.has(i) && h === syn);
      if (idx !== -1) {
        indices[key] = idx;
        used.add(idx);
        break;
      }
    }
  }

  // Pass 2: substring fallback for headers like "Amount (USD)" or "Posting Date"
  for (const key of keys) {
    if (indices[key] !== -1) continue;
    const syns = COLUMN_SYNONYMS[key];
    for (const syn of syns) {
      if (syn.length < 3) continue;
      const idx = normalizedHeaders.findIndex(
        (h, i) => !used.has(i) && (h.includes(syn) || syn.includes(h)) && h.length > 0
      );
      if (idx !== -1) {
        indices[key] = idx;
        used.add(idx);
        break;
      }
    }
  }

  const detected: DetectedCsvColumns = {
    date: indices.date !== -1 ? headers[indices.date] : null,
    description: indices.description !== -1 ? headers[indices.description] : null,
    memo: indices.memo !== -1 ? headers[indices.memo] : null,
    amount: indices.amount !== -1 ? headers[indices.amount] : null,
    debit: indices.debit !== -1 ? headers[indices.debit] : null,
    credit: indices.credit !== -1 ? headers[indices.credit] : null,
    balance: indices.balance !== -1 ? headers[indices.balance] : null,
    type: indices.type !== -1 ? headers[indices.type] : null,
    reference: indices.reference !== -1 ? headers[indices.reference] : null,
  };

  let matchCount = 0;
  if (indices.date !== -1) matchCount += 2;
  if (indices.description !== -1 || indices.memo !== -1) matchCount += 2;
  if (indices.amount !== -1 || indices.debit !== -1 || indices.credit !== -1) matchCount += 2;
  if (indices.balance !== -1) matchCount += 1;

  return { detected, indices, matchCount };
}

/**
 * Find the header row index (handles bank CSVs with 1–5 account metadata lines before headers).
 */
function findHeaderRow(rows: string[][]): {
  headerRowIndex: number;
  detected: DetectedCsvColumns;
  indices: Record<keyof DetectedCsvColumns, number>;
} {
  const maxProbe = Math.min(rows.length, 8);
  let bestIdx = 0;
  let bestMatch = matchColumns(rows[0] ?? []);

  for (let i = 1; i < maxProbe; i++) {
    const candidate = matchColumns(rows[i]);
    if (candidate.matchCount > bestMatch.matchCount) {
      bestIdx = i;
      bestMatch = candidate;
    }
  }

  return {
    headerRowIndex: bestIdx,
    detected: bestMatch.detected,
    indices: bestMatch.indices,
  };
}

/**
 * Compute aggregate statement summary from normalized transactions using exact integer cents.
 */
export function buildStatementSummary(
  transactions: NormalizedTransaction[],
  warnings: string[] = []
): StatementSummary {
  let creditCents = 0;
  let debitCents = 0;
  let netCents = 0;
  const isoDates: string[] = [];

  for (const tx of transactions) {
    const amtCents = toCents(tx.amount);
    netCents += amtCents;
    if (amtCents > 0) {
      creditCents += amtCents;
    } else if (amtCents < 0) {
      debitCents += Math.abs(amtCents);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) {
      isoDates.push(tx.date);
    }
  }

  isoDates.sort();

  // Infer opening/closing balances if running balance is present on first/last rows
  let openingBalanceInferred: number | null = null;
  let closingBalanceInferred: number | null = null;

  const withBalance = transactions.filter((t) => t.balance !== null);
  if (withBalance.length >= 1) {
    // Check chronological direction from balances if >= 2 rows
    let ordered = transactions;
    if (transactions.length >= 2) {
      const first = transactions[0];
      const second = transactions[1];
      if (first.balance !== null && second.balance !== null) {
        const ascDiff = Math.abs(toCents(first.balance) + toCents(second.amount) - toCents(second.balance));
        const descDiff = Math.abs(toCents(second.balance) + toCents(first.amount) - toCents(first.balance));
        if (descDiff < ascDiff) {
          ordered = [...transactions].reverse();
        }
      }
    }
    const firstOrdered = ordered.find((t) => t.balance !== null);
    const lastOrdered = [...ordered].reverse().find((t) => t.balance !== null);
    if (firstOrdered && firstOrdered.balance !== null) {
      openingBalanceInferred = fromCents(toCents(firstOrdered.balance) - toCents(firstOrdered.amount));
    }
    if (lastOrdered && lastOrdered.balance !== null) {
      closingBalanceInferred = fromCents(toCents(lastOrdered.balance));
    }
  }

  return {
    transactionCount: transactions.length,
    totalCredits: fromCents(creditCents),
    totalDebits: fromCents(debitCents),
    netChange: fromCents(netCents),
    openingBalanceInferred,
    closingBalanceInferred,
    dateRange: {
      start: isoDates[0] ?? null,
      end: isoDates[isoDates.length - 1] ?? null,
    },
    warnings,
  };
}

/**
 * Parse a bank statement CSV string into standardized transactions + column mapping + summary.
 */
export function parseBankCsv(
  rawCsv: string,
  options: { dateFormat?: DateFormatHint; delimiter?: string } = {}
): ParsedCsvResult {
  const text = normalizeText(rawCsv);
  if (!text.trim()) {
    throw new Error("CSV content is empty.");
  }

  const delimiter = options.delimiter ?? detectCsvDelimiter(text);
  const rows = parseRawCsvRows(text, delimiter);
  if (rows.length < 2) {
    throw new Error("CSV must contain a header row and at least one transaction row.");
  }

  const { headerRowIndex, detected, indices } = findHeaderRow(rows);
  const headers = rows[headerRowIndex];
  const dataRows = rows.slice(headerRowIndex + 1);
  const warnings: string[] = [];

  if (indices.amount === -1 && indices.debit === -1 && indices.credit === -1) {
    throw new Error(
      `Could not detect an Amount, Debit, or Credit column in headers: [${headers.join(", ")}]`
    );
  }
  if (indices.date === -1) {
    warnings.push("No Date column automatically detected; dates left empty.");
  }

  // Infer MDY vs DMY across all date cells when dateFormat is "auto"
  const rawDates =
    indices.date !== -1
      ? dataRows.map((r) => r[indices.date] ?? "").filter((d) => d.length > 0)
      : [];
  const effectiveDateHint: "MDY" | "DMY" =
    options.dateFormat && options.dateFormat !== "auto"
      ? options.dateFormat
      : inferDateFormatFromSamples(rawDates);

  const transactions: NormalizedTransaction[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const rowNumber = headerRowIndex + 2 + i; // 1-based line index in CSV

    const rawDate = indices.date !== -1 ? (row[indices.date] ?? "").trim() : "";
    const normalizedDate = rawDate ? (normalizeDate(rawDate, effectiveDateHint) ?? rawDate) : "";

    const rawDesc = indices.description !== -1 ? (row[indices.description] ?? "").trim() : "";
    const rawMemo = indices.memo !== -1 ? (row[indices.memo] ?? "").trim() : "";
    const description = rawDesc || rawMemo || "(No description)";
    const memo = rawDesc && rawMemo && rawMemo !== rawDesc ? rawMemo : undefined;

    const rawType = indices.type !== -1 ? (row[indices.type] ?? "").trim() : undefined;
    const rawRef = indices.reference !== -1 ? (row[indices.reference] ?? "").trim() : undefined;
    const balance =
      indices.balance !== -1 ? parseAmount(row[indices.balance]) : null;

    let amount: number | null = null;
    let debit: number | null = null;
    let credit: number | null = null;

    if (indices.debit !== -1 || indices.credit !== -1) {
      const parsedDebit = indices.debit !== -1 ? parseAmount(row[indices.debit]) : null;
      const parsedCredit = indices.credit !== -1 ? parseAmount(row[indices.credit]) : null;

      if (parsedDebit !== null || parsedCredit !== null) {
        const debitAbsCents = parsedDebit !== null ? Math.abs(toCents(parsedDebit)) : 0;
        const creditAbsCents = parsedCredit !== null ? Math.abs(toCents(parsedCredit)) : 0;
        const netCents = creditAbsCents - debitAbsCents;
        amount = fromCents(netCents);
        debit = debitAbsCents > 0 ? fromCents(debitAbsCents) : null;
        credit = creditAbsCents > 0 ? fromCents(creditAbsCents) : null;
      }
    }

    if (amount === null && indices.amount !== -1) {
      const parsedAmt = parseAmount(row[indices.amount]);
      if (parsedAmt !== null) {
        let signed = parsedAmt;
        // If Amount column is unsigned positive and Type column explicitly says DEBIT/DR/OUTFLOW, negate it
        if (
          signed > 0 &&
          rawType &&
          /^(debit|dr|withdrawal|outflow|charge|purchase|payment out)$/i.test(rawType)
        ) {
          signed = -signed;
        }
        amount = fromCents(toCents(signed));
        if (amount < 0) {
          debit = fromCents(Math.abs(toCents(amount)));
          credit = null;
        } else if (amount > 0) {
          credit = amount;
          debit = null;
        }
      }
    }

    if (amount === null) {
      // Skip non-transaction summary footer rows like "Total,,,"
      const joined = row.join(" ").toLowerCase();
      if (/total|opening balance|closing balance|summary/.test(joined)) {
        warnings.push(`Skipped non-transaction summary row ${rowNumber}.`);
        continue;
      }
      warnings.push(`Skipped row ${rowNumber}: could not parse numeric amount.`);
      continue;
    }

    transactions.push({
      rowNumber,
      date: normalizedDate,
      rawDate,
      description,
      ...(memo ? { memo } : {}),
      amount,
      debit,
      credit,
      balance,
      ...(rawType ? { type: rawType } : {}),
      ...(rawRef ? { reference: rawRef } : {}),
    });
  }

  return {
    delimiter,
    headerRowIndex,
    headers,
    detectedColumns: detected,
    transactions,
    summary: buildStatementSummary(transactions, warnings),
  };
}
