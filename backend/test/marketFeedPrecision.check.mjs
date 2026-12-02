// MarketFeed: one authoritative precision (Deriv's pip size), digit signals blocked when it is unknown / unconfirmed / inconsistent, directional candidates in the snapshot.
// Needs the backend dependencies installed (marketFeed.js imports 'ws'); it never opens a connection.
import assert from 'node:assert/strict';
import { MarketFeed } from '../src/marketFeed.js';

const SYMBOL = '1HZ10V';
const digits = [];
for (let i = 0; i < 200; i++) digits.push([4, 6, 2, 1, 8, 0, 3, 9, 4, 2][i % 10]);
const prices = digits.map((d, i) => Number((1000 + Math.sin(i / 3) * 5 + i * 0.01 - ((i * 0.01) % 0.1) + d / 100).toFixed(2)));
const isDigitSignal = s => s.family === 'digits' || String(s.contract_type ?? '').startsWith('DIGIT') || (s.pair_types ?? []).some(t => String(t).startsWith('DIGIT'));

const feed = new MarketFeed();
feed._rebuildWindow(SYMBOL, prices);

// 1. only the built-in fallback pip size: not trusted for digits
assert.equal(feed.getPipSource(SYMBOL), 'fallback');
let snap = feed.getSnapshot(SYMBOL);
assert.equal(snap.precision.ok, false);
assert.match(snap.precision.reason, /fallback/);
assert.equal(snap.signals.some(isDigitSignal), false, 'no digit-based signal while the precision is only a fallback');
assert.equal(snap.run_bias.digits, null);

// 2. Deriv confirms the pip size and it agrees with the prices: digit analysis switches on
feed._setPip(SYMBOL, 2);
assert.equal(feed.getPipSource(SYMBOL), 'deriv');
snap = feed.getSnapshot(SYMBOL);
assert.equal(snap.precision.ok, true, JSON.stringify(snap.precision));
assert.equal(snap.precision.decimals, 2);
assert.ok(snap.run_bias.digits, 'digit frequency (1st / 2nd / 3rd most, least) is available');
assert.equal(snap.run_bias.digits.ranked.length, 10);

// 3. Deriv later reports a DIFFERENT precision than the prices print: blocked, and the digit window is re-derived at the new precision
const before = JSON.stringify(feed.windows.get(SYMBOL));
feed._setPip(SYMBOL, 3);
assert.notEqual(JSON.stringify(feed.windows.get(SYMBOL)), before, 'digits were re-derived from the stored prices at the new precision');
snap = feed.getSnapshot(SYMBOL);
assert.equal(snap.precision.ok, false);
assert.match(snap.precision.reason, /pip size says 3/);
assert.equal(snap.signals.some(isDigitSignal), false, 'inconsistent precision blocks every digit-based signal');

// 4. unknown market: nothing is guessed
assert.equal(feed.getPipSource('NOT_A_MARKET'), 'fallback');
assert.equal(feed.getPrecision('NOT_A_MARKET').ok, false);

console.log('marketFeed precision checks passed');
