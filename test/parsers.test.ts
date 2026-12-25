import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBankCsv } from "../src/parsers/csv.js";
import { csvToOfx, parseOfxToCsv } from "../src/parsers/ofx.js";
import { parseQifToCsv } from "../src/parsers/qif.js";
import { checkStatementBalance } from "../src/parsers/reconcile.js";

describe("parse_bank_csv", () => {
  it("parses standard bank CSV with split Debit/Credit and Balance columns", () => {
    const csv = [
      "Account Summary,Checking ****4821",
      "Date,Description,Debit,Credit,Balance",
      "03/01/2026,Acme Payroll Direct Deposit,,3200.00,4200.00",
      '03/02/2026,"Whole Foods Market, Austin",128.45,,4071.55',
      "03/05/2026,AWS Cloud Services,71.55,,4000.00",
    ].join("\n");

    const res = parseBankCsv(csv);
    assert.equal(res.delimiter, ",");
    assert.equal(res.headerRowIndex, 1);
    assert.equal(res.detectedColumns.date, "Date");
    assert.equal(res.detectedColumns.description, "Description");
    assert.equal(res.detectedColumns.debit, "Debit");
    assert.equal(res.detectedColumns.credit, "Credit");
    assert.equal(res.detectedColumns.balance, "Balance");
    assert.equal(res.transactions.length, 3);
    assert.equal(res.transactions[0].date, "2026-03-01");
    assert.equal(res.transactions[0].amount, 3200);
    assert.equal(res.transactions[1].description, "Whole Foods Market, Austin");
    assert.equal(res.transactions[1].amount, -128.45);
    assert.equal(res.transactions[1].debit, 128.45);
    assert.equal(res.summary.totalCredits, 3200);
    assert.equal(res.summary.totalDebits, 200);
    assert.equal(res.summary.netChange, 3000);
    assert.equal(res.summary.openingBalanceInferred, 1000);
    assert.equal(res.summary.closingBalanceInferred, 4000);
  });

  it("parses European semicolon-delimited CSV with comma decimals and DMY dates", () => {
    const csv = [
      "Booking Date;Counterparty;Amount;Running Balance",
      "15/03/2026;REWE Supermarkt;-42,30 €;1.257,70 €",
      "18/03/2026;SEPA Salary;2.500,00 €;3.757,70 €",
    ].join("\n");

    const res = parseBankCsv(csv);
    assert.equal(res.delimiter, ";");
    assert.equal(res.transactions.length, 2);
    assert.equal(res.transactions[0].date, "2026-03-15");
    assert.equal(res.transactions[0].amount, -42.3);
    assert.equal(res.transactions[0].balance, 1257.7);
    assert.equal(res.transactions[1].date, "2026-03-18");
    assert.equal(res.transactions[1].amount, 2500);
    assert.equal(res.summary.openingBalanceInferred, 1300);
    assert.equal(res.summary.closingBalanceInferred, 3757.7);
  });
});

describe("csv_to_ofx and ofx_to_csv", () => {
  const sampleCsv = [
    "Date,Description,Amount,Balance",
    "2026-03-01,Stripe Payout,1500.00,2500.00",
    "2026-03-02,AT&T Wireless <AutoPay>,-85.40,2414.60",
    "2026-03-04,Monthly Maintenance Fee,-12.00,2402.60",
  ].join("\n");

  it("converts CSV to OFX 1.02 SGML and round-trips cleanly back to CSV", () => {
    const generated = csvToOfx(sampleCsv, {
      version: "1.02",
      bankId: "021000021",
      accountId: "99887766",
      accountType: "CHECKING",
      currency: "USD",
    });

    assert.equal(generated.version, "1.02");
    assert.equal(generated.transactionCount, 3);
    assert.match(generated.ofx, /OFXHEADER:100/);
    assert.match(generated.ofx, /VERSION:102/);
    assert.match(generated.ofx, /<BANKID>021000021/);
    assert.match(generated.ofx, /<ACCTID>99887766/);
    assert.match(generated.ofx, /<BALAMT>2402\.60/);

    const roundTrip = parseOfxToCsv(generated.ofx);
    assert.equal(roundTrip.metadata.bankId, "021000021");
    assert.equal(roundTrip.metadata.accountId, "99887766");
    assert.equal(roundTrip.metadata.currency, "USD");
    assert.equal(roundTrip.metadata.ledgerBalance, 2402.6);
    assert.equal(roundTrip.transactions.length, 3);
    assert.equal(roundTrip.transactions[0].amount, 1500);
    assert.equal(roundTrip.transactions[1].amount, -85.4);
    assert.equal(roundTrip.transactions[2].type, "FEE");
    assert.match(roundTrip.csv, /^Date,Type,Description,Memo,Amount,Debit,Credit,FITID,CheckNum,Currency\n/);
    assert.match(roundTrip.csv, /2026-03-01,CREDIT,Stripe Payout,,1500\.00,,1500\.00,/);
  });

  it("converts CSV to OFX 2.2 XML for CREDITCARD accounts with proper XML escaping", () => {
    const generated = csvToOfx(sampleCsv, {
      version: "2.2",
      accountId: "4111-XXXX-XXXX-1111",
      accountType: "CREDITCARD",
      currency: "EUR",
    });

    assert.match(generated.ofx, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(generated.ofx, /<CREDITCARDMSGSRSV1>/);
    assert.match(generated.ofx, /<CCSTMTRS>/);
    assert.match(generated.ofx, /AT&amp;T Wireless &lt;AutoPay&gt;/);

    const parsed = parseOfxToCsv(generated.ofx);
    assert.equal(parsed.metadata.accountType, "CREDITCARD");
    assert.equal(parsed.metadata.currency, "EUR");
    assert.equal(parsed.transactions[1].description, "AT&T Wireless <AutoPay>");
  });
});

describe("qif_to_csv", () => {
  it("parses Quicken QIF with apostrophe dates, categories, and split entries", () => {
    const qif = [
      "!Account",
      "NMain Checking",
      "TBank",
      "^",
      "!Type:Bank",
      "D03/15'26",
      "T-115.40",
      "PCostco Wholesale",
      "MMonthly supplies",
      "N1042",
      "CR",
      "SGroceries",
      "EFood items",
      "$-90.40",
      "SHousehold",
      "EPaper goods",
      "$-25.00",
      "^",
      "D03/19'26",
      "T2,450.00",
      "PAcme Corp Payroll",
      "LIncome:Salary",
      "^",
    ].join("\n");

    const res = parseQifToCsv(qif);
    assert.equal(res.accountType, "Bank");
    assert.equal(res.transactions.length, 2);
    assert.equal(res.transactions[0].date, "2026-03-15");
    assert.equal(res.transactions[0].amount, -115.4);
    assert.equal(res.transactions[0].checkNum, "1042");
    assert.equal(res.transactions[0].cleared, "R");
    assert.match(res.transactions[0].memo ?? "", /Splits: Groceries:-90\.40/);
    assert.equal(res.transactions[1].date, "2026-03-19");
    assert.equal(res.transactions[1].amount, 2450);
    assert.equal(res.summary.netChange, 2334.6);
    assert.match(res.csv, /^Date,Payee,Memo,Amount,Debit,Credit,Category,Number,Cleared,AccountType\n/);
    assert.match(res.csv, /2026-03-19,Acme Corp Payroll,,2450\.00,,2450\.00,Income:Salary,,,Bank/);
  });
});

describe("check_statement_balance", () => {
  it("verifies penny-exact reconciliation including tricky IEEE 754 floats (0.10 + 0.20)", () => {
    const res = checkStatementBalance({
      openingBalance: 100.0,
      closingBalance: 100.3,
      transactions: [
        { rowNumber: 1, date: "2026-03-01", description: "Micro Credit A", amount: 0.1, balance: 100.1 },
        { rowNumber: 2, date: "2026-03-02", description: "Micro Credit B", amount: 0.2, balance: 100.3 },
      ],
    });

    assert.equal(res.balanced, true);
    assert.equal(res.overallBalanced, true);
    assert.equal(res.runningBalancesBalanced, true);
    assert.equal(res.difference, 0);
    assert.equal(res.discrepancyRows.length, 0);
  });

  it("handles reverse-chronological (newest-first) bank exports without false discrepancies", () => {
    const res = checkStatementBalance({
      transactions: [
        { rowNumber: 1, date: "2026-03-05", description: "Coffee", amount: -5.0, balance: 1195.0 },
        { rowNumber: 2, date: "2026-03-03", description: "Deposit", amount: 250.0, balance: 1200.0 },
        { rowNumber: 3, date: "2026-03-01", description: "Transit", amount: -50.0, balance: 950.0 },
      ],
    });

    assert.equal(res.detectedOrder, "descending");
    assert.equal(res.openingBalance, 1000);
    assert.equal(res.reportedClosingBalance, 1195);
    assert.equal(res.balanced, true);
    assert.equal(res.discrepancyRows.length, 0);
  });

  it("pinpoints exact discrepancy row without cascading false errors onto later rows", () => {
    const res = checkStatementBalance({
      openingBalance: 1000.0,
      closingBalance: 915.5,
      transactions: [
        { rowNumber: 1, date: "2026-03-01", description: "Coffee Shop", amount: -12.5, balance: 987.5 },
        // Missing -$10.00 fee between row 1 and row 2: 987.50 - 52.00 = 935.50, but bank reports 925.50
        { rowNumber: 2, date: "2026-03-02", description: "Grocery Run", amount: -52.0, balance: 925.5 },
        // Row 3 continues accurately from 925.50 - 10.00 = 915.50 (should NOT be flagged!)
        { rowNumber: 3, date: "2026-03-03", description: "Parking", amount: -10.0, balance: 915.5 },
      ],
    });

    assert.equal(res.balanced, false);
    assert.equal(res.overallBalanced, false);
    assert.equal(res.runningBalancesBalanced, false);
    assert.equal(res.expectedClosingBalance, 925.5);
    assert.equal(res.reportedClosingBalance, 915.5);
    assert.equal(res.difference, -10);
    assert.equal(res.discrepancyRows.length, 1);
    assert.equal(res.discrepancyRows[0].rowNumber, 2);
    assert.equal(res.discrepancyRows[0].expectedBalance, 935.5);
    assert.equal(res.discrepancyRows[0].reportedBalance, 925.5);
    assert.equal(res.discrepancyRows[0].delta, -10);
  });
});
