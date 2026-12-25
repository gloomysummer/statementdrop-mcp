import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { parseBankCsv } from "./parsers/csv.js";
import { csvToOfx, parseOfxToCsv } from "./parsers/ofx.js";
import { parseQifToCsv } from "./parsers/qif.js";
import { checkStatementBalance } from "./parsers/reconcile.js";
import type { ReconciliationInputTransaction } from "./types.js";
import { resolveTextInput } from "./utils/format.js";

export const SERVER_NAME = "statementdrop-mcp";
export const SERVER_VERSION = "0.2.0";

function jsonResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

export function createStatementDropServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  // 1. parse_bank_csv
  server.tool(
    "parse_bank_csv",
    "Parse a bank statement CSV locally (zero upload). Auto-detects delimiter and Date, Description, Amount, Debit, Credit, and Balance columns, returning standardized JSON transactions and reconciliation summary.",
    {
      csvContent: z
        .string()
        .optional()
        .describe("Raw CSV text of the bank statement. Provide either csvContent or filePath."),
      filePath: z
        .string()
        .optional()
        .describe("Absolute or relative local path to a CSV bank statement file."),
      dateFormat: z
        .enum(["auto", "MDY", "DMY"])
        .optional()
        .default("auto")
        .describe("Hint for ambiguous slash/dash dates (auto-inferred by default)."),
      delimiter: z
        .string()
        .max(1)
        .optional()
        .describe("Optional single-character CSV delimiter override (e.g. ',' or ';')."),
    },
    async ({ csvContent, filePath, dateFormat, delimiter }) => {
      try {
        const text = resolveTextInput(csvContent, filePath, "csvContent");
        const result = parseBankCsv(text, { dateFormat, delimiter });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 2. csv_to_ofx
  server.tool(
    "csv_to_ofx",
    "Convert a bank statement CSV locally into standard OFX 1.02 (SGML) or OFX 2.2 (XML) ready for QuickBooks, Xero, Quicken, or GnuCash. Generates deterministic FITIDs to prevent duplicate imports.",
    {
      csvContent: z
        .string()
        .optional()
        .describe("Raw CSV text of the bank statement. Provide either csvContent or filePath."),
      filePath: z
        .string()
        .optional()
        .describe("Local path to a CSV bank statement file."),
      version: z
        .enum(["1.02", "2.2"])
        .optional()
        .default("1.02")
        .describe("OFX format version: '1.02' (SGML, widest legacy support) or '2.2' (XML)."),
      bankId: z
        .string()
        .optional()
        .default("000000000")
        .describe("Bank routing number / sort code (BANKID)."),
      accountId: z
        .string()
        .optional()
        .default("0000000000")
        .describe("Account identifier or masked account number (ACCTID)."),
      accountType: z
        .enum(["CHECKING", "SAVINGS", "MONEYMRKT", "CREDITLINE", "CREDITCARD"])
        .optional()
        .default("CHECKING")
        .describe("OFX account type (CREDITCARD emits CCSTMTRS; bank types emit STMTRS)."),
      currency: z
        .string()
        .length(3)
        .optional()
        .default("USD")
        .describe("3-letter ISO-4217 currency code (e.g. USD, EUR, GBP)."),
      ledgerBalance: z
        .number()
        .optional()
        .describe("Optional closing ledger balance override; auto-inferred from Balance column if omitted."),
      dateFormat: z
        .enum(["auto", "MDY", "DMY"])
        .optional()
        .default("auto")
        .describe("Date format hint for CSV parsing."),
    },
    async ({
      csvContent,
      filePath,
      version,
      bankId,
      accountId,
      accountType,
      currency,
      ledgerBalance,
      dateFormat,
    }) => {
      try {
        const text = resolveTextInput(csvContent, filePath, "csvContent");
        const result = csvToOfx(text, {
          version,
          bankId,
          accountId,
          accountType,
          currency,
          ledgerBalance,
          dateFormat,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 3. ofx_to_csv
  server.tool(
    "ofx_to_csv",
    "Parse an OFX, QFX, or QBO bank/credit-card statement (OFX 1.x SGML or 2.x XML) locally and export clean RFC 4180 CSV alongside account metadata and ledger balance.",
    {
      ofxContent: z
        .string()
        .optional()
        .describe("Raw OFX/QFX/QBO text. Provide either ofxContent or filePath."),
      filePath: z
        .string()
        .optional()
        .describe("Local path to an .ofx, .qfx, or .qbo file."),
      includeMetadata: z
        .boolean()
        .optional()
        .default(true)
        .describe("Include parsed account metadata, ledger balance, and summary alongside the CSV."),
    },
    async ({ ofxContent, filePath, includeMetadata }) => {
      try {
        const text = resolveTextInput(ofxContent, filePath, "ofxContent");
        const result = parseOfxToCsv(text);
        if (!includeMetadata) {
          return jsonResult({ csv: result.csv, transactionCount: result.transactions.length });
        }
        return jsonResult({
          metadata: result.metadata,
          summary: result.summary,
          csv: result.csv,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 4. qif_to_csv
  server.tool(
    "qif_to_csv",
    "Parse a Quicken Interchange Format (.qif) statement locally (supporting Bank, CCard, Cash, splits, and Quicken apostrophe dates) and export clean RFC 4180 CSV.",
    {
      qifContent: z
        .string()
        .optional()
        .describe("Raw QIF text. Provide either qifContent or filePath."),
      filePath: z
        .string()
        .optional()
        .describe("Local path to a .qif file."),
      dateFormat: z
        .enum(["auto", "MDY", "DMY"])
        .optional()
        .default("auto")
        .describe("Date format hint for ambiguous QIF dates (auto-inferred by default)."),
    },
    async ({ qifContent, filePath, dateFormat }) => {
      try {
        const text = resolveTextInput(qifContent, filePath, "qifContent");
        const result = parseQifToCsv(text, { dateFormat });
        return jsonResult({
          accountType: result.accountType,
          summary: result.summary,
          csv: result.csv,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 5. check_statement_balance
  server.tool(
    "check_statement_balance",
    "Verify statement balance reconciliation locally using exact integer-cent math: Opening Balance + sum(Credits) - sum(Debits) == Closing Balance. Also audits running balances row-by-row to pinpoint exact discrepancy rows.",
    {
      transactions: z
        .array(
          z.object({
            rowNumber: z.number().int().optional(),
            date: z.string().optional(),
            description: z.string().optional(),
            amount: z.number().describe("Signed transaction amount (+ credit, - debit)."),
            balance: z.number().nullable().optional().describe("Optional running balance after this row."),
          })
        )
        .optional()
        .describe("Structured transactions array. Provide either transactions or one of csvContent/ofxContent/qifContent/filePath."),
      csvContent: z.string().optional().describe("Raw bank CSV text to parse and reconcile."),
      ofxContent: z.string().optional().describe("Raw OFX/QFX text to parse and reconcile."),
      qifContent: z.string().optional().describe("Raw QIF text to parse and reconcile."),
      filePath: z.string().optional().describe("Local path to a .csv, .ofx, .qfx, .qbo, or .qif file."),
      openingBalance: z
        .number()
        .optional()
        .describe("Statement opening balance (auto-inferred when a running Balance column is present)."),
      closingBalance: z
        .number()
        .optional()
        .describe("Statement closing balance (auto-inferred from Balance column or OFX LEDGERBAL when omitted)."),
      tolerance: z
        .number()
        .min(0)
        .optional()
        .default(0)
        .describe("Allowed rounding tolerance in currency units (default 0 for strict penny-exact reconciliation)."),
    },
    async ({
      transactions,
      csvContent,
      ofxContent,
      qifContent,
      filePath,
      openingBalance,
      closingBalance,
      tolerance,
    }) => {
      try {
        let txList: ReconciliationInputTransaction[] = [];
        let inferredClosing = closingBalance;

        if (transactions && transactions.length > 0) {
          txList = transactions;
        } else if (csvContent) {
          const parsed = parseBankCsv(csvContent);
          txList = parsed.transactions;
        } else if (ofxContent) {
          const parsed = parseOfxToCsv(ofxContent);
          txList = parsed.transactions;
          if (inferredClosing === undefined && parsed.metadata.ledgerBalance !== null) {
            inferredClosing = parsed.metadata.ledgerBalance;
          }
        } else if (qifContent) {
          const parsed = parseQifToCsv(qifContent);
          txList = parsed.transactions;
        } else if (filePath) {
          const text = resolveTextInput(undefined, filePath, "filePath");
          const lower = filePath.toLowerCase();
          if (lower.endsWith(".ofx") || lower.endsWith(".qfx") || lower.endsWith(".qbo") || /<OFX\b/i.test(text)) {
            const parsed = parseOfxToCsv(text);
            txList = parsed.transactions;
            if (inferredClosing === undefined && parsed.metadata.ledgerBalance !== null) {
              inferredClosing = parsed.metadata.ledgerBalance;
            }
          } else if (lower.endsWith(".qif") || /^!Type:/im.test(text)) {
            const parsed = parseQifToCsv(text);
            txList = parsed.transactions;
          } else {
            const parsed = parseBankCsv(text);
            txList = parsed.transactions;
          }
        } else {
          throw new Error(
            "Provide 'transactions' or one of 'csvContent', 'ofxContent', 'qifContent', or 'filePath'."
          );
        }

        const result = checkStatementBalance({
          transactions: txList,
          openingBalance,
          closingBalance: inferredClosing,
          tolerance,
        });

        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
