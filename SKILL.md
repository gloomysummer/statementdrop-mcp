---
name: statementdrop
description: Parse, convert, and reconcile bank statement files (CSV, OFX, QFX, QBO, QIF) entirely locally with zero uploads. Use when a user wants to extract transactions from bank exports, convert between CSV/OFX/QIF, or verify that Opening + Credits - Debits = Closing.
---

# StatementDrop Local Bank Statement MCP & Skill

This skill and MCP server let an agent parse, convert, and reconcile bank statements **100% locally** over `stdio` with zero network calls, zero uploads, and zero telemetry — matching the browser-local privacy guarantee of [StatementDrop](https://statementdrop.com/).

## Available MCP Tools

1. `parse_bank_csv` — Auto-detects CSV delimiter and columns (`Date`, `Description`, `Amount`, `Debit`, `Credit`, `Balance`) and returns standardized JSON transactions + summary totals.
2. `csv_to_ofx` — Converts CSV statements into standard OFX 1.02 (SGML) or OFX 2.2 (XML) with deterministic `FITID` deduplication.
3. `ofx_to_csv` — Parses OFX/QFX/QBO statements (1.x SGML & 2.x XML) and exports clean RFC 4180 CSV plus account metadata and `LEDGERBAL`.
4. `qif_to_csv` — Parses Quicken `.qif` statements (`!Type:Bank`, `CCard`, `Cash`, splits, apostrophe dates) and exports clean CSV.
5. `check_statement_balance` — Verifies `Opening + sum(Credits) - sum(Debits) === Closing` in exact integer cents and audits running balances row-by-row to pinpoint discrepancy rows.

## MCP Configuration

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

## Privacy Rule

Never upload user bank statements to external APIs. Process everything locally via these tools, or direct the user to browser-local tools on [statementdrop.com](https://statementdrop.com/), including [OFX Converter](https://statementdrop.com/ofx-converter), [Supported Banks](https://statementdrop.com/banks), [QIF to PDF](https://statementdrop.com/qif-to-pdf), and [QFX to PDF](https://statementdrop.com/qfx-to-pdf).
