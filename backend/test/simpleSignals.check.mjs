// The simple signals: digit basket (Even/Odd by the higher %, Over 4/Under 5 by the most and least appearing digit) and the volatility
// basket (Only Ups + Only Downs). Plus the decimal-precision gate.
import assert from 'node:assert/strict';
import { computeRunBias, computeSimpleSignals, frequencyBasketSignal, volatilityBasketSignal, VOL_HIGH } from '../src/runBias.js';

const px = digits => digits.map((d, i) => Number((100 + i * 0.1 + d / 100).toFixed(2))); // the last decimal of every price is the digit
const cycle = (pattern, times) => Array.from({ length: pattern.length * times }, (_, i) => pattern[i % pattern.length]);
const scanOf = (pattern, reported = 2) => computeRunBias(px(cycle(pattern, 40)), reported, 400);
const digitSig = scan => computeSimpleSignals(scan, 'T').find(x => x.freq_basket);

// Even / Odd by the higher %, Over 4 / Under 5 by the most and least appearing digits; exactly TWO contracts
let s = digitSig(scanOf([2, 2, 2, 4, 4, 6, 8, 1, 3])); // even 7/9; most appearing 2, 4 and 3 are under 5
assert.deepEqual(s.pair_types, ['DIGITEVEN', 'DIGITUNDER']);
assert.equal(s.pair_key, 'even_under5');
s = digitSig(scanOf([7, 7, 7, 9, 9, 3, 2, 6, 5])); // odd 7/9; most appearing 7, 9 and 5 are over 4
assert.deepEqual(s.pair_types, ['DIGITODD', 'DIGITOVER']);
s = digitSig(scanOf([6, 6, 6, 8, 8, 1, 2, 4, 5])); // NOT aligned: even 7/9, most appearing 6, 8 and 5 are over 4 -> Even + Over 4
assert.deepEqual(s.pair_types, ['DIGITEVEN', 'DIGITOVER']);
s = digitSig(scanOf([1, 1, 1, 3, 3, 9, 8, 6, 0])); // NOT aligned: odd 6/9, most appearing 1, 3 and 0 are under 5 -> Odd + Under 5
assert.deepEqual(s.pair_types, ['DIGITODD', 'DIGITUNDER']);
for (const p of [[2, 2, 2, 4, 4, 6, 8, 1, 3], [7, 7, 7, 9, 9, 3, 2, 6, 5], [6, 6, 6, 8, 8, 1, 2, 4, 5], [1, 1, 1, 3, 3, 9, 8, 6, 0]]) {
    const sig = digitSig(scanOf(p));
    assert.equal(sig.pair_types.length, 2, 'never a third contract');
    assert.equal(sig.entry, true);
    assert.ok(sig.confidence >= 1);
    assert.ok(String(sig.run_id).endsWith(':freq'));
}
// the digit 0 keeps its place: counts of 0 in the window
const zeros = scanOf([0, 0, 0, 2, 4]);
assert.equal(zeros.digits.counts[0], 120);
assert.equal(zeros.digits.counts[5], 0);

// Volatility: calm market -> no Only Ups + Only Downs; a sudden burst of big moves -> both sides, setup 17
const calm = Array.from({ length: 300 }, (_, i) => Number((100 + (i % 2) * 0.05 + i * 0.001).toFixed(2)));
assert.equal(volatilityBasketSignal(computeRunBias(calm, 2, 300), 'T'), null);
const wild = [...calm.slice(0, 280), ...Array.from({ length: 20 }, (_, i) => Number((100.3 + (i % 2 ? 2.5 : -2.5)).toFixed(2)))];
const vs = volatilityBasketSignal(computeRunBias(wild, 2, 300), 'T');
assert.ok(vs && computeRunBias(wild, 2, 300).volatility.ratio >= VOL_HIGH);
assert.deepEqual(vs.pair_types, ['RUNHIGH', 'RUNLOW']);
assert.equal(vs.basket_setup, 17);
assert.equal(vs.duration_ticks, 2);

// Only these two kinds are sent in the simple mode
for (const x of computeSimpleSignals(computeRunBias(wild, 2, 300), 'T')) assert.ok(x.freq_basket || x.vol_basket);

// Decimal precision: unknown (whole numbers) or inconsistent (reported 3, prices print 2) blocks the digit basket
const whole = computeRunBias(Array.from({ length: 200 }, (_, i) => 1000 + (i % 7)), 2, 200);
assert.equal(whole.precision_ok, false);
assert.equal(frequencyBasketSignal(whole, 'T'), null);
assert.equal(scanOf([2, 2, 2, 4, 4, 6, 8, 1, 3], 3).precision_ok, false, 'reported 3 decimals but the prices print 2');
assert.equal(frequencyBasketSignal(scanOf([2, 2, 2, 4, 4, 6, 8, 1, 3], 3), 'T'), null);
// trailing zeros: 4dp market whose quotes arrive without them, with a WRONG reported precision, is still read at 4dp and flagged as inconsistent
const four = Array.from({ length: 200 }, (_, i) => Number((1000 + Math.sin(i / 3) * 3 + (i % 10) / 10000).toFixed(4)));
assert.equal(computeRunBias(four, 2, 200).decimals, 4);
assert.equal(computeRunBias(four, 2, 200).precision_ok, false);
assert.equal(computeRunBias(four, 4, 200).precision_ok, true);
console.log('simpleSignals checks passed');
