'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const p = require('../src/parser.js');

const ex = (n) => fs.readFileSync(path.join(__dirname, '..', 'examples', n), 'utf8');

test('detectFormat', () => {
  assert.equal(p.detectFormat('a.qfx', ''), 'qfx');
  assert.equal(p.detectFormat('a.csv', ''), 'csv');
  assert.equal(p.detectFormat('', '!Type:Bank\nD12/01/2026\n^'), 'qif');
  assert.equal(p.detectFormat('', '<OFX><STMTTRNRS></STMTTRNRS></OFX>'), 'ofx');
});

test('parse OFX transactions, currency and balance', () => {
  const r = p.parse(ex('sample.ofx'), 'sample.ofx');
  assert.equal(r.format, 'ofx');
  assert.equal(r.currency, 'USD');
  assert.equal(r.transactions.length, 3);
  assert.equal(r.transactions[0].amount, -12.5);
  assert.equal(r.transactions[0].fitid, '20261205001');
  assert.equal(r.transactions[0].payee, 'Coffee Shop');
  assert.equal(r.transactions[1].amount, 2500);
  assert.equal(r.balance.ledger, 3107.5);
});

test('parse QIF date and amounts', () => {
  const r = p.parse(ex('sample.qif'), 'sample.qif');
  assert.equal(r.transactions.length, 3);
  assert.equal(r.transactions[0].date, '2026-12-05');
  assert.equal(r.transactions[0].amount, -12.5);
  assert.equal(r.transactions[1].amount, 2500);
});

test('parse CSV with sniffed headers and quoted commas', () => {
  const csv = 'Date,Description,Amount\n12/01/2026,"Store, Inc.",-20.00\n12/02/2026,Paycheck,1000.00\n';
  const r = p.parse(csv, 'x.csv');
  assert.equal(r.transactions.length, 2);
  assert.equal(r.transactions[0].payee, 'Store, Inc.');
  assert.equal(r.transactions[0].amount, -20);
  assert.equal(r.transactions[1].amount, 1000);
});

test('reconcile: Opening + Credits - Debits = Closing', () => {
  const r = p.parse(ex('sample.ofx'), 'sample.ofx');
  const rec = p.reconcile(r, { opening: 700 });
  assert.equal(rec.credits, 2500);
  assert.equal(rec.debits, 92.5);
  assert.equal(rec.expectedClosing, 3107.5);
  assert.equal(rec.discrepancy, 0);
  assert.equal(rec.balanced, true);
});

test('reconcile flags a mismatch with a hint', () => {
  const r = p.parse(ex('sample.ofx'), 'sample.ofx');
  const rec = p.reconcile(r, { opening: 700, closing: 3000 });
  assert.equal(rec.balanced, false);
  assert.ok(rec.hint);
});

test('toAmount handles separators and parentheses', () => {
  assert.equal(p.toAmount('1,234.50'), 1234.5);
  assert.equal(p.toAmount('(12.30)'), -12.3);
  assert.equal(p.toAmount('USD 10.00'), 10);
});
