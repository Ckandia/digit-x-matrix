// Checks for the two-contract baskets: the ranked digit combination, the market model, the candidates (exactly two legs, never mixed) and the precision block.
import assert from 'node:assert/strict';
import { rankedCombination, COMBO_OF_DIGIT } from '../src/digitFrequency.js';
import { computeRunBias, computeRunSignals, computeBasketCandidates, marketModel, MIN_BASKET_SAMPLE, DIRECTIONAL_BASKETS, BASKET_STAKE_SHARES } from '../src/runBias.js';
import { MarketFeed } from '../src/marketFeed.js';

// ---- the ranked digit combination ------------------------------------------------------------------------------------------------
const ranked = top => ({ ranked: [...top, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(d => !top.includes(d))] });
assert.deepEqual(COMBO_OF_DIGIT.map((c, d) => `${d}:${c}`), ['0:even_under5', '1:odd_under5', '2:even_under5', '3:odd_under5', '4:even_under5', '5:odd_over4', '6:even_over4', '7:odd_over4', '8:even_over4', '9:odd_over4']);
// the example from the brief: leading digits 2, 4, 6 -> Even + Under 5 because 2 and 4 qualify for both conditions
let c = rankedCombination(ranked([2, 4, 6]));
assert.equal(c.key, 'even_under5');
assert.deepEqual(c.digits, [2, 4]);
assert.equal(c.votes, 2);
assert.match(c.reason, /2 and 4 qualify for both conditions of Even \+ Under 5/);
assert.equal(rankedCombination(ranked([5, 9, 6])).key, 'odd_over4');
assert.equal(rankedCombination(ranked([6, 3, 8])).key, 'even_over4');
assert.equal(rankedCombination(ranked([1, 8, 3])).key, 'odd_under5');
assert.equal(rankedCombination(ranked([0, 2, 4])).votes, 3);
// three different combinations = nothing qualifies (the AI waits), never a random pick
assert.equal(rankedCombination(ranked([2, 9, 6])), null);
assert.equal(rankedCombination(ranked([3, 4, 7])), null);
assert.equal(rankedCombination(null), null);
assert.equal(rankedCombination({ ranked: [1, 2] }), null);
for (const order of [[2, 4, 6], [4, 6, 2], [6, 2, 4]]) assert.equal(rankedCombination(ranked(order)).key, 'even_under5');
// every possible leading triple: a combination at least two of the digits belong to, or null
for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let d = 0; d < 10; d++) {
    if (new Set([a, b, d]).size < 3) continue;
    const r = rankedCombination(ranked([a, b, d]));
    const combos = [a, b, d].map(x => COMBO_OF_DIGIT[x]);
    const expected = ['even_under5', 'odd_over4', 'even_over4', 'odd_under5'].find(k => combos.filter(x => x === k).length >= 2) ?? null;
    assert.equal(r ? r.key : null, expected, `leading ${a},${b},${d}`);
}

// ---- the market model -------------------------------------------------------------------------------------------------------------
const up = Array.from({ length: 50 }, (_, i) => 100 + i * 0.1);
let m = marketModel(up);
assert.equal(m.p_up, 1); assert.equal(m.p_flat, 0); assert.equal(m.p_uu, 1); assert.equal(m.p_dd, 0); assert.equal(m.p_none, 0);
m = marketModel(Array.from({ length: 50 }, (_, i) => 100 + (i % 2) * 0.1));
assert.equal(m.p_uu, 0); assert.equal(m.p_dd, 0); assert.equal(m.p_none, 1);
assert.ok(Math.abs(m.p_up + m.p_down + m.p_flat - 1) < 1e-9);
assert.equal(marketModel(Array(50).fill(100)).p_flat, 1);
assert.equal(marketModel([]).steps, 0);

// ---- what the backend tracks (basketStats) ----------------------------------------------------------------------------------------
import { basketStats, volatility, ONLY_VOL_RATIO } from '../src/basketStats.js';
import { digitFrequency } from '../src/digitFrequency.js';
const mkDigits = list => digitFrequency(list);
// Over/Under: the most appearing digit votes for its side, the least appearing digit votes for the other side
let st = basketStats(mkDigits([...Array(40).fill(8), ...Array(30).fill(2), ...Array(25).fill(4), ...Array(5).fill(1), ...[0, 3, 5, 6, 7, 9].flatMap(d => Array(4).fill(d))]), [100, 100.1, 100.2]);
assert.equal(st.over_under.most.digit, 8);
assert.equal(st.over_under.side, 'over4', 'most appearing digit 8 votes over, the least appearing digit is under: both vote over');
assert.equal(st.even_odd.side, 'even');
assert.ok(st.even_odd.high.pct > st.even_odd.low.pct && st.even_odd.high.side === 'even' && st.even_odd.low.side === 'odd');
assert.ok(Math.abs(st.even_odd.even_pct + st.even_odd.odd_pct - 100) < 0.05 && Math.abs(st.over_under.over_pct + st.over_under.under_pct - 100) < 0.05);
assert.equal(st.base, 'even_over4');
// a tie of the votes (most appearing 7 = over, least appearing 8 = over -> under) goes to the higher share
st = basketStats(mkDigits([...Array(30).fill(7), ...Array(25).fill(9), ...Array(25).fill(5), ...[0, 1, 2, 3, 4, 6].flatMap(d => Array(6).fill(d)), ...Array(2).fill(8)]), [100, 100.1, 100.2]);
assert.equal(st.over_under.most.digit, 7); assert.equal(st.over_under.least.digit, 8);
assert.equal(st.over_under.side, 'over4', 'tie 1-1: over has the higher share');
assert.equal(st.even_odd.side, 'odd');
assert.equal(st.base, 'odd_over4');
assert.equal(basketStats(null, []), null);
// volatility: a calm window followed by wild ticks has a high recent/long ratio; the reverse is low
const calm = Array.from({ length: 270 }, (_, i) => 100 + (i % 2) * 0.01);
const wild = Array.from({ length: 30 }, (_, i) => 100 + (i % 2) * 0.5);
assert.ok(volatility([...calm, ...wild]).ratio > ONLY_VOL_RATIO && volatility([...calm, ...wild]).high === true);
assert.ok(volatility([...wild, ...calm]).ratio < ONLY_VOL_RATIO && volatility([...wild, ...calm]).high === false);
assert.equal(volatility([100, 100.1]).high, false);

// ---- the candidates ---------------------------------------------------------------------------------------------------------------
// last digits cycle so that the digit stats are known; the market is calm, then wild at the end (high volatility)
const digitsBody = Array.from({ length: 296 }, (_, i) => [0, 2, 4, 2, 4, 6, 0, 2, 4, 1, 3, 2, 4, 0, 7, 2, 4, 0, 6, 2][i % 20]);
const priceSeries = (body, tail) => {
    // tail 'wild' = the last 30 ticks swing hard (recent volatility far above the window's); 'quiet' = a wild first half then a quiet last 150 ticks
    const n = body.length + 4;
    const ds = [...body, 5, 7, 2, 0];
    return Array.from({ length: n }, (_, i) => {
        const swing = tail === 'wild' ? (i >= n - 30 ? 0.5 : 0.01) : tail === 'quiet' ? (i < n - 150 ? 0.5 : 0.005) : 0.01;
        return Number((100 + (i % 2) * swing + ds[i] / 100).toFixed(2));
    });
};
const wildScan = computeRunBias(priceSeries(digitsBody, 'wild'), 2);
const calmScan = computeRunBias(priceSeries(digitsBody, 'quiet'), 2);
assert.ok(wildScan.basket_stats && wildScan.total === 300, 'the scan carries the basket stats and the tick count');
const cands = computeBasketCandidates(wildScan, 'T');
const kinds = cands.map(x => x.basket_kind);
assert.deepEqual(kinds.sort(), ['digit', 'only'], 'high volatility: the digit basket and Only Ups + Only Downs');
for (const x of cands) {
    assert.equal(x.basket_legs.length, 2, 'EXACTLY TWO contracts');
    assert.deepEqual(x.pair_types, x.basket_legs);
    assert.equal(x.contract_type, x.basket_legs[0]);
    assert.equal(x.family, 'run_bias');
    assert.equal(x.entry, true);
    assert.equal(x.basket_entry, true);
    assert.ok(String(x.run_id).startsWith('300:basket:'), 'one new look per tick');
    assert.ok(x.audit && x.audit.kind === x.basket_kind && x.audit.legs.length === 2);
}
assert.deepEqual(BASKET_STAKE_SHARES, [0.5, 0.5]);
const dig = cands.find(x => x.basket_kind === 'digit');
const ow = cands.find(x => x.basket_kind === 'only');
assert.equal(dig.pair_key, wildScan.basket_stats.base, 'the digit basket is what the stats point to');
assert.equal(dig.basket_model.p_digit.length, 10);
assert.ok(Math.abs(dig.basket_model.p_digit.reduce((a, b) => a + b, 0) - 1) < 0.01, 'digit shares add up to 1');
assert.deepEqual(ow.basket_legs, ['RUNHIGH', 'RUNLOW'], 'both sides');
assert.equal(ow.pair_key, 'only_updown');
assert.ok(ow.confidence >= 60 && ow.confidence <= 100);
assert.equal(DIRECTIONAL_BASKETS.length, 1, 'Rise + Fall is no longer a basket');
assert.ok(!cands.some(x => x.basket_kind === 'rise_fall'));
// low volatility: only the digit basket, still available at once (no run, ranking or freshness filter)
assert.deepEqual(computeBasketCandidates(calmScan, 'T').map(x => x.basket_kind), ['digit']);
assert.equal(computeRunSignals(wildScan, 'T').filter(x => x.basket_kind).length, cands.length);
// not enough ticks: no candidates
assert.deepEqual(computeBasketCandidates(computeRunBias(priceSeries(digitsBody.slice(0, MIN_BASKET_SAMPLE - 10), 'wild'), 2), 'T'), []);

// ---- the precision block ----------------------------------------------------------------------------------------------------------
const ok = { dp: 2, source: 'deriv', inferred: 2, ok: true, reason: null };
const bad = { dp: 2, source: 'fallback', inferred: null, ok: false, reason: 'precision unknown: test' };
assert.ok(computeRunSignals(computeRunBias(priceSeries(digitsBody, 'wild'), 2, undefined, ok), 'T').some(x => x.basket_kind === 'digit' && x.entry === true));
const sBad = computeRunSignals(computeRunBias(priceSeries(digitsBody, 'wild'), 2, undefined, bad), 'T');
for (const x of sBad.filter(y => y.contract_type?.startsWith('DIGIT') || (y.pair_types ?? []).some(t => t.startsWith('DIGIT')))) {
    assert.equal(x.entry, false, 'digit entries are blocked while precision is not ok');
    assert.equal(x.precision_blocked, bad.reason);
    if (x.basket_entry !== undefined) assert.equal(x.basket_entry, false);
}
assert.ok(sBad.some(x => x.basket_kind === 'only' && x.entry === true), 'non-digit baskets are not affected by the digit precision');
assert.equal(computeRunBias(priceSeries(digitsBody, 'wild'), 2, undefined, { ...ok, dp: 3 }).decimals, 3, 'with a precision record the digits use THAT precision');

// the live feed: unverified until Deriv reports, then consistent; conflicts and a wrong decimal count block
const feed = new MarketFeed();
const sym = '1HZ10V';
feed._rebuildWindow(sym, priceSeries(digitsBody, 'wild'));
let pr = feed.getPrecision(sym);
assert.equal(pr.ok, false); assert.equal(pr.source, 'fallback'); assert.match(pr.reason, /unknown/);
assert.equal(feed.getSnapshot(sym).signals.filter(x => String(x.contract_type).startsWith('DIGIT') && x.family !== 'run_bias').length, 0, 'other digit signals are withheld while unverified');
feed.pip_sizes.set(sym, 2); feed.pip_verified.add(sym);
pr = feed.getPrecision(sym);
assert.equal(pr.ok, true, pr.reason); assert.equal(pr.source, 'deriv'); assert.equal(pr.inferred, 2);
assert.equal(feed.getSnapshot(sym).precision.ok, true);
feed._notePipConflict(sym, 'ticks say 3 decimals but 2 was reported before');
assert.equal(feed.getPrecision(sym).ok, false); assert.match(feed.getPrecision(sym).reason, /inconsistent/);
feed.pip_conflicts.delete(sym);
feed.pip_sizes.set(sym, 3);
assert.equal(feed.getPrecision(sym).ok, false, 'quotes print 2 decimals but Deriv says 3');
assert.match(feed.getPrecision(sym).reason, /quotes print 2/);
feed.pip_sizes.set(sym, 2);
assert.equal(feed.getPrecision(sym).ok, true);
feed._rebuildDigits(sym);
assert.ok(feed.windows.get(sym), 'digit window rebuilt');

console.log('twoBasket checks passed');
