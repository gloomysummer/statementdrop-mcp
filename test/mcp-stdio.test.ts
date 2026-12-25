import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, "../../dist/index.js");

function parseToolTextJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  assert.ok(!result.isError, `Expected non-error MCP response, got: ${JSON.stringify(result)}`);
  const content = result.content as Array<{ type: string; text?: string }>;
  assert.ok(Array.isArray(content) && content.length > 0);
  assert.equal(content[0].type, "text");
  return JSON.parse(content[0].text ?? "{}") as Record<string, unknown>;
}

describe("MCP stdio end-to-end smoke test", () => {
  it("lists all 5 tools and invokes every tool cleanly over JSON-RPC stdio", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
    });

    const client = new Client({
      name: "statementdrop-mcp-smoke-test",
      version: "1.0.0",
    });

    await client.connect(transport);

    try {
      // 1. tools/list verification
      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name).sort();
      assert.deepEqual(toolNames, [
        "check_statement_balance",
        "csv_to_ofx",
        "ofx_to_csv",
        "parse_bank_csv",
        "qif_to_csv",
      ]);

      // 2. parse_bank_csv
      const sampleCsv = [
        "Date,Description,Debit,Credit,Balance",
        "2026-03-01,Client Retainer,,2000.00,3000.00",
        "2026-03-03,Figma Subscription,15.00,,2985.00",
      ].join("\n");

      const parsedCsv = parseToolTextJson(
        await client.callTool({
          name: "parse_bank_csv",
          arguments: { csvContent: sampleCsv },
        })
      );
      assert.equal((parsedCsv.summary as { transactionCount: number }).transactionCount, 2);
      assert.equal((parsedCsv.summary as { openingBalanceInferred: number }).openingBalanceInferred, 1000);

      // 3. csv_to_ofx
      const ofxRes = parseToolTextJson(
        await client.callTool({
          name: "csv_to_ofx",
          arguments: {
            csvContent: sampleCsv,
            version: "1.02",
            bankId: "021000021",
            accountId: "555000111",
            accountType: "CHECKING",
            currency: "USD",
          },
        })
      );
      const generatedOfx = ofxRes.ofx as string;
      assert.match(generatedOfx, /<BANKID>021000021/);
      assert.match(generatedOfx, /<BALAMT>2985\.00/);

      // 4. ofx_to_csv
      const ofxCsvRes = parseToolTextJson(
        await client.callTool({
          name: "ofx_to_csv",
          arguments: { ofxContent: generatedOfx },
        })
      );
      assert.equal((ofxCsvRes.metadata as { ledgerBalance: number }).ledgerBalance, 2985);
      assert.match(ofxCsvRes.csv as string, /Figma Subscription/);

      // 5. qif_to_csv
      const qifRes = parseToolTextJson(
        await client.callTool({
          name: "qif_to_csv",
          arguments: {
            qifContent: "!Type:Bank\nD03/10'26\nT-24.50\nPBlue Bottle Coffee\nLDining\n^\n",
          },
        })
      );
      assert.equal(qifRes.accountType, "Bank");
      assert.match(qifRes.csv as string, /2026-03-10,Blue Bottle Coffee,,-24\.50,24\.50,,Dining/);

      // 6. check_statement_balance (both balanced CSV and mismatched transactions)
      const balancedRes = parseToolTextJson(
        await client.callTool({
          name: "check_statement_balance",
          arguments: {
            csvContent: sampleCsv,
            openingBalance: 1000,
            closingBalance: 2985,
          },
        })
      );
      assert.equal(balancedRes.balanced, true);
      assert.equal(balancedRes.difference, 0);

      const mismatchRes = parseToolTextJson(
        await client.callTool({
          name: "check_statement_balance",
          arguments: {
            openingBalance: 500,
            closingBalance: 450,
            transactions: [
              { rowNumber: 1, date: "2026-03-01", description: "Hotel", amount: -40, balance: 450 },
            ],
          },
        })
      );
      assert.equal(mismatchRes.balanced, false);
      assert.equal(mismatchRes.difference, -10);
      assert.equal((mismatchRes.discrepancyRows as unknown[]).length, 1);
    } finally {
      await client.close();
    }
  });
});
