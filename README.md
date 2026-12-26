# StatementDrop MCP Server (`statementdrop-mcp`)

A lightweight, **100% local, zero-upload** Model Context Protocol (MCP) server for parsing, converting, and reconciling bank statements (`CSV`, `OFX`, `QFX`, `QBO`, `QIF`) directly inside Claude Desktop, Cursor, Claude Code, VS Code, or any MCP-compatible AI client.

Built and maintained by **Rafael Zhang** for [StatementDrop](https://statementdrop.com/) — the browser-local bank statement converter and verification suite.

> **Live Browser Playground (Zero-Upload):** Try the interactive local OFX / QFX / QIF / CSV parser and integer-cent reconciliation tool directly in your browser at [gloomysummer.github.io/statementdrop-mcp](https://gloomysummer.github.io/statementdrop-mcp/).

[![statementdrop-mcp MCP server on Glama](https://glama.ai/mcp/servers/gloomysummer/statementdrop-mcp/badges/score.svg)](https://glama.ai/mcp/servers/gloomysummer/statementdrop-mcp)

---

## Why StatementDrop MCP?

- **100% Local & Zero-Upload Privacy**: Every parser, converter, and balance check runs entirely in-process on your machine over `stdio`. No outbound network requests, no telemetry, no cloud storage, and no temporary copies. Your bank statements never leave your device.
- **Zero External Parsing Dependencies**: Built on the official `@modelcontextprotocol/sdk` and `zod` for strict MCP protocol compliance, with pure in-house TypeScript parsers for RFC 4180 CSV, OFX 1.02 SGML, OFX 2.2 XML, QFX/QBO, and QIF.
- **Penny-Exact Verification & Reconciliation**: Uses exact integer-cent arithmetic (`Opening + Credits - Debits === Closing`) plus row-by-row running-balance auditing (including automatic detection of reverse-chronological exports) to pinpoint missing, duplicated, or sign-flipped transactions.
- **Accounting-Ready Outputs**: Deterministic `FITID` generation when converting CSV to OFX prevents duplicate imports in QuickBooks, Xero, Quicken, and GnuCash.

---

## Included Tools (5)

| Tool | What it does |
| --- | --- |
| `parse_bank_csv` | Auto-detects delimiter (`,`, `;`, `\t`), preamble lines, and `Date`, `Description`, `Amount`, `Debit`, `Credit`, and `Balance` columns. Outputs standardized JSON transactions and summary totals. |
| `csv_to_ofx` | Converts bank CSV data locally into standard **OFX 1.02 (SGML)** or **OFX 2.2 (XML)** with configurable `bankId`, `accountId`, `accountType` (including `CREDITCARD`), and `currency`. |
| `ofx_to_csv` | Parses **OFX**, **QFX**, or **QBO** files (both 1.x SGML and 2.x XML) and exports clean RFC 4180 CSV alongside account metadata and `LEDGERBAL`. |
| `qif_to_csv` | Parses **QIF** files (`!Type:Bank`, `CCard`, `Cash`, split transactions, and Quicken apostrophe dates like `03/15'26`) and exports clean RFC 4180 CSV. |
| `check_statement_balance` | Verifies `Opening Balance + Credits - Debits === Closing Balance` and checks running balances row-by-row, flagging exact discrepancy rows and cent-level deltas. |

---

## Quick Start

### Run via `npx` (Recommended)

```bash
npx -y statementdrop-mcp
```

### Claude Desktop

Add this to your `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "statementdrop": {
      "command": "npx",
      "args": ["-y", "statementdrop-mcp"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "statementdrop": {
      "command": "npx",
      "args": ["-y", "statementdrop-mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add statementdrop -- npx -y statementdrop-mcp
```

### Docker

```bash
docker build -t statementdrop-mcp .
docker run -i --rm statementdrop-mcp
```

---

## Tool Examples

### 1. `parse_bank_csv`

Parse US, UK, or EU bank CSVs (single signed `Amount` column or split `Debit` / `Credit` columns, US or European decimals):

```json
{
  "csvContent": "Date,Description,Debit,Credit,Balance\n2026-03-01,Opening Payroll,,3500.00,4500.00\n2026-03-02,Blue Bottle Coffee,6.75,,4493.25\n2026-03-04,AWS Cloud Services,142.50,,4350.75"
}
```

Returns detected column mappings, normalized transactions with ISO `YYYY-MM-DD` dates, and summary totals (`totalCredits`, `totalDebits`, `netChange`, `openingBalanceInferred`, `closingBalanceInferred`).

### 2. `csv_to_ofx`

Generate QuickBooks/Xero/GnuCash-compatible OFX 1.02 or OFX 2.2 files locally:

```json
{
  "csvContent": "Date,Description,Amount,Balance\n2026-03-01,Client Invoice #1042,2500.00,3500.00\n2026-03-03,Stripe Payout Fee,-18.50,3481.50",
  "version": "1.02",
  "bankId": "021000021",
  "accountId": "1234567890",
  "accountType": "CHECKING",
  "currency": "USD"
}
```

### 3. `ofx_to_csv`

Extract transactions and ledger metadata from any `.ofx`, `.qfx`, or `.qbo` export:

```json
{
  "ofxContent": "OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>021000021<ACCTID>9876<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260305<TRNAMT>-48.20<FITID>20260305001<NAME>TRADER JOES #104</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1951.80<DTASOF>20260305</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>"
}
```

### 4. `qif_to_csv`

Convert legacy Quicken `.qif` statements (including apostrophe dates and splits) to clean CSV:

```json
{
  "qifContent": "!Type:Bank\nD03/15'26\nT-64.90\nPWhole Foods Market\nLGroceries\nCR\n^\nD03/18'26\nT1200.00\nPAcme Consulting\nLIncome\n^"
}
```

### 5. `check_statement_balance`

Verify that a statement reconciles to the exact cent and pinpoint any broken row:

```json
{
  "openingBalance": 1000.00,
  "closingBalance": 925.50,
  "transactions": [
    { "rowNumber": 1, "date": "2026-03-01", "description": "Coffee Shop", "amount": -12.50, "balance": 987.50 },
    { "rowNumber": 2, "date": "2026-03-02", "description": "Grocery Run", "amount": -52.00, "balance": 925.50 }
  ]
}
```

In this example, row 2 reports `925.50` when `987.50 - 52.00 = 935.50`, so `check_statement_balance` immediately flags `balanced: false`, `difference: -10.00`, and pinpoints row 2 in `discrepancyRows`.

> Every tool also accepts an optional local `filePath` parameter so your AI assistant can read statement files directly from disk without pasting sensitive data into chat history.

---

## Privacy & Security Architecture

Financial statements contain sensitive account numbers, merchant histories, and balances. `statementdrop-mcp` is designed with strict local-first guarantees:

1. **Zero network access**: The server makes no HTTP/HTTPS calls and imports no network clients.
2. **In-memory processing**: Inputs are parsed in memory and returned strictly over MCP `stdio` to your local client.
3. **Zero telemetry**: No analytics, crash reporters, or license pings.

---

## Browser-Based Companion Tools on StatementDrop

If you prefer a visual drag-and-drop workflow (including clean PDF exports, bank-specific templates, and interactive verification tables) — still running **100% locally in your browser with zero file uploads** — check out the official web tools:

- **[StatementDrop Home](https://statementdrop.com/)** — Privacy-first bank statement conversion and balance verification in your browser.
- **[OFX / QFX / QBO Converter](https://statementdrop.com/ofx-converter)** — Inspect, validate, and convert OFX/QFX/QBO files to CSV, Excel, or PDF locally.
- **[Supported Banks Directory](https://statementdrop.com/banks)** — Format guides and export instructions for major US, UK, and international banks.
- **[QIF to PDF Converter](https://statementdrop.com/qif-to-pdf)** — Turn legacy Quicken `.qif` exports into clean, audit-ready PDF statements.
- **[QFX to PDF Converter](https://statementdrop.com/qfx-to-pdf)** — Convert Quicken `.qfx` Web Connect files into printable PDF statements with reconciliation checks.

---

## Development & Testing

```bash
npm install
npm run build
npm test
```

The test suite runs unit tests for all five parsers/converters plus an end-to-end MCP `stdio` smoke test that launches `dist/index.js`, queries `tools/list`, and invokes every tool over JSON-RPC.

---

## Author & License

Created by **Rafael Zhang** ([statementdrop.com](https://statementdrop.com/)).
Released under the [MIT License](./LICENSE).
