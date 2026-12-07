// Pure checks for the digit frequency. Run: npm run check:digits
import assert from 'node:assert/strict';
import { preferredBase, digitFrequency, DIGIT_MIN_SUPPORT, BASE_OF_DIGIT } from '../src/digitFrequency.js';
import { basketTrack, simpleBasketSignals } from '../src/runBias.js';
import { computeRunBias, computeRunSignals, classifyDirection, basketFor } from '../src/runBias.js';

const rep = (d, k) => new Array(k).fill(d);

// ---- ranking: 1st, 2nd, 3rd most frequent and the least frequent digit
const a = digitFrequency([...rep(2, 30), ...rep(4, 25), ...rep(6, 20), ...rep(1, 10), ...rep(3, 9), ...rep(5, 8), ...rep(7, 7), ...rep(8, 6), ...rep(9, 5), ...rep(0, 4)]);
assert.equal(a.n, 124);
assert.deepEqual([a.first.digit, a.second.digit, a.third.digit, a.least.digit], [2, 4, 6, 0]);
assert.equal(a.first.count, 30);
assert.equal(a.first.pct, 24.19);
assert.deepEqual(a.key_digits, [2, 4, 6, 0]);
assert.equal(a.counts.reduce((x, y) => x + y, 0), 124, 'counts add up to the window');

// ---- ties: the most recently seen digit ranks higher among the most frequent; the longest-unseen digit is the least frequent
const t = digitFrequency([5, 5, 7, 7, 3, 3, 1, 1, 9, 9, 8, 6, 4, 2, 0, 0]); // 5,7,3,1,9,0 twice; 8,6,4,2 once
assert.equal(t.first.digit, 0, 'ties on 2 appearances: 0 was seen last, so it ranks first');
assert.deepEqual([t.second.digit, t.third.digit], [9, 1]);
assert.equal(t.least.digit, 8, 'ties on 1 appearance: 8 has not been seen for the longest');

// ---- support for the contracts
// top 3 = 2, 4, 6 (all even, all under-5 except 6), least = 0 (even, under 5)
assert.equal(a.contracts.even.support, 3, 'three even top digits; the least digit is even too, so it does not add');
assert.deepEqual(a.contracts.even.supporting, [2, 4, 6]);
assert.equal(a.contracts.odd.support, 1, 'only the (even) least digit supports Odd');
assert.deepEqual(a.contracts.odd.supporting, [0]);
assert.equal(a.contracts.under5.support, 2, '2 and 4 are under 5; 6 is over 4; the least digit 0 is under 5 so it does not add');
assert.equal(a.contracts.over4.support, 2, '6 is over 4 and the least digit 0 is not over 4');
// even: 2,4,6,8,0 -> 30+25+20+6+4 = 85 of 124
assert.equal(a.contracts.even.share, 68.55);
assert.equal(a.contracts.even.favoured, true);
assert.equal(a.contracts.even.strength, Math.round(2 * 20 + (68.55 - 50) * 2), '3 supporting digits = 40, plus 2 points per % above half the window');
assert.equal(a.contracts.odd.favoured, false);
assert.equal(a.contracts.odd.strength, 0, 'no strength unless the frequency is in favour');
assert.equal(DIGIT_MIN_SUPPORT, 2, 'two of the four key digits already make a bias: the AI does not wait for all four');
// a 2-2 tie with the opposite contract goes to the one whose digits filled more of the window
assert.equal(a.contracts.under5.support, a.contracts.over4.support);
assert.equal(a.contracts.under5.favoured, true, 'Under 5 (2 digits, 63% of the window) beats Over 4 (2 digits, 37%)');
assert.equal(a.contracts.over4.favoured, false);
assert.equal(a.contracts.under5.strength, Math.round(1 * 20 + (62.9 - 50) * 2));
// two supporting digits are enough
const two = digitFrequency([...rep(2, 12), ...rep(4, 11), ...rep(0, 10), ...rep(6, 10), ...rep(8, 1), ...rep(1, 11), ...rep(3, 9), ...rep(5, 8), ...rep(7, 8), ...rep(9, 8)]);
assert.deepEqual(two.key_digits, [2, 1, 4, 8]);
assert.equal(two.contracts.even.support, 2);
assert.equal(two.contracts.odd.support, 2);
assert.equal(two.contracts.even.share, two.contracts.odd.share, 'even 44 vs odd 44 of 88');
assert.equal(two.contracts.even.favoured, true, 'an exact tie on support AND share goes to the side that holds the 1st (most frequent) digit: 2 is Even');
assert.equal(two.contracts.odd.favoured, false, 'and the AI still never leans both ways');
const lean = digitFrequency([...rep(2, 12), ...rep(4, 11), ...rep(0, 10), ...rep(6, 10), ...rep(8, 3), ...rep(1, 11), ...rep(3, 9), ...rep(5, 8), ...rep(7, 8), ...rep(9, 8)]);
assert.equal(lean.contracts.even.support, 2);
assert.equal(lean.contracts.even.favoured, true, '2 supporting digits and a bigger share: Even is favoured');
assert.equal(lean.contracts.odd.favoured, false);
assert.equal(lean.contracts.even.strength >= 20, true, 'a favoured contract always clears the AI default minimum signal strength of 20');

// ---- the least digit counts FOR the opposite contract
const b = digitFrequency([...rep(1, 20), ...rep(3, 18), ...rep(5, 16), ...rep(0, 12), ...rep(2, 11), ...rep(4, 10), ...rep(6, 9), ...rep(8, 8), ...rep(9, 7), ...rep(7, 3)]);
assert.deepEqual([b.first.digit, b.second.digit, b.third.digit, b.least.digit], [1, 3, 5, 7]);
assert.equal(b.contracts.odd.support, 3, 'top 1,3,5 are odd; the odd least digit 7 does not add');
assert.equal(b.contracts.even.support, 1, 'only the odd least digit points away from odd, i.e. towards Even');
const c = digitFrequency([...rep(2, 20), ...rep(4, 18), ...rep(1, 16), ...rep(0, 12), ...rep(6, 11), ...rep(8, 10), ...rep(3, 9), ...rep(5, 8), ...rep(9, 7), ...rep(7, 4)]);
assert.deepEqual([c.first.digit, c.second.digit, c.third.digit, c.least.digit], [2, 4, 1, 7]);
assert.equal(c.contracts.even.support, 3, '2 and 4 are even, and the rare odd digit 7 leaves the even digits to appear: 3 of 4');
assert.equal(c.contracts.even.supporting.includes(7), true);
assert.equal(digitFrequency([]), null);

// ---- WHICH DIGIT BASKET: the RANKED digits decide, in order (1st, 2nd, 3rd most frequent). Every digit belongs to exactly one of the four baskets.
{
    const pick = (...lead) => preferredBase({ ranked: [...lead, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(d => !lead.includes(d))] });
    assert.equal(pick(2, 4, 6).key, 'even_under5', "the owner's example: leading digits 2, 4, 6 -> Even + Under 5 (2 and 4 qualify for both)");
    assert.match(pick(2, 4, 6).reason, /leading digits 2, 4, 6: 2 and 4 qualify for Even \+ Under 5 \(2 of 3\)/);
    assert.equal(pick(6, 2, 4).key, 'even_under5', 'the basket holding most of the leading digits wins even when the 1st digit is in another one');
    assert.equal(pick(5, 7, 9).key, 'odd_over4');
    assert.equal(pick(6, 8, 0).key, 'even_over4');
    assert.equal(pick(1, 3, 8).key, 'odd_under5');
    assert.equal(pick(6, 1, 5).key, 'even_over4', 'all three point to different baskets: the 1st digit (6) decides');
    assert.equal(pick(1, 6, 5).key, 'odd_under5', 'all three point to different baskets: the 1st digit (1) decides');
    assert.equal(pick(5, 1, 6).key, 'odd_over4');
    assert.match(pick(6, 1, 5).reason, /highest-ranked digit decides/);
    const p = pick(2, 4, 6);
    assert.deepEqual([p.parity, p.size], ['even', 'under5']);
    assert.deepEqual(p.leading, [2, 4, 6]);
    assert.equal(preferredBase(null), null);
    assert.equal(preferredBase({ ranked: [1, 2] }), null);
    // the four baskets partition the digits: every digit is in exactly one
    const seen = new Set();
    for (let d = 0; d <= 9; d++) { assert.ok(BASE_OF_DIGIT[d], `digit ${d}`); seen.add(BASE_OF_DIGIT[d]); }
    assert.equal(seen.size, 4);
    assert.deepEqual(Object.entries(BASE_OF_DIGIT).filter(([, k]) => k === 'even_under5').map(([d]) => Number(d)), [0, 2, 4]);
    assert.deepEqual(Object.entries(BASE_OF_DIGIT).filter(([, k]) => k === 'odd_over4').map(([d]) => Number(d)), [5, 7, 9]);
    assert.deepEqual(Object.entries(BASE_OF_DIGIT).filter(([, k]) => k === 'even_over4').map(([d]) => Number(d)), [6, 8]);
    assert.deepEqual(Object.entries(BASE_OF_DIGIT).filter(([, k]) => k === 'odd_under5').map(([d]) => Number(d)), [1, 3]);
    // it is NOT the independent supports: here Even and Over 4 each have more support than Odd / Under 5, but the leading digits 1, 3, 8 select Odd + Under 5
    const f = digitFrequency([...rep(1, 30), ...rep(3, 28), ...rep(8, 26), ...rep(2, 12), ...rep(4, 10), ...rep(6, 9), ...rep(9, 8), ...rep(5, 7), ...rep(7, 6), ...rep(0, 5)]);
    assert.equal(preferredBase(f).key, 'odd_under5');
    // random windows: always one of the four, always built from the leading digits, never the least frequent digit
    let seed = 99;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let w = 0; w < 2000; w++) {
        const q = digitFrequency(Array.from({ length: 300 }, () => Math.floor(rnd() * 10)));
        const b = preferredBase(q);
        assert.ok(['even_under5', 'odd_over4', 'even_over4', 'odd_under5'].includes(b.key));
        assert.deepEqual(b.leading, q.ranked.slice(0, 3));
        assert.ok(b.digits.every(d => b.leading.includes(d) && BASE_OF_DIGIT[d] === b.key), 'the basket is made of its own leading digits');
        const counts = {};
        for (const d of b.leading) counts[BASE_OF_DIGIT[d]] = (counts[BASE_OF_DIGIT[d]] ?? 0) + 1;
        assert.equal(counts[b.key], Math.max(...Object.values(counts)), 'it holds the most leading digits');
    }
}

// ---- the scan carries it, and the gate follows it
const price = (cents, d) => Math.floor(cents / 10) * 10 + d; // a price whose last cent-digit is d
const series = digits => {
    let base = 10000;
    return digits.map(d => { base += 10; return price(base, d) / 100; });
};
// 90 ticks, mostly even digits, ending on a run of three even ticks
const evenish = [];
for (let i = 0; i < 90; i++) evenish.push(i % 6 === 0 ? 3 : [2, 4, 6, 0, 8][i % 5]);
evenish.push(2, 4, 6);
const scan = computeRunBias(series(evenish), 2);
assert.ok(scan.digits && scan.digits.n === scan.n, 'digit frequency is part of the scan');
assert.equal(scan.digits.contracts.even.favoured, true);
const evenSig = computeRunSignals(scan, 'T').find(x => x.contract_type === 'DIGITEVEN' && x.run && x.run.min_run === 3);
assert.ok(evenSig && evenSig.digit_freq && evenSig.digit_freq.favoured, 'Even carries its digit frequency');
// the same scan with the digit frequency turned against Even blocks the entry
const against = JSON.parse(JSON.stringify(scan));
against.digits.contracts.even.favoured = false;
against.digits.contracts.even.strength = 0;
assert.equal(computeRunSignals(against, 'T').some(x => x.entry && x.contract_type === 'DIGITEVEN' && !x.pair_types), false, 'no single Even entry when the frequency is not in its favour');
// a pair needs BOTH legs in favour: a history that ends on three digits inside 0, 2, 4 (a pair run), with the frequency set by hand
const pairDigits = [];
for (let i = 0; i < 90; i++) pairDigits.push([2, 4, 0, 4, 2, 0, 1, 3][i % 8]);
pairDigits.push(1, 2, 4, 0); // a breaker first, so the run is exactly 3 and fresh
const pairScan = computeRunBias(series(pairDigits), 2);
const forced = (even, under5) => {
    const x = JSON.parse(JSON.stringify(pairScan));
    x.digits.contracts.even.favoured = even;
    x.digits.contracts.under5.favoured = under5;
    return computeRunSignals(x, 'T').some(sg => sg.entry && sg.pair_key === 'even_under5' && !sg.basket_kind);
};
assert.equal(forced(true, true), true, 'Even + Under 5 fires when the frequency favours both legs');
assert.equal(forced(true, false), false, 'Even + Under 5 needs the frequency to favour Under 5 as well');
assert.equal(forced(false, true), false, 'and Even');
// ---- the directional (third) contract: live trend + the last five NON-FLAT moves; no default, no last-tick guess
const walk = moves => { // builds prices from a list of 'u' / 'd' / 'f' steps
    const out = [100];
    for (const m of moves) out.push(Number((out[out.length - 1] + (m === 'u' ? 1 : m === 'd' ? -1 : 0)).toFixed(2)));
    return out;
};
const dir = (trend, steps) => classifyDirection(trend, walk(steps));
assert.equal(dir('bullish', 'ddduuuu').klass, 'strong_bullish', '3 up in a row + 4 of 5 up + bullish trend = Only Ups');
assert.equal(dir('bullish', 'dduuuu').klass, 'strong_bullish', 'last 3 up and 4 of the last 5 up');
assert.equal(dir('bearish', 'uuudddd').klass, 'strong_bearish');
assert.equal(dir('bullish', 'uuduuu').momentum, true);
assert.equal(dir('bullish', 'uduudu').klass, 'moderate_bullish', '3 of 5 up, not 3 in a row = Rise');
assert.equal(dir('bullish', 'duuddu').klass, 'moderate_bullish', '3 of 5 up, last move up');
assert.equal(dir('bullish', 'uuuuud').klass, 'moderate_bullish', '4 of 5 up but the LAST move is down: the last 3 are not all up, so it is Rise, not Only Ups');
assert.equal(dir('bullish', 'uuuudu').klass, 'moderate_bullish', '4 of 5 up without 3 in a row at the end = Rise');
assert.equal(dir('bearish', 'dudduu').klass, 'none', 'a bearish trend needs 3 of the last 5 moves DOWN');
assert.equal(dir('bearish', 'duddud').klass, 'moderate_bearish', '3 of 5 down = Fall');
assert.equal(dir('bullish', 'uuuudd').klass, 'none', 'a bullish trend whose last 2 moves are both down contradicts it (3 of 5 up but a reversal)');
assert.equal(dir('bullish', 'dddduu').klass, 'none', 'only 2 of 5 up with a bullish trend = conflict = no direction');
assert.equal(dir('bearish', 'uuuudd').klass, 'none');
assert.equal(dir('none', 'uuuuuu').klass, 'none', 'no confirmed trend = NO DIRECTION even if every move is up');
assert.equal(dir('none', 'uuuuuu').direction, null, 'and no invented direction: not bullish');
assert.match(dir('none', 'uuuuuu').reason, /no confirmed trend/);
assert.equal(dir('bullish', 'uuu').klass, 'none', 'fewer than 5 non-flat moves = insufficient data');
assert.match(dir('bullish', 'uuu').reason, /insufficient/);
assert.deepEqual(dir('bullish', 'uufufuuu').moves, ['u', 'u', 'u', 'u', 'u'].map(() => 'up'), 'flat ticks are ignored, never counted as up or down');
assert.equal(dir('bullish', 'uufufuuu').klass, 'strong_bullish');
assert.equal(dir('bullish', 'ufuffu').klass, 'none', 'flat ticks do not count: only 3 non-flat moves');
assert.equal(classifyDirection('bullish', []).klass, 'none', 'no prices = none');
for (const t of ['bullish', 'bearish', 'none']) for (const st of ['uuuuuu', 'dddddd', 'uduudu', 'dudduu', 'uuudud', 'dddudu']) {
    const r = dir(t, st);
    if (r.direction) assert.equal(r.direction, t, 'the direction is always the confirmed trend side: a bullish reading never picks a bearish contract');
    assert.equal(r.momentum, r.klass.startsWith('strong'), 'strong = momentum (Only Ups/Downs), moderate = drift (Rise/Fall)');
}
// ---- WHAT THE BASKETS TRACK (no entry filters): Over / Under from the most and least appearing digit, Even / Odd from the high % and low %
{
    const track = counts => basketTrack({ digits: digitFrequency(counts.flatMap((c, d) => rep(d, c))), directional: { only_up: 0.3, only_down: 0.25, windows2: 200 } });
    // most appearing 7 (over), least appearing 2 (under): they agree -> Over 4 with 3 points; Odd has the high % (60 v 40)
    let t = track([8, 10, 4, 10, 9, 10, 9, 20, 10, 10]);
    assert.equal(t.most.digit, 7);
    assert.equal(t.least.digit, 2);
    assert.equal(t.size, 'over4');
    assert.equal(t.size_score, 3);
    assert.equal(t.parity, 'odd');
    assert.equal(t.key, 'odd_over4');
    assert.equal(t.label, 'Odd + Over 4');
    assert.equal(t.even_pct, 40);
    assert.equal(t.odd_pct, 60);
    // most 7 (over) and least 8 (also over): the most appearing digit counts 2 for Over, the least appearing 1 for Under -> Over 4 with 2 points
    t = track([10, 10, 10, 10, 10, 10, 10, 20, 2, 8]);
    assert.equal(t.least.digit, 8);
    assert.equal(t.size, 'over4');
    assert.equal(t.size_score, 2);
    // most 3 (under), least 6 (over): they agree -> Under 5; Even has the high %
    t = track([14, 8, 14, 20, 14, 8, 2, 8, 8, 4]);
    assert.equal(t.most.digit, 3);
    assert.equal(t.least.digit, 6);
    assert.equal(t.size, 'under5');
    assert.equal(t.parity, 'even'); // 0,2,4,6,8 = 14+14+14+2+8 = 52 v 48
    assert.equal(t.key, 'even_under5');
    // the four bases are all reachable from the two answers
    assert.equal(track([2, 2, 2, 2, 2, 20, 30, 20, 20, 0]).key, 'even_over4'); // most 6 (over), least 9 (over): over, 2 pts; even 2+30+20 = 52
    assert.equal(track([10, 30, 10, 20, 10, 10, 2, 5, 3, 0]).key, 'odd_under5'); // most 1 (under), least 9 (over): under, 3 pts; odd 30+20+10+5+0 = 65
    // Even = Odd: the parity of the most appearing digit decides
    t = track([10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
    assert.ok(['even', 'odd'].includes(t.parity));
    // volatility = how often the price moved the same way twice in a row
    assert.equal(t.volatility, 0.55);
    assert.equal(t.only_up, 0.3);
    assert.equal(t.windows, 200);
    // no digits (precision blocked / too little data): only the volatility is reported
    const nd = basketTrack({ digits: null, directional: { only_up: 0.2, only_down: 0.2, windows2: 100 } });
    assert.equal(nd.digits_ok, false);
    assert.equal(nd.volatility, 0.4);
}

// ---- THE BASKET SIGNALS: one digit basket and one Only Ups + Only Downs candidate per market per tick, nothing waited for
{
    const scan = tick => ({ digits: digitFrequency([8, 10, 4, 10, 9, 10, 9, 20, 10, 10].flatMap((c, d) => rep(d, c))), directional: { only_up: 0.3, only_down: 0.25, windows2: 200, windows1: 201, rise: 0.5, fall: 0.5 }, tick_index: tick, trend: 'none', rows: [], n: 300 });
    const info = dir('none', 'uuuuuu');
    const sigs = simpleBasketSignals(scan(500), 'T', info, false);
    assert.equal(sigs.length, 2);
    const digit = sigs.find(x => x.basket_kind === 'digit');
    assert.equal(digit.pair_key, 'odd_over4');
    assert.deepEqual(digit.pair_types, ['DIGITODD', 'DIGITOVER']);
    assert.equal(digit.entry, true, 'a digit basket is an entry at once: no run of ticks is waited for');
    assert.equal(digit.basket_entry, true);
    assert.equal(digit.basket_setup, 2);
    assert.equal(digit.run_id, 'rank:500');
    assert.ok(digit.confidence >= 20 && digit.confidence <= 100);
    assert.equal(digit.basket_track.key, 'odd_over4');
    assert.equal(digit.basket_stats.kind, 'digit');
    assert.match(digit.audit.base_reason, /most appearing digit 7 \(20%\), least appearing 2 \(4%\) -> Over 4; Even\/Odd: Even 40% vs Odd 60% -> Odd/);
    const ou = sigs.find(x => x.basket_kind === 'directional');
    assert.equal(ou.pair_key, 'only_ups_downs');
    assert.deepEqual(ou.pair_types, ['RUNHIGH', 'RUNLOW']);
    assert.equal(ou.entry, false, 'a candidate: no other mode can buy it');
    assert.equal(ou.basket_candidate, true);
    assert.equal(ou.basket_setup, 5);
    assert.equal(ou.volatility, 0.55);
    assert.equal(ou.confidence, 55, 'the more volatile market ranks first');
    assert.equal(ou.duration_ticks, 2);
    assert.equal(ou.run_id, 'dir:only_ups_downs:500');
    assert.equal(ou.basket_stats.p_both, 0);
    // the next tick is a new look
    assert.equal(simpleBasketSignals(scan(501), 'T', info, false).find(x => x.basket_kind === 'digit').run_id, 'rank:501');
    // blocked precision: no digit basket, Only Ups + Only Downs still works (it reads no digit)
    const blocked = simpleBasketSignals({ ...scan(500), digits: null }, 'T', info, true);
    assert.deepEqual(blocked.map(x => x.pair_key), ['only_ups_downs']);
    assert.equal(simpleBasketSignals(scan(500), 'T', info, true).some(x => x.basket_kind === 'digit'), false);
    // too few windows: no Only Ups + Only Downs candidate
    assert.equal(simpleBasketSignals({ ...scan(500), directional: { only_up: 0.3, only_down: 0.3, windows2: 10 } }, 'T', info, false).some(x => x.basket_kind === 'directional'), false);
    // the pair signals of the other modes carry NO basket fields any more
    const withPairs = computeRunSignals(JSON.parse(JSON.stringify(pairScan)), 'T').filter(x => x.pair_types && !x.basket_kind);
    assert.ok(withPairs.length > 0);
    for (const x of withPairs) {
        assert.equal(x.basket_entry, undefined);
        assert.equal(x.basket_setup, undefined);
    }
}

// ---- property check on random digit windows: the bias never leans both ways, and it follows the key digits exactly
{
    let seed = 777;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    let favouredAny = 0;
    for (let w = 0; w < 3000; w++) {
        const digits = Array.from({ length: 300 }, () => Math.floor(rnd() * 10));
        const f = digitFrequency(digits);
        assert.equal(f.counts.reduce((x, y) => x + y, 0), 300);
        for (const [k, o] of [['even', 'odd'], ['odd', 'even'], ['over4', 'under5'], ['under5', 'over4']]) {
            const me = f.contracts[k];
            assert.equal(me.support + f.contracts[o].support, 4, 'each key digit supports exactly one of a pair of opposite contracts');
            assert.equal(me.favoured && f.contracts[o].favoured, false, 'a contract and its opposite are never both favoured');
            if (me.favoured) {
                favouredAny += 1;
                assert.ok(me.support >= 2, 'favoured needs at least 2 of the 4 key digits');
                assert.ok(me.strength >= 20, 'and clears the default minimum signal strength');
            } else assert.equal(me.strength, 0);
        }
        assert.equal(f.contracts.even.favoured || f.contracts.odd.favoured, true, 'one of Even / Odd is always favoured: no dead zone');
        assert.equal(f.contracts.over4.favoured || f.contracts.under5.favoured, true, 'one of Over 4 / Under 5 is always favoured: no dead zone');
        assert.ok(f.counts[f.first.digit] >= f.counts[f.second.digit] && f.counts[f.second.digit] >= f.counts[f.third.digit], 'ranking is by frequency');
        assert.ok(f.counts[f.least.digit] <= Math.min(...f.counts), 'the least digit has the fewest appearances');
    }
    assert.ok(favouredAny > 0);
}


// ---- the supplied backend snapshot, rebuilt as 300-tick digit windows (counts per digit 0-9, no ties among the key digits): supports, shares,
// strengths and the live-selected base must match. These are VALIDATION windows only: the bot calculates every market live and hard-codes nothing.
{
    const windows = {
        V10: { counts: [23, 31, 16, 27, 36, 20, 37, 39, 41, 30], even: [2, 51], odd: [2, 49], over4: [4, 56], under5: [0, 44], strength: { over4: 71 }, base: 'even_over4' },
        V25: { counts: [30, 30, 28, 30, 34, 33, 24, 28, 31, 32], even: [1, 49], odd: [3, 51], over4: [2, 49], under5: [2, 51], strength: { odd: 42, under5: 21 }, base: 'odd_over4' },
        V50: { counts: [31, 28, 36, 27, 31, 32, 18, 25, 30, 42], even: [1, 49], odd: [3, 51], over4: [2, 49], under5: [2, 51], strength: { odd: 43, under5: 22 }, base: 'odd_over4' },
        V75: { counts: [25, 30, 36, 26, 29, 27, 27, 35, 42, 23], even: [3, 53], odd: [1, 47], over4: [2, 51], under5: [2, 49], strength: { even: 46, over4: 23 }, base: 'even_over4' },
        V100: { counts: [26, 30, 40, 37, 28, 24, 28, 25, 33, 29], even: [3, 52], odd: [1, 48], over4: [1, 46], under5: [3, 54], strength: { even: 43, under5: 47 }, base: 'even_under5' },
    };
    for (const [m, w] of Object.entries(windows)) {
        assert.equal(w.counts.reduce((a, b) => a + b, 0), 300, `${m}: 300 ticks`);
        const digits = [];
        w.counts.forEach((c, d) => { for (let k = 0; k < c; k++) digits.push(d); });
        for (let i = digits.length - 1; i > 0; i--) { const j = (i * 7919 + 13) % (i + 1); [digits[i], digits[j]] = [digits[j], digits[i]]; } // any order: no ties, so order does not matter
        const f = digitFrequency(digits);
        for (const k of ['even', 'odd', 'over4', 'under5']) {
            assert.equal(f.contracts[k].support, w[k][0], `${m} ${k} support`);
            assert.equal(Math.round(f.contracts[k].share), w[k][1], `${m} ${k} share`);
        }
        for (const [k, v] of Object.entries(w.strength)) assert.equal(f.contracts[k].strength, v, `${m} ${k} strength`);
        const base = preferredBase(f);
        assert.equal(base.key, w.base, `${m}: the ranked digits select ${w.base}`);
        assert.equal(f.contracts.even.favoured !== f.contracts.odd.favoured, true, `${m}: exactly one of Even / Odd`);
        assert.equal(f.contracts.over4.favoured !== f.contracts.under5.favoured, true, `${m}: exactly one of Over 4 / Under 5`);
        assert.equal(f.n, 300);
    }
    // the base follows the live data: change the window and the base changes with it (nothing is permanent)
    const flip = [];
    [60, 5, 50, 5, 55, 5, 50, 5, 55, 10].forEach((c, d) => { for (let k = 0; k < c; k++) flip.push(d); }); // evens dominate, 8 and 9 are rare
    assert.equal(preferredBase(digitFrequency(flip)).parity, 'even'); // 0, 2, 4, 6 lead: even
    assert.equal(preferredBase(null), null);
    // the window is the freshest 300 ticks
    const long = Array.from({ length: 450 }, (_, i) => (i < 150 ? 0 : i % 10));
    assert.equal(computeRunBias(series(long), 2).digits.n, 300, 'the window stays at the freshest 300 ticks');
}
console.log('digitFrequency checks passed');
