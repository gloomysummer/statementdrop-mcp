import type {
  DiscrepancyRow,
  ReconciliationInputTransaction,
  ReconciliationResult,
} from "../types.js";
import { formatAmount, fromCents, toCents } from "../utils/format.js";

export interface CheckBalanceOptions {
  transactions: ReconciliationInputTransaction[];
  openingBalance?: number;
  closingBalance?: number;
  tolerance?: number;
}

interface NormalizedRow {
  rowNumber: number;
  date: string;
  description: string;
  amountCents: number;
  balanceCents: number | null;
}

function countRunningMismatches(
  rows: NormalizedRow[],
  toleranceCents: number
): number {
  let mismatches = 0;
  let prevBalCents: number | null = null;
  for (const row of rows) {
    if (row.balanceCents !== null) {
      if (prevBalCents !== null) {
        const expected = prevBalCents + row.amountCents;
        if (Math.abs(row.balanceCents - expected) > toleranceCents) {
          mismatches++;
        }
      }
      prevBalCents = row.balanceCents;
    } else if (prevBalCents !== null) {
      prevBalCents += row.amountCents;
    }
  }
  return mismatches;
}

/**
 * Determine chronological direction (ascending vs descending) using running balances and ISO dates.
 */
function orderTransactionsChronologically(
  rows: NormalizedRow[],
  toleranceCents: number
): { ordered: NormalizedRow[]; detectedOrder: "ascending" | "descending" | "unknown" } {
  if (rows.length < 2) {
    return { ordered: rows, detectedOrder: "unknown" };
  }

  const withBal = rows.filter((r) => r.balanceCents !== null);
  if (withBal.length >= 2) {
    const ascMismatches = countRunningMismatches(rows, toleranceCents);
    const reversed = [...rows].reverse();
    const descMismatches = countRunningMismatches(reversed, toleranceCents);

    if (descMismatches < ascMismatches) {
      return { ordered: reversed, detectedOrder: "descending" };
    }
    if (ascMismatches < descMismatches) {
      return { ordered: rows, detectedOrder: "ascending" };
    }
  }

  // Fallback to ISO date comparison when dates exist
  const dated = rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date));
  if (dated.length >= 2) {
    const first = dated[0].date;
    const last = dated[dated.length - 1].date;
    if (first > last) {
      return { ordered: [...rows].reverse(), detectedOrder: "descending" };
    }
    if (first < last) {
      return { ordered: rows, detectedOrder: "ascending" };
    }
  }

  return { ordered: rows, detectedOrder: "ascending" };
}

/**
 * Strictly verify statement reconciliation:
 *   Opening Balance + sum(Credits) - sum(Debits) === Closing Balance
 * Also validates every row's running balance when present, isolating exact discrepancy rows.
 */
export function checkStatementBalance(
  options: CheckBalanceOptions
): ReconciliationResult {
  const tolerance = options.tolerance !== undefined ? Math.max(0, options.tolerance) : 0;
  const toleranceCents = toCents(tolerance);

  const normalizedRows: NormalizedRow[] = options.transactions.map((t, idx) => ({
    rowNumber: t.rowNumber ?? idx + 1,
    date: t.date ?? "",
    description: t.description ?? `(Row ${t.rowNumber ?? idx + 1})`,
    amountCents: toCents(t.amount),
    balanceCents: t.balance != null && Number.isFinite(t.balance) ? toCents(t.balance) : null,
  }));

  const { ordered, detectedOrder } = orderTransactionsChronologically(
    normalizedRows,
    toleranceCents
  );

  let totalCreditsCents = 0;
  let totalDebitsCents = 0;
  let netChangeCents = 0;

  for (const row of ordered) {
    netChangeCents += row.amountCents;
    if (row.amountCents > 0) {
      totalCreditsCents += row.amountCents;
    } else if (row.amountCents < 0) {
      totalDebitsCents += Math.abs(row.amountCents);
    }
  }

  const firstWithBal = ordered.find((r) => r.balanceCents !== null);
  const lastWithBal = [...ordered].reverse().find((r) => r.balanceCents !== null);

  let openingCents: number | null = null;
  let openingBalanceSource: ReconciliationResult["openingBalanceSource"] = "missing";

  if (options.openingBalance !== undefined && Number.isFinite(options.openingBalance)) {
    openingCents = toCents(options.openingBalance);
    openingBalanceSource = "provided";
  } else if (firstWithBal && firstWithBal.balanceCents !== null) {
    // Infer opening balance from first chronological row that carries a running balance
    let prefixSum = 0;
    for (const r of ordered) {
      prefixSum += r.amountCents;
      if (r === firstWithBal) break;
    }
    openingCents = firstWithBal.balanceCents - prefixSum;
    openingBalanceSource = "inferred_from_running_balance";
  }

  let reportedClosingCents: number | null = null;
  let closingBalanceSource: ReconciliationResult["closingBalanceSource"] = "missing";

  if (options.closingBalance !== undefined && Number.isFinite(options.closingBalance)) {
    reportedClosingCents = toCents(options.closingBalance);
    closingBalanceSource = "provided";
  } else if (lastWithBal && lastWithBal.balanceCents !== null) {
    reportedClosingCents = lastWithBal.balanceCents;
    closingBalanceSource = "inferred_from_statement";
  }

  const expectedClosingCents =
    openingCents !== null ? openingCents + netChangeCents : null;
  const diffCents =
    expectedClosingCents !== null && reportedClosingCents !== null
      ? reportedClosingCents - expectedClosingCents
      : null;

  const overallBalanced =
    diffCents !== null ? Math.abs(diffCents) <= toleranceCents : false;

  // Row-by-row running balance audit
  const discrepancyRows: DiscrepancyRow[] = [];
  const rowsWithRunningBalance = ordered.filter((r) => r.balanceCents !== null);
  let runningBalancesBalanced: boolean | null = null;

  if (rowsWithRunningBalance.length > 0) {
    let cursorCents: number | null = openingCents;

    for (const row of ordered) {
      if (cursorCents === null) {
        if (row.balanceCents !== null) {
          cursorCents = row.balanceCents;
        }
        continue;
      }

      const expectedRowBal = cursorCents + row.amountCents;
      if (row.balanceCents !== null) {
        const deltaCents = row.balanceCents - expectedRowBal;
        if (Math.abs(deltaCents) > toleranceCents) {
          discrepancyRows.push({
            rowNumber: row.rowNumber,
            date: row.date,
            description: row.description,
            amount: fromCents(row.amountCents),
            previousBalance: fromCents(cursorCents),
            expectedBalance: fromCents(expectedRowBal),
            reportedBalance: fromCents(row.balanceCents),
            delta: fromCents(deltaCents),
          });
        }
        // Reset cursor to reported balance so a single missing row does not cascade
        cursorCents = row.balanceCents;
      } else {
        cursorCents = expectedRowBal;
      }
    }

    runningBalancesBalanced = discrepancyRows.length === 0;
  }

  const balanced =
    overallBalanced && (runningBalancesBalanced === null || runningBalancesBalanced);

  const diagnostics: string[] = [];

  if (detectedOrder === "descending") {
    diagnostics.push(
      "Detected reverse-chronological ordering (newest-first); transactions were normalized to oldest-first for running-balance verification."
    );
  }

  if (openingCents === null) {
    diagnostics.push(
      "Opening balance was not provided and could not be inferred (no running Balance column found). Pass 'openingBalance' to verify opening-to-closing reconciliation."
    );
  }
  if (reportedClosingCents === null) {
    diagnostics.push(
      "Closing balance was not provided and could not be inferred. Pass 'closingBalance' to complete reconciliation."
    );
  }

  if (diffCents !== null) {
    if (overallBalanced && discrepancyRows.length === 0) {
      diagnostics.push(
        `Statement reconciles cleanly: ${formatAmount(fromCents(openingCents!))} + ${formatAmount(fromCents(totalCreditsCents))} (credits) - ${formatAmount(fromCents(totalDebitsCents))} (debits) = ${formatAmount(fromCents(reportedClosingCents!))}.`
      );
    } else if (!overallBalanced) {
      diagnostics.push(
        `Overall balance mismatch of ${formatAmount(fromCents(diffCents))}: expected closing balance ${formatAmount(fromCents(expectedClosingCents!))}, reported ${formatAmount(fromCents(reportedClosingCents!))}.`
      );
    }
  }

  for (const d of discrepancyRows) {
    diagnostics.push(
      `Discrepancy at row ${d.rowNumber} (${d.date || "no date"} — ${d.description}): previous ${formatAmount(d.previousBalance)} + (${formatAmount(d.amount)}) = expected ${formatAmount(d.expectedBalance)}, reported ${formatAmount(d.reportedBalance)} (delta ${formatAmount(d.delta)}).`
    );
  }

  return {
    balanced,
    overallBalanced,
    runningBalancesBalanced,
    detectedOrder,
    transactionCount: ordered.length,
    openingBalance: openingCents !== null ? fromCents(openingCents) : null,
    openingBalanceSource,
    totalCredits: fromCents(totalCreditsCents),
    totalDebits: fromCents(totalDebitsCents),
    netChange: fromCents(netChangeCents),
    expectedClosingBalance:
      expectedClosingCents !== null ? fromCents(expectedClosingCents) : null,
    reportedClosingBalance:
      reportedClosingCents !== null ? fromCents(reportedClosingCents) : null,
    closingBalanceSource,
    difference: diffCents !== null ? fromCents(diffCents) : null,
    tolerance,
    discrepancyRows,
    diagnostics,
  };
}
