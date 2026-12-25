#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createStatementDropServer } from "./server.js";

async function main(): Promise<void> {
  const server = createStatementDropServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("statementdrop-mcp fatal error:", err);
  process.exit(1);
});
