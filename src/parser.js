'use strict';

/**
 * statementdrop-mcp — local bank-statement parsers.
 *
 * IMPORTANT: every function in this module works on a string or Buffer you
 * pass in. No network calls, no filesystem writes, no telemetry. The data
 * never leaves the process that called us. This is the same "browser-local,
 * zero upload" principle behind https://statementdrop.com/
 */

/** Detect a file's format from its extension and/or its content. */
function detectFormat(filename = '', content = '') {
  const ext = String(filename).toLowerCase().split('.').pop();
  const head = String(content).trimStart().slice(0, 256).toUpperCase();
  if (head.startsWith('!TYPE:')) return 'qif';
  if (head.includes('<OFX>') || head.includes('<QFX:') || ext === 'ofx' || ext === 'qfx') {
    return ext === 'qfx' ? 'qfx' : 'ofx';
  }
  if (ext === 'csv' || ext === 'txt') return 'csv';
  return 'unknown';
}

/** Parse a number defensively: "1,234.50" / "(12.30)" / "USD 10" -> number. */
function toAmount(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().replace(/[^\d,.\-()]/g, '');
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else if (s.includes(',') && !s.includes('.')) s = s.replace(/,/g, '.');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** Parse the SGML-ish date used by OFX, e.g. 20261231120000.000[-5:EST]. */
function parseOfxDate(raw) {
  if (!raw) return null;
  const m = String(raw).match(/^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : iso;
}

/** Parse a QIF date (MM/DD/YYYY, DD/MM/YYYY or YYYY-MM-DD). */
function parseQifDate(raw, dayFirst = false) {
  if (!raw) return null;
  const s = String(raw).trim().replace(/['"]/g, '');
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (!m) return null;
  let a = m[1], b = m[2], y = m[3];
  if (y.length === 2) y = '20' + y;
  const month = dayFirst ? b : a;
  const day = dayFirst ? a : b;
  return `${y}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/**
 * Parse OFX / QFX (QuickBooks-flavoured OFX) into transactions.
 * Handles <STMTTRN> blocks with TRNTYPE, DTPOSTED, TRNAMT, FITID, NAME/MEMO,
 * as well as CREDITAMT / DEBITAMT variants. Also reads CURDEF and LEDGERBAL.
 */
function parseOfx(content, options = {}) {
  const src = String(content);
  const transactions = [];
  const balance = {};
  const curDef = (src.match(/<CURDEF>([^<\r\n]+)/i) || [])[1]?.trim() || null;

  const ledger = src.match(/<LEDGERBAL>\s*<BALAMT>([^<]+)/i);
  if (ledger) balance.ledger = toAmount(ledger[1]);
  const asof = src.match(/<LEDGERBAL>[\s\S]*?<DTASOF>([^<]+)/i);
  if (asof) balance.asOf = parseOfxDate(asof[1]);
  const avail = src.match(/<AVAILBAL>\s*<BALAMT>([^<]+)/i);
  if (avail) balance.available = toAmount(avail[1]);

  // Each transaction is wrapped in <STMTTRN>...</STMTTRN>.
  const blocks = src.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) || [];
  for (const block of blocks) {
    const field = (tag) => {
      const re = new RegExp('<' + tag + '>([^<]*)', 'i');
      const m = block.match(re);
      return m ? m[1].trim() : null;
    };
    let amount = toAmount(field('TRNAMT'));
    if (amount == null) {
      const credit = toAmount(field('CREDITAMT'));
      const debit = toAmount(field('DEBITAMT'));
      if (credit != null) amount = Math.abs(credit);
      else if (debit != null) amount = -Math.abs(debit);
    }
    const type = (field('TRNTYPE') || '').toUpperCase();
    if (amount != null && /^(DEBIT|POS|XFER|CHECK|ATM|DEP?)/.test(type) && amount > 0 && !/^(CREDIT|DEP)/.test(type)) {
      amount = -amount;
    }
    transactions.push({
      date: parseOfxDate(field('DTPOSTED')),
      type: type || null,
      amount,
      fitid: field('FITID'),
      payee: field('NAME') || field('PAYEE') || null,
      memo: field('MEMO') || null,
      currency: curDef,
    });
  }

  return { format: /QFX/i.test(src.slice(0, 64)) ? 'qfx' : 'ofx', currency: curDef, balance, transactions };
}

/**
 * Parse a QIF file. Each record ends with '^'.
 * Codes: D date, T amount, P payee, N number/reference, M memo, L category.
 */
function parseQif(content, options = {}) {
  const src = String(content);
  const dayFirst = !!options.dayFirst;
  let type = null;
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^!Type:(.+)/i);
    if (m) { type = m[1].trim(); break; }
  }
  const transactions = [];
  for (const rec of src.split(/\^/)) {
    const obj = {};
    for (const line of rec.split(/\r?\n/)) {
      if (!line || line.startsWith('!')) continue;
      const code = line[0].toUpperCase();
      const value = line.slice(1).trim();
      if (code === 'D') obj.date = parseQifDate(value, dayFirst);
      else if (code === 'T') obj.amount = toAmount(value);
      else if (code === 'P') obj.payee = value;
      else if (code === 'N') obj.fitid = value;
      else if (code === 'M') obj.memo = value;
      else if (code === 'L') obj.category = value;
    }
    if (obj.date || obj.amount != null || obj.payee) transactions.push({
      date: obj.date || null,
      amount: obj.amount ?? null,
      fitid: obj.fitid || null,
      payee: obj.payee || null,
      memo: obj.memo || null,
      category: obj.category || null,
    });
  }
  return { format: 'qif', accountType: type, currency: null, balance: {}, transactions };
}

/**
 * Parse a generic CSV export. Options.map lets callers supply a column map:
 * { date, description, amount, debit, credit, payee, memo } -> header names.
 * Without a map we sniff common headers.
 */
function parseCsv(content, options = {}) {
  const text = String(content).replace(/^\uFEFF/, '');
  const rows = [];
  let field = '', row = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { row.push(field); field = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((v) => String(v).trim() !== ''));
  if (!nonEmpty.length) return { format: 'csv', currency: null, balance: {}, transactions: [] };

  const headers = nonEmpty[0].map((h) => String(h).trim().toLowerCase().replace(/^"|"$/g, ''));
  const find = (names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
  const defaultMap = {
    date: find(['date', 'posted', 'transaction date']),
    description: find(['description', 'narrative', 'details', 'payee', 'merchant']),
    amount: find(['amount', 'value']),
    debit: find(['debit', 'withdrawal', 'money out']),
    credit: find(['credit', 'deposit', 'money in']),
    memo: find(['memo', 'reference', 'note']),
  };
  const map = { ...defaultMap, ...(options.map || {}) };
  const get = (r, idx) => (idx >= 0 && r[idx] != null ? String(r[idx]).trim() : '');

  const transactions = [];
  for (const r of nonEmpty.slice(1)) {
    let amount = toAmount(get(r, map.amount));
    if (amount == null) {
      const credit = toAmount(get(r, map.credit));
      const debit = toAmount(get(r, map.debit));
      if (credit != null) amount = Math.abs(credit);
      else if (debit != null) amount = -Math.abs(debit);
    }
    if (amount == null && !get(r, map.date)) continue;
    transactions.push({
      date: parseQifDate(get(r, map.date), !!options.dayFirst) || get(r, map.date) || null,
      amount,
      payee: map.description >= 0 ? get(r, map.description) : null,
      memo: map.memo >= 0 ? get(r, map.memo) : null,
      fitid: null,
    });
  }
  return { format: 'csv', currency: options.currency || null, balance: {}, transactions };
}

/** Unified entry point: detect then parse. */
function parse(content, filename = '', options = {}) {
  const fmt = options.format || detectFormat(filename, content);
  if (fmt === 'ofx' || fmt === 'qfx') return parseOfx(content, options);
  if (fmt === 'qif') return parseQif(content, options);
  if (fmt === 'csv') return parseCsv(content, options);
  throw new Error(`Unsupported format: ${fmt}`);
}

/**
 * Reconcile a statement: Opening + Credits - Debits should equal Closing.
 * Returns totals and a discrepancy so callers can spot double-counted
 * internal transfers or a transaction just outside the date range.
 */
function reconcile(parsed, options = {}) {
  const txs = parsed.transactions || [];
  const opening = options.opening != null ? toAmount(options.opening) : (parsed.balance?.opening ?? null);
  const closing = options.closing != null ? toAmount(options.closing) : (parsed.balance?.ledger ?? null);
  let credits = 0, debits = 0, counted = 0;
  for (const t of txs) {
    const a = Number(t.amount);
    if (!Number.isFinite(a)) continue;
    counted++;
    if (a >= 0) credits += a; else debits += Math.abs(a);
  }
  const net = round2(credits - debits);
  const expected = opening != null ? round2(opening + net) : null;
  const discrepancy = closing != null && expected != null ? round2(closing - expected) : null;
  return {
    currency: parsed.currency || null,
    transactionCount: txs.length,
    counted,
    credits: round2(credits),
    debits: round2(debits),
    net,
    opening,
    closing,
    expectedClosing: expected,
    discrepancy,
    balanced: discrepancy == null ? null : Math.abs(discrepancy) < 0.005,
    hint: (discrepancy != null && Math.abs(discrepancy) >= 0.005)
      ? 'Check for a transaction dated just outside the range or an internal transfer counted on two statements.'
      : null,
  };
}

function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

module.exports = {
  detectFormat, toAmount, parseOfxDate, parseQifDate,
  parseOfx, parseQif, parseCsv, parse, reconcile, round2,
};
