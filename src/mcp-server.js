#!/usr/bin/env node
'use strict';

/**
 * A tiny, dependency-free MCP server (stdio transport, JSON-RPC 2.0).
 * It exposes statementdrop-mcp's local parsers as tools. Every tool operates
 * only on the text you pass in the arguments — no file access, no network.
 *
 * Add to your MCP client config:
 *   { "mcpServers": {
 *       "statementdrop": { "command": "node", "args": ["/path/to/statementdrop-mcp/src/mcp-server.js"] }
 *   }}
 */

const parser = require('./parser.js');

const TOOLS = [
  {
    name: 'detect_format',
    description: 'Detect the bank-statement file format (ofx, qfx, qif, csv) from a filename and/or the file content. Runs locally; nothing is uploaded.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Original file name, e.g. statement.qfx' },
        content: { type: 'string', description: 'First part of the file content (optional).' },
      },
    },
  },
  {
    name: 'parse_statement',
    description: 'Parse an OFX, QFX, QIF or CSV bank statement entirely locally into normalized transactions (date, amount, fitid, payee, memo), currency and balances. No data leaves this process.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The full statement file content as text.' },
        filename: { type: 'string', description: 'Original file name, used for format detection.' },
        format: { type: 'string', description: 'Optional explicit format: ofx, qfx, qif or csv.' },
        dayFirst: { type: 'boolean', description: 'For QIF/CSV dates, treat the first number as the day (DD/MM). Default false (MM/DD).' },
      },
      required: ['content'],
    },
  },
  {
    name: 'reconcile_statement',
    description: 'Check Opening + Credits - Debits = Closing on a parsed statement (or raw content). Returns totals, expected closing and a discrepancy, useful for spotting double-counted internal transfers or out-of-range transactions.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Raw statement content (parse happens locally).' },
        filename: { type: 'string', description: 'Original file name, used for format detection.' },
        opening: { type: ['number', 'string'], description: 'Opening balance, if the file does not contain one.' },
        closing: { type: ['number', 'string'], description: 'Closing balance, if not supplied by the file.' },
      },
      required: ['content'],
    },
  },
];

function callTool(name, args) {
  args = args || {};
  if (name === 'detect_format') {
    return { format: parser.detectFormat(args.filename || '', args.content || '') };
  }
  if (name === 'parse_statement') {
    if (!args.content) throw new Error('content is required');
    const out = parser.parse(args.content, args.filename || '', {
      format: args.format, dayFirst: !!args.dayFirst,
    });
    return { ...out, note: 'Parsed locally. No data was uploaded.' };
  }
  if (name === 'reconcile_statement') {
    if (!args.content) throw new Error('content is required');
    const parsed = parser.parse(args.content, args.filename || '', {});
    return parser.reconcile(parsed, { opening: args.opening, closing: args.closing });
  }
  throw new Error(`Unknown tool: ${name}`);
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'statementdrop-mcp', version: '0.1.0' },
      },
    };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    try {
      const out = callTool(params.name, params.arguments);
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] },
      };
    } catch (e) {
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true },
      };
    }
  }
  if (method === 'notifications/initialized' || method === 'ping') return null;
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const res = handle(msg);
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  }
});
