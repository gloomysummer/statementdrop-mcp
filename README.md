# statementdrop-mcp

A tiny, dependency-free **MCP server** and **Agent Skill** for reading and reconciling bank statement files — OFX, QFX, QIF and CSV — **locally, with zero upload**.

Everything runs inside your own process. There are no API calls, no telemetry and no temp files. The same privacy-first idea behind [StatementDrop](https://statementdrop.com/), whose browser tools parse statements without ever sending the file to a server.

[![MIT licensed](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Node 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)

## Why

Bank statement exports are fussy: OFX timestamps embed timezone suffixes, debit/credit signs are encoded four different ways, QIF dates flip between `MM/DD` and `DD/MM`, and CSV headers vary by bank. When you just want the transactions — or want to check that `Opening + Credits - Debits = Closing` — you shouldn't have to hand your financial data to a website.

This repo gives MCP clients and coding agents a small, auditable parser they can run in-process.

## Features

- Parses `.ofx` and `.qfx` (QuickBooks flavour): `STMTTRN`, `TRNTYPE`, `DTPOSTED`, `TRNAMT`, `FITID`, `NAME`/`MEMO`, `CURDEF`, `LEDGERBAL`/`AVAILBAL`.
- Parses `.qif` (`!Type:Bank`): `D` date, `T` amount, `P` payee, `N` reference, `M` memo, `L` category — with `MM/DD` or `DD/MM` control.
- Parses generic `.csv` with header sniffing or an explicit column map (handles quoted commas, CRLF and BOM).
- `reconcile()` checks `Opening + Credits - Debits = Closing` and flags likely causes when it doesn't balance (out-of-range transaction, double-counted internal transfer).
- Zero dependencies, zero network calls, works fully offline.

## Install & run

No `npm install` needed — just Node 18+:

```bash
git clone https://github.com/gloomysummer/statementdrop-mcp.git
cd statementdrop-mcp
npm test
node src/mcp-server.js        # stdio MCP server
```

### MCP client config

```json
{
  "mcpServers": {
    "statementdrop": {
      "command": "node",
      "args": ["/absolute/path/to/statementdrop-mcp/src/mcp-server.js"]
    }
  }
}
```

### Tools exposed

| Tool | What it does |
| :--- | :--- |
| `detect_format` | Guess `ofx` / `qfx` / `qif` / `csv` from a filename and content snippet. |
| `parse_statement` | Return normalized transactions, currency and balances. |
| `reconcile_statement` | Verify `Opening + Credits - Debits = Closing`; report the discrepancy. |

### Library usage

```js
const fs = require('fs');
const { parse, reconcile } = require('./src/parser.js');

const text = fs.readFileSync('statement.qfx', 'utf8');
const parsed = parse(text, 'statement.qfx');
console.log(parsed.transactions[0]);
// { date: '2026-12-01T00:00:00', type: 'DEBIT', amount: -12.5,
//   fitid: '20261201001', payee: 'Coffee Shop', memo: null, currency: 'USD' }

console.log(reconcile(parsed, { opening: 1000, closing: 987.5 }));
// { credits: 0, debits: 12.5, expectedClosing: 987.5, discrepancy: 0, balanced: true, ... }
```

`SKILL.md` is a ready-to-use manifest for Agent Skill directories.

## Reconciliation rule (the part people get wrong)

For each currency pocket kept separate — for example EUR, GBP and USD in a Revolut export — work out:

```
Opening + Credits - Debits = Closing
```

They should match to the cent. Revolut CSV exports have **no running balance column**, so the closing figure has to come from the PDF or the app. If the numbers don't match, the usual causes are a transaction dated just outside the range, or an internal transfer that shows up on two statements. See the [Revolut statement guide](https://statementdrop.com/revolut-statement) for a worked example.

## Formats this complements

StatementDrop's in-browser converters handle the reverse direction too, all with **no upload**:

- [QFX to PDF](https://statementdrop.com/qfx-to-pdf)
- [QBO to PDF](https://statementdrop.com/qbo-to-pdf)
- [OFX to PDF](https://statementdrop.com/ofx-to-pdf)
- [CSV to QIF](https://statementdrop.com/csv-to-qif)
- [QFX to CSV](https://statementdrop.com/qfx-to-csv)
- [QIF to CSV](https://statementdrop.com/qif-to-csv)

## License

MIT — see [LICENSE](LICENSE). Built by a tool author who cares about financial privacy.

This is an independent open-source project. StatementDrop is not required to use it; it just shares the same local-only philosophy.
