import type {
  CsvToOfxOptions,
  NormalizedTransaction,
  OfxAccountType,
  OfxMetadata,
  OfxVersion,
  ParsedOfxResult,
} from "../types.js";
import {
  buildCsv,
  escapeXml,
  formatAmount,
  fromCents,
  generateFitId,
  normalizeDate,
  normalizeText,
  parseAmount,
  sanitizeOfxSgml,
  toCents,
  toOfxDate,
  unescapeXml,
} from "../utils/format.js";
import { buildStatementSummary, parseBankCsv } from "./csv.js";

function inferOfxTrnType(tx: NormalizedTransaction): string {
  const combined = `${tx.type ?? ""} ${tx.description} ${tx.memo ?? ""}`.toLowerCase();
  if (/\bcheck\b|\bcheque\b/.test(combined)) return "CHECK";
  if (/\binterest\b|\bint\b/.test(combined)) return "INT";
  if (/\bfee\b|\bservice charge\b|\boverdraft\b/.test(combined)) return "FEE";
  if (/\batm\b|\bcash withdrawal\b/.test(combined)) return "ATM";
  if (/\bdirect dep\b|\bpayroll\b|\bsalary\b/.test(combined)) return "DIRECTDEP";
  if (/\btransfer\b|\bxfer\b|\bwire\b|\bach\b/.test(combined)) return "XFER";
  if (/\bpos\b|\bcard\b|\bdebit card\b/.test(combined)) return "POS";
  if (/\bdividend\b/.test(combined)) return "DIV";
  return tx.amount >= 0 ? "CREDIT" : "DEBIT";
}

function leaf(tag: string, value: string, isXml: boolean, indent: string): string {
  if (isXml) {
    return `${indent}<${tag}>${escapeXml(value)}</${tag}>`;
  }
  return `${indent}<${tag}>${sanitizeOfxSgml(value)}`;
}

/**
 * Convert bank statement CSV data into standard OFX 1.02 (SGML) or OFX 2.2 (XML).
 */
export function csvToOfx(
  rawCsv: string,
  options: CsvToOfxOptions = {}
): {
  ofx: string;
  version: OfxVersion;
  metadata: OfxMetadata;
  transactionCount: number;
  warnings: string[];
} {
  const parsed = parseBankCsv(rawCsv, { dateFormat: options.dateFormat });
  if (parsed.transactions.length === 0) {
    throw new Error("No valid transactions found in CSV to convert to OFX.");
  }

  const version: OfxVersion = options.version ?? "1.02";
  const isXml = version === "2.2";
  const bankId = (options.bankId ?? "000000000").trim();
  const accountId = (options.accountId ?? "0000000000").trim();
  const accountType: OfxAccountType = options.accountType ?? "CHECKING";
  const currency = (options.currency ?? "USD").trim().toUpperCase();
  const isCreditCard = accountType === "CREDITCARD";

  const isoDates = parsed.transactions
    .map((t) => t.date)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const todayIso = new Date().toISOString().slice(0, 10);
  const dtStartIso = isoDates[0] ?? todayIso;
  const dtEndIso = isoDates[isoDates.length - 1] ?? todayIso;
  const dtServer = toOfxDate(todayIso);
  const dtStart = toOfxDate(dtStartIso);
  const dtEnd = toOfxDate(dtEndIso);

  const ledgerBalance =
    options.ledgerBalance !== undefined
      ? fromCents(toCents(options.ledgerBalance))
      : parsed.summary.closingBalanceInferred ?? parsed.summary.netChange;

  // Deterministic FITIDs with duplicate-occurrence counter
  const seenKeys = new Map<string, number>();
  const txBlocks: string[] = [];

  for (const tx of parsed.transactions) {
    const trnType = inferOfxTrnType(tx);
    const dtPosted = toOfxDate(tx.date || todayIso);
    const trnAmt = formatAmount(tx.amount);
    const dedupKey = `${dtPosted}|${trnAmt}|${tx.description}`;
    const count = (seenKeys.get(dedupKey) ?? 0) + 1;
    seenKeys.set(dedupKey, count);

    const fitId =
      tx.reference && tx.reference.length >= 4
        ? tx.reference.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32)
        : generateFitId(tx.date || todayIso, tx.amount, tx.description, count);

    // OFX spec recommends NAME <= 32 chars; overflow goes cleanly into MEMO
    const cleanDesc = tx.description.trim();
    const nameField = cleanDesc.slice(0, 32);
    const memoParts: string[] = [];
    if (cleanDesc.length > 32) memoParts.push(cleanDesc);
    if (tx.memo) memoParts.push(tx.memo.trim());
    const memoField = memoParts.join(" | ").slice(0, 255);

    const lines = [
      "          <STMTTRN>",
      leaf("TRNTYPE", trnType, isXml, "            "),
      leaf("DTPOSTED", dtPosted, isXml, "            "),
      leaf("TRNAMT", trnAmt, isXml, "            "),
      leaf("FITID", fitId, isXml, "            "),
      leaf("NAME", nameField, isXml, "            "),
    ];
    if (memoField) {
      lines.push(leaf("MEMO", memoField, isXml, "            "));
    }
    if (tx.checkNum) {
      lines.push(leaf("CHECKNUM", tx.checkNum, isXml, "            "));
    }
    lines.push("          </STMTTRN>");
    txBlocks.push(lines.join("\n"));
  }

  const headerLines = isXml
    ? [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>',
      ]
    : [
        "OFXHEADER:100",
        "DATA:OFXSGML",
        "VERSION:102",
        "SECURITY:NONE",
        "ENCODING:USASCII",
        "CHARSET:1252",
        "COMPRESSION:NONE",
        "OLDFILEUID:NONE",
        "NEWFILEUID:NONE",
        "",
      ];

  const msgSetTag = isCreditCard ? "CREDITCARDMSGSRSV1" : "BANKMSGSRSV1";
  const trnRsTag = isCreditCard ? "CCSTMTTRNRS" : "STMTTRNRS";
  const stmtRsTag = isCreditCard ? "CCSTMTRS" : "STMTRS";
  const acctFromBlock = isCreditCard
    ? [
        "        <CCACCTFROM>",
        leaf("ACCTID", accountId, isXml, "          "),
        "        </CCACCTFROM>",
      ]
    : [
        "        <BANKACCTFROM>",
        leaf("BANKID", bankId, isXml, "          "),
        leaf("ACCTID", accountId, isXml, "          "),
        leaf("ACCTTYPE", accountType, isXml, "          "),
        "        </BANKACCTFROM>",
      ];

  const bodyLines = [
    "<OFX>",
    "  <SIGNONMSGSRSV1>",
    "    <SONRS>",
    "      <STATUS>",
    leaf("CODE", "0", isXml, "        "),
    leaf("SEVERITY", "INFO", isXml, "        "),
    "      </STATUS>",
    leaf("DTSERVER", dtServer, isXml, "      "),
    leaf("LANGUAGE", "ENG", isXml, "      "),
    "    </SONRS>",
    "  </SIGNONMSGSRSV1>",
    `  <${msgSetTag}>`,
    `    <${trnRsTag}>`,
    leaf("TRNUID", "1001", isXml, "      "),
    "      <STATUS>",
    leaf("CODE", "0", isXml, "        "),
    leaf("SEVERITY", "INFO", isXml, "        "),
    "      </STATUS>",
    `      <${stmtRsTag}>`,
    leaf("CURDEF", currency, isXml, "        "),
    ...acctFromBlock,
    "        <BANKTRANLIST>",
    leaf("DTSTART", dtStart, isXml, "          "),
    leaf("DTEND", dtEnd, isXml, "          "),
    ...txBlocks,
    "        </BANKTRANLIST>",
    "        <LEDGERBAL>",
    leaf("BALAMT", formatAmount(ledgerBalance), isXml, "          "),
    leaf("DTASOF", dtEnd, isXml, "          "),
    "        </LEDGERBAL>",
    `      </${stmtRsTag}>`,
    `    </${trnRsTag}>`,
    `  </${msgSetTag}>`,
    "</OFX>",
    "",
  ];

  const ofx = [...headerLines, ...bodyLines].join("\n");

  const metadata: OfxMetadata = {
    version,
    bankId: isCreditCard ? null : bankId,
    accountId,
    accountType,
    currency,
    dateStart: dtStartIso,
    dateEnd: dtEndIso,
    ledgerBalance,
    ledgerBalanceDate: dtEndIso,
    availableBalance: null,
    transactionCount: parsed.transactions.length,
  };

  return {
    ofx,
    version,
    metadata,
    transactionCount: parsed.transactions.length,
    warnings: parsed.summary.warnings,
  };
}

/**
 * Extract the value of a single OFX leaf tag (handles both SGML unclosed tags and XML closed tags).
 */
function extractTag(block: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}>\\s*([^<\\r\\n]+)`, "i");
  const match = re.exec(block);
  if (!match) return null;
  const val = unescapeXml(match[1].trim());
  return val.length > 0 ? val : null;
}

/**
 * Extract a container block like <LEDGERBAL>...</LEDGERBAL>.
 */
function extractSection(text: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, "i");
  const match = re.exec(text);
  return match ? match[1] : null;
}

/**
 * Parse OFX / QFX / QBO content (1.x SGML or 2.x XML) and export a clean RFC 4180 CSV.
 */
export function parseOfxToCsv(rawOfx: string): ParsedOfxResult {
  const text = normalizeText(rawOfx);
  if (!/<OFX\b/i.test(text) && !/<STMTTRN\b/i.test(text)) {
    throw new Error("Input does not appear to be a valid OFX/QFX/QBO statement (missing <OFX> or <STMTTRN> tags).");
  }

  const versionMatch = /VERSION[:="]+(\d+(?:\.\d+)?)/i.exec(text);
  const rawVersion = versionMatch ? versionMatch[1] : "unknown";

  const isCreditCard = /<CCSTMTRS\b/i.test(text) || /<CCACCTFROM\b/i.test(text);
  const currency = extractTag(text, "CURDEF");
  const bankId = extractTag(text, "BANKID");
  const accountId = extractTag(text, "ACCTID");
  const accountType = extractTag(text, "ACCTTYPE") ?? (isCreditCard ? "CREDITCARD" : null);

  const tranList = extractSection(text, "BANKTRANLIST") ?? text;
  const rawDtStart = extractTag(tranList, "DTSTART");
  const rawDtEnd = extractTag(tranList, "DTEND");

  const ledgerSection = extractSection(text, "LEDGERBAL");
  const ledgerBalance = ledgerSection ? parseAmount(extractTag(ledgerSection, "BALAMT")) : null;
  const rawLedgerDate = ledgerSection ? extractTag(ledgerSection, "DTASOF") : null;

  const availSection = extractSection(text, "AVAILBAL");
  const availableBalance = availSection ? parseAmount(extractTag(availSection, "BALAMT")) : null;

  // Match every <STMTTRN>...</STMTTRN> block (also tolerates unclosed final STMTTRN in malformed SGML)
  const stmtMatches = [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)];
  const warnings: string[] = [];
  const transactions: NormalizedTransaction[] = [];

  for (let i = 0; i < stmtMatches.length; i++) {
    const block = stmtMatches[i][1];
    const rowNumber = i + 1;

    const rawDate = extractTag(block, "DTPOSTED") ?? extractTag(block, "DTUSER") ?? "";
    const date = rawDate ? (normalizeDate(rawDate) ?? rawDate) : "";
    const trnType = extractTag(block, "TRNTYPE") ?? "";
    const rawAmt = extractTag(block, "TRNAMT");
    const amount = parseAmount(rawAmt);

    if (amount === null) {
      warnings.push(`Skipped STMTTRN #${rowNumber}: missing or invalid <TRNAMT>.`);
      continue;
    }

    const name = extractTag(block, "NAME") ?? extractTag(block, "PAYEE") ?? "";
    const memo = extractTag(block, "MEMO") ?? "";
    const description = name || memo || "(No description)";
    const fitId = extractTag(block, "FITID") ?? "";
    const checkNum = extractTag(block, "CHECKNUM") ?? extractTag(block, "REFNUM") ?? "";

    const debit = amount < 0 ? fromCents(Math.abs(toCents(amount))) : null;
    const credit = amount > 0 ? amount : null;

    transactions.push({
      rowNumber,
      date,
      rawDate,
      description,
      ...(memo && memo !== description ? { memo } : {}),
      amount,
      debit,
      credit,
      balance: null,
      ...(trnType ? { type: trnType } : {}),
      ...(fitId ? { reference: fitId } : {}),
      ...(checkNum ? { checkNum } : {}),
    });
  }

  const csvHeaders = [
    "Date",
    "Type",
    "Description",
    "Memo",
    "Amount",
    "Debit",
    "Credit",
    "FITID",
    "CheckNum",
    "Currency",
  ];

  const csvRows = transactions.map((tx) => [
    tx.date,
    tx.type ?? "",
    tx.description,
    tx.memo ?? "",
    formatAmount(tx.amount),
    tx.debit !== null ? formatAmount(tx.debit) : "",
    tx.credit !== null ? formatAmount(tx.credit) : "",
    tx.reference ?? "",
    tx.checkNum ?? "",
    currency ?? "",
  ]);

  const csv = buildCsv(csvHeaders, csvRows);
  const summary = buildStatementSummary(transactions, warnings);
  if (ledgerBalance !== null) {
    summary.closingBalanceInferred = ledgerBalance;
  }

  const metadata: OfxMetadata = {
    version: rawVersion,
    bankId,
    accountId,
    accountType,
    currency,
    dateStart: rawDtStart ? (normalizeDate(rawDtStart) ?? rawDtStart) : summary.dateRange.start,
    dateEnd: rawDtEnd ? (normalizeDate(rawDtEnd) ?? rawDtEnd) : summary.dateRange.end,
    ledgerBalance,
    ledgerBalanceDate: rawLedgerDate ? (normalizeDate(rawLedgerDate) ?? rawLedgerDate) : null,
    availableBalance,
    transactionCount: transactions.length,
  };

  return {
    metadata,
    transactions,
    csv,
    summary,
  };
}
