export interface NormalizedTransaction {
  rowNumber: number;
  date: string; // YYYY-MM-DD when parseable, otherwise raw string
  rawDate: string;
  description: string;
  memo?: string;
  amount: number; // signed: positive = credit/inflow, negative = debit/outflow
  debit: number | null; // positive magnitude when outflow, else null
  credit: number | null; // positive magnitude when inflow, else null
  balance: number | null;
  type?: string;
  reference?: string;
  category?: string;
  checkNum?: string;
  cleared?: string;
}

export interface DetectedCsvColumns {
  date: string | null;
  description: string | null;
  memo: string | null;
  amount: string | null;
  debit: string | null;
  credit: string | null;
  balance: string | null;
  type: string | null;
  reference: string | null;
}

export interface StatementSummary {
  transactionCount: number;
  totalCredits: number;
  totalDebits: number;
  netChange: number;
  openingBalanceInferred: number | null;
  closingBalanceInferred: number | null;
  dateRange: {
    start: string | null;
    end: string | null;
  };
  warnings: string[];
}

export interface ParsedCsvResult {
  delimiter: string;
  headerRowIndex: number;
  headers: string[];
  detectedColumns: DetectedCsvColumns;
  transactions: NormalizedTransaction[];
  summary: StatementSummary;
}

export type OfxVersion = "1.02" | "2.2";
export type OfxAccountType =
  | "CHECKING"
  | "SAVINGS"
  | "MONEYMRKT"
  | "CREDITLINE"
  | "CREDITCARD";

export interface CsvToOfxOptions {
  version?: OfxVersion;
  bankId?: string;
  accountId?: string;
  accountType?: OfxAccountType;
  currency?: string;
  ledgerBalance?: number;
  dateFormat?: "auto" | "MDY" | "DMY";
}

export interface OfxMetadata {
  version: string;
  bankId: string | null;
  accountId: string | null;
  accountType: string | null;
  currency: string | null;
  dateStart: string | null;
  dateEnd: string | null;
  ledgerBalance: number | null;
  ledgerBalanceDate: string | null;
  availableBalance: number | null;
  transactionCount: number;
}

export interface ParsedOfxResult {
  metadata: OfxMetadata;
  transactions: NormalizedTransaction[];
  csv: string;
  summary: StatementSummary;
}

export interface ParsedQifResult {
  accountType: string;
  transactions: NormalizedTransaction[];
  csv: string;
  summary: StatementSummary;
}

export interface ReconciliationInputTransaction {
  rowNumber?: number;
  date?: string;
  description?: string;
  amount: number;
  balance?: number | null;
}

export interface DiscrepancyRow {
  rowNumber: number;
  date: string;
  description: string;
  amount: number;
  previousBalance: number;
  expectedBalance: number;
  reportedBalance: number;
  delta: number;
}

export interface ReconciliationResult {
  balanced: boolean;
  overallBalanced: boolean;
  runningBalancesBalanced: boolean | null;
  detectedOrder: "ascending" | "descending" | "unknown";
  transactionCount: number;
  openingBalance: number | null;
  openingBalanceSource: "provided" | "inferred_from_running_balance" | "missing";
  totalCredits: number;
  totalDebits: number;
  netChange: number;
  expectedClosingBalance: number | null;
  reportedClosingBalance: number | null;
  closingBalanceSource: "provided" | "inferred_from_statement" | "missing";
  difference: number | null;
  tolerance: number;
  discrepancyRows: DiscrepancyRow[];
  diagnostics: string[];
}
