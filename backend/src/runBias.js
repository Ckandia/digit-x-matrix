// Run bias. Pure and stateless: reads a rolling window of raw prices for ONE symbol and reports, for each contract,
// how often 2 or 3 (or more) ticks IN A ROW favoured it (a "run"), and whether such a run is happening right now.
//
// What counts as a tick in favour of a contract:
//   Even / Odd        the last digit is even / odd          (even 2,4,6   odd 1,3,7)
//   Over 4 / Under 5  the last digit is 5-9 / 0-4           (over 4: 5,8,9   under 5: 2,1,4)
//   Rise / Fall       the price moved up / down from the tick before
//   Only Up / Down    the same as Rise / Fall: a run of rising (falling) ticks is exactly what Only Ups (Only Downs) needs
//
// Per contract the report carries: runs (how many separate runs of the shortest analysed length appeared in the window), ticks_in_runs (how many ticks sat
// inside them), longest run, the CURRENT run length, and a bias in percent: that contract's share of all run ticks of the pair
// (Even vs Odd, Over 4 vs Under 5, Rise vs Fall, ...). 50 = balanced; the higher the number, the more the market is favouring it.
// An ENTRY signal is raised, per level (see LEVELS), when the current run has just reached that level AND the bias on that level is
// at least 50 + MIN_ENTRY_BIAS_EDGE.
//
// This is a description of the last few hundred ticks. Deriv's synthetic indices are random processes: a bias reading is not a
// validated edge, and every contract still pays less than 2x. The numbers are here so the AI has a consistent, fast signal.

import { detectTrend, TREND_WINDOW } from './trend.js';
import { digitFrequency, preferredBase, DIGIT_GATE_ON } from './digitFrequency.js';

export const MIN_RUN = 2; // the shortest run any contract is analysed on
export const RUN_WINDOW = 300; // ticks the bias is measured on (the freshest, so it follows the market)
export const MIN_RUN_SAMPLE = 60; // ticks needed before anything is reported
export const MIN_ENTRY_BIAS_EDGE = 5; // bias must be at least 55 for an entry signal
export const SINGLE_BASKET_ON = (process.env.SINGLE_BASKET ?? 'on') !== 'off'; // 2 ticks in a row on ONE leg of the ranked basket are enough to open that basket
export const DIRECTIONAL_BASKETS_ON = (process.env.DIRECTIONAL_BASKETS ?? 'on') !== 'off'; // Only Ups + Only Downs and Rise + Fall are offered to the AI as candidates
export const DIRECTIONAL_PREFILTER_EV = -0.1; // a directional candidate is dropped when even the ESTIMATED payouts expect to lose more than 10% of the stake
export const MOMENTUM_TICKS = 3; // kept for older callers; the basket no longer has a third contract, so nothing picks Only Ups / Rise by momentum any more
export const FRESH_SLACK = 1; // a level still fires when the run is at most this many ticks past it (a late poll), never on an old run
const MAX_EXTRA_SIGNALS = 3; // per symbol, besides the entry signals

/**
 * The run lengths each contract is analysed and fired on (the owner's rules):
 *   Even / Odd, Over 4 / Under 5   BOTH 2 and 3 consecutive ticks, every market, fire whenever a level's condition is met
 *   Only Ups / Only Downs          2 ticks and above (the AI fires both at the same time)
 *   Rise / Fall                    2 or more consecutive ticks
 */
/** Contracts that need a trend on the 1-tick chart before they may fire. */
export const TREND_NEEDED = { rise: 'bullish', only_up: 'bullish', fall: 'bearish', only_down: 'bearish' };

export const LEVELS = {
    even: [2, 3],
    odd: [2, 3],
    over4: [2, 3],
    under5: [2, 3],
    rise: [2],
    fall: [2],
    only_up: [2],
    only_down: [2],
};

export const RUN_CONTRACTS = [
    { key: 'even', contract_type: 'DIGITEVEN', label: 'Even', pair: 'odd', duration: 1 },
    { key: 'odd', contract_type: 'DIGITODD', label: 'Odd', pair: 'even', duration: 1 },
    { key: 'over4', contract_type: 'DIGITOVER', label: 'Over 4', pair: 'under5', duration: 1 },
    { key: 'under5', contract_type: 'DIGITUNDER', label: 'Under 5', pair: 'over4', duration: 1 },
    { key: 'rise', contract_type: 'CALL', label: 'Rise', pair: 'fall', duration: 1 },
    { key: 'fall', contract_type: 'PUT', label: 'Fall', pair: 'rise', duration: 1 },
    { key: 'only_up', contract_type: 'RUNHIGH', label: 'Only Ups', pair: 'only_down', duration: 2 },
    { key: 'only_down', contract_type: 'RUNLOW', label: 'Only Downs', pair: 'only_up', duration: 2 },
];

const round2 = n => Math.round(n * 100) / 100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * The number of decimal places a market really prints, read from its own prices. Deriv sends quotes as JSON numbers, so 100.50
 * arrives as 100.5: the trailing 0 is gone and the last digit would be read as 5. Every market has its own precision, and a wrong or
 * missing pip size silently turns every digit 0 into the digit before it. Across 60+ ticks at least one price shows its full precision
 * (the chance that none does is 0.1^60), so the largest number of decimals seen is the market's real precision.
 */
export const inferDecimals = prices => {
    let max = 0;
    for (const p of prices) {
        const t = String(Number(p));
        if (t.includes('e')) continue;
        const dot = t.indexOf('.');
        const d = dot < 0 ? 0 : t.length - dot - 1;
        if (d > max) max = d;
    }
    return max;
};

export const lastDigit = (price, decimals = 2) => {
    const fixed = Number(price).toFixed(Number.isInteger(decimals) ? decimals : 2);
    return Number(fixed[fixed.length - 1]);
};

/**
 * ONE authoritative precision for a market's digits: the pip size Deriv reports for it (active_symbols / the tick frame), kept by the market feed.
 * The number of decimals the prices print is only a CROSS-CHECK, never a replacement, and a built-in fallback table is not trusted for digits.
 * Digit-based entries (Even / Odd / Over 4 / Under 5, every pair and basket built on them) are BLOCKED, not guessed, when:
 *   - the pip size is missing or not a whole number of decimals (0-8), or
 *   - it is only the fallback guess and Deriv has not confirmed it yet (`source` !== 'deriv'), or
 *   - the prices disagree with it: they print MORE decimals than the pip size, or (over a full sample) fewer. Deriv quotes arrive as JSON numbers, so a
 *     trailing zero is lost on the way in; the digit is read after padding back to the pip size (lastDigit does that with toFixed). With 60+ ticks at
 *     least one price shows the full precision (the chance that none does is 0.1^60), so a lower count over a full sample means the pip size is wrong.
 * Price-based contracts (Rise / Fall, Only Ups / Downs) do not read digits and are not affected.
 * @returns {{ ok: boolean, decimals: number | null, seen: number, source: string, reason?: string }}
 */
export function checkPrecision(prices, pip_size, source = 'deriv') {
    const seen = inferDecimals(prices);
    if (!Number.isInteger(pip_size) || pip_size < 0 || pip_size > 8) return { ok: false, decimals: null, seen, source, reason: 'the market precision (pip size) is unknown' };
    if (source !== 'deriv') return { ok: false, decimals: pip_size, seen, source, reason: `the pip size (${pip_size}) is only a built-in fallback, Deriv has not confirmed it yet` };
    if (seen > pip_size) return { ok: false, decimals: pip_size, seen, source, reason: `Deriv's pip size says ${pip_size} decimals but the prices print ${seen}` };
    if (prices.length >= MIN_RUN_SAMPLE && seen < pip_size) return { ok: false, decimals: pip_size, seen, source, reason: `Deriv's pip size says ${pip_size} decimals but, over ${prices.length} ticks, the prices never print more than ${seen}` };
    return { ok: true, decimals: pip_size, seen, source };
}

/** For every tick of `prices` (index >= 1) and every contract: is that tick in favour? Returns { key: boolean[] } aligned to prices. */
export function favourFlags(prices, decimals = 2) {
    const n = prices.length;
    const flags = Object.fromEntries(RUN_CONTRACTS.map(c => [c.key, new Array(n).fill(false)]));
    for (let i = 0; i < n; i++) {
        const d = lastDigit(prices[i], decimals);
        flags.even[i] = d % 2 === 0;
        flags.odd[i] = d % 2 === 1;
        flags.over4[i] = d > 4;
        flags.under5[i] = d < 5;
        if (i === 0) continue;
        const move = prices[i] - prices[i - 1];
        flags.rise[i] = move > 0;
        flags.fall[i] = move < 0;
        flags.only_up[i] = move > 0;
        flags.only_down[i] = move < 0;
    }
    return flags;
}

/** Runs of >= minRun consecutive true flags: how many, how many ticks they hold, the longest, and the run that ends at the last tick. */
export function runStats(flag, minRun = MIN_RUN) {
    let runs = 0;
    let ticks_in_runs = 0;
    let longest = 0;
    let len = 0;
    let current_start = -1;
    const close = () => {
        if (len >= minRun) {
            runs += 1;
            ticks_in_runs += len;
        }
        if (len > longest) longest = len;
        len = 0;
    };
    for (let i = 0; i < flag.length; i++) {
        if (flag[i]) {
            if (len === 0) current_start = i;
            len += 1;
        } else if (len) close();
    }
    const current = len; // a run still open at the last tick
    close();
    return { runs, ticks_in_runs, longest, current, current_start: current ? current_start : -1 };
}

/**
 * THE ENTRY / EXIT TICKS. A pattern is complete on tick i (the last tick of the run). The AI buys right after it, so:
 *   entry tick = tick i + ENTRY_DELAY      (the first tick after the purchase)
 *   exit tick  = entry tick + duration     (1 tick for Even/Odd, Over/Under, Rise/Fall; 2 for Only Ups/Downs)
 * and the contract wins or loses on the EXIT tick:
 *   Even/Odd, Over 4/Under 5   the last digit of the exit tick (0 counts: even, and under 5)
 *   Rise/Fall                  exit price strictly above/below the entry price (a flat tick loses both)
 *   Only Ups/Downs             every tick after the entry rises/falls (one flat or reversed tick loses)
 * The history is replayed with exactly this rule, so each level reports how the contract really finished after the same pattern.
 */
export const ENTRY_DELAY = 1;
export const MIN_OUTCOME_SAMPLE = 10; // replays needed before the hit rate may veto an entry
export const BREAK_EVEN_PCT = 52; // these contracts pay about 1.9x the stake, so they must win about 52.6% to break even
const DURATION = Object.fromEntries(RUN_CONTRACTS.map(c => [c.key, c.duration]));
const NEEDS_BREAK_EVEN = new Set(['even', 'odd', 'over4', 'under5', 'rise', 'fall']); // Only Ups/Downs are bought as a pair: judged on the pair, not alone

/** Did `key` win when bought after the pattern ended on tick i? null when the history stops before the exit tick. */
export function settleAt(key, prices, i, decimals = 2) {
    const entry = i + ENTRY_DELAY;
    const exit = entry + DURATION[key];
    if (exit >= prices.length) return null;
    const digit = lastDigit(prices[exit], decimals);
    switch (key) {
        case 'even': return digit % 2 === 0;
        case 'odd': return digit % 2 === 1;
        case 'over4': return digit > 4;
        case 'under5': return digit < 5;
        case 'rise': return prices[exit] > prices[entry];
        case 'fall': return prices[exit] < prices[entry];
        case 'only_up': for (let t = entry + 1; t <= exit; t++) if (!(prices[t] > prices[t - 1])) return false; return true;
        case 'only_down': for (let t = entry + 1; t <= exit; t++) if (!(prices[t] < prices[t - 1])) return false; return true;
        default: return null;
    }
}

/** Replays the window: every time a run of this contract just reached `min_run` ticks (tick i), settle it and count wins. */
export function replayOutcomes(key, flag, prices, min_run, decimals = 2) {
    let len = 0;
    let n = 0;
    let wins = 0;
    for (let i = 0; i < flag.length; i++) {
        len = flag[i] ? len + 1 : 0;
        if (len !== min_run) continue; // fires when the run FIRST reaches the level
        const won = settleAt(key, prices, i, decimals);
        if (won === null) continue;
        n += 1;
        if (won) wins += 1;
    }
    return { n, wins, hit: n ? round2((wins / n) * 100) : null };
}

/**
 * PAIR PATTERNS. Some digits favour two contracts at once: 0, 2, 4 are both EVEN and UNDER 5; 5, 7, 9 are both ODD and OVER 4.
 * When the last 2 (or 3) ticks all sit inside one of those sets, the sequence favours BOTH contracts and the AI buys both at once,
 * the way Only Ups / Only Downs are bought. Bias = that set's share of the runs of the two sets; the entry and exit ticks are replayed
 * exactly like single contracts, and the pair is judged on its NET result (win +0.95 per leg, loss -1 per leg).
 */
export const PAIR_PATTERNS = [
    { key: 'even_under5', label: 'Even + Under 5', types: ['DIGITEVEN', 'DIGITUNDER'], keys: ['even', 'under5'], digits: [0, 2, 4], versus: 'odd_over4' },
    { key: 'odd_over4', label: 'Odd + Over 4', types: ['DIGITODD', 'DIGITOVER'], keys: ['odd', 'over4'], digits: [5, 7, 9], versus: 'even_under5' },
    // The two mixed bases of the 3-contract basket: both legs win on the shared digits (6, 8 / 1, 3); the blind spot is the other base's set.
    { key: 'even_over4', label: 'Even + Over 4', types: ['DIGITEVEN', 'DIGITOVER'], keys: ['even', 'over4'], digits: [6, 8], versus: 'odd_under5' },
    { key: 'odd_under5', label: 'Odd + Under 5', types: ['DIGITODD', 'DIGITUNDER'], keys: ['odd', 'under5'], digits: [1, 3], versus: 'even_over4' },
    // CROSS pairs (a price move AND a digit): a tick is in favour when the price moved that way AND the last digit has that parity.
    { key: 'rise_odd', label: 'Rise + Odd', types: ['CALL', 'DIGITODD'], keys: ['rise', 'odd'], cross: true, trend: 'bullish', versus: 'fall_even' },
    { key: 'fall_even', label: 'Fall + Even', types: ['PUT', 'DIGITEVEN'], keys: ['fall', 'even'], cross: true, trend: 'bearish', versus: 'rise_odd' },
];
/** Which ticks favour a pair: its digit set (0,2,4 / 5,7,9), or for a cross pair a price move AND a digit parity on the same tick. */
export const pairFlag = (pp, prices, flags, decimals = 2) =>
    pp.cross ? prices.map((_, i) => flags[pp.keys[0]][i] && flags[pp.keys[1]][i]) : prices.map(price => pp.digits.includes(lastDigit(price, decimals)));
export const PAIR_LEVELS = [2, 3];
const PAIR_LEG_PROFIT = 0.95; // a winning leg pays about 0.95 of its stake, a losing leg loses 1

/** Replays a pair: every time a run of `min_run` ticks inside the digit set first completes, buy both legs, settle on the exit tick. */
export function replayPair(pair, flag, prices, min_run, decimals = 2) {
    let len = 0;
    let n = 0;
    let net = 0;
    for (let i = 0; i < flag.length; i++) {
        len = flag[i] ? len + 1 : 0;
        if (len !== min_run) continue;
        const results = pair.keys.map(k => settleAt(k, prices, i, decimals));
        if (results.some(r => r === null)) continue;
        const wins = results.filter(Boolean).length;
        net += wins * PAIR_LEG_PROFIT - (2 - wins);
        n += 1;
    }
    return { n, avg_net: n ? round2(net / n) : null };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// THE TWO-CONTRACT BASKET. A basket is EXACTLY TWO contracts bought together, the total stake split 50/50. There is no third contract.
//   Digit baskets (the combination is chosen by the RANKED digits, see preferredBase in digitFrequency.js), setups 1-4:
//     1 Even + Under 5    2 Odd + Over 4    3 Even + Over 4    4 Odd + Under 5
//   Directional baskets (candidates the AI weighs against the digit basket; at most ONE basket is ever bought), setups 5-6:
//     5 Only Ups + Only Downs (2 ticks each)    6 Rise + Fall (1 tick each)
// The setup number is fixed here and the AI checks it against its own table, so backend and AI can never disagree on what a signal buys.
// ---------------------------------------------------------------------------------------------------------------------------------
export const BASKET_BASE_KEYS = ['even_under5', 'odd_over4', 'even_over4', 'odd_under5']; // setups 1, 2, 3, 4
export const DIRECTIONAL_BASKETS = [
    { key: 'only_ups_downs', label: 'Only Ups + Only Downs', types: ['RUNHIGH', 'RUNLOW'], keys: ['only_up', 'only_down'], number: 5 },
    { key: 'rise_fall', label: 'Rise + Fall', types: ['CALL', 'PUT'], keys: ['rise', 'fall'], number: 6 },
];
export const BASKET_SHARES = [0.5, 0.5];
// Profit per unit staked on a winning leg. Digit and Rise/Fall legs pay about 0.95. Only Ups / Only Downs over 2 ticks win about a quarter of the
// time on a random walk, so at the same ~5% margin they pay about 0.95 / 0.25 - 1 = 2.8. It is an ESTIMATE (the real payout comes from Deriv's
// proposal): the backend only uses it to decide whether a candidate is worth the AI's proposal request, it never moves a stake.
export const ONLY_RUN_PROFIT = 2.8;
const LEG_PROFIT = { even: PAIR_LEG_PROFIT, odd: PAIR_LEG_PROFIT, over4: PAIR_LEG_PROFIT, under5: PAIR_LEG_PROFIT, rise: PAIR_LEG_PROFIT, fall: PAIR_LEG_PROFIT, only_up: ONLY_RUN_PROFIT, only_down: ONLY_RUN_PROFIT };

/** The basket for a key (a digit base or a directional basket): its two contracts (keys and types), their stake shares and the setup number. null = not a basket. */
export function basketFor(pair_key) {
    const digit_index = BASKET_BASE_KEYS.indexOf(pair_key);
    const pp = digit_index >= 0 ? PAIR_PATTERNS.find(x => x.key === pair_key) : null;
    const dir = DIRECTIONAL_BASKETS.find(d => d.key === pair_key);
    const def = pp ? { label: pp.label, types: pp.types, keys: pp.keys, number: digit_index + 1, kind: 'digit' } : dir ? { label: dir.label, types: dir.types, keys: dir.keys, number: dir.number, kind: 'directional' } : null;
    if (!def) return null;
    return { number: def.number, kind: def.kind, label: def.label, keys: def.keys, types: def.types, shares: BASKET_SHARES, profits: def.keys.map(k => LEG_PROFIT[k]) };
}

/**
 * Replays the digit basket the way the AI buys it: every time the pattern first reaches `min_run` ticks (tick i), buy the two contracts, settle each on
 * its own exit tick and add up the net result per 1.00 staked in total (50/50: a win pays share x profit, a loss costs the share). There is no
 * third contract and no chart direction any more. `flags` and `trendAt` are accepted only so older callers keep working; they are not used.
 */
export function replayBasket(pp, flag, prices, flags, min_run, decimals = 2, trendAt = null) {
    void flags;
    void trendAt;
    const basket = basketFor(pp.key);
    let len = 0;
    let n = 0;
    let net = 0;
    let sweeps = 0;
    for (let i = 0; i < flag.length; i++) {
        len = flag[i] ? len + 1 : 0;
        if (len !== min_run) continue;
        const results = basket.keys.map(k => settleAt(k, prices, i, decimals));
        if (results.some(r => r === null)) continue;
        net += results.reduce((sum, won, j) => sum + basket.shares[j] * (won ? basket.profits[j] : -1), 0);
        if (!results.some(Boolean)) sweeps += 1;
        n += 1;
    }
    return { n, avg_net: n ? Math.round((net / n) * 1000) / 1000 : null, sweeps };
}

/**
 * @param {number[]} prices oldest first
 * @param {number} decimals the symbol's price precision (for last digits)
 * @param {number} [total_ticks] how many ticks this symbol has ever shown (so a run's id keeps counting as the window slides)
 */
/**
 * THE DIRECTION OF THE BASKET'S THIRD CONTRACT. Judged only from live data: the confirmed 1-tick trend (swings over the last 60 ticks) and the
 * last FIVE NON-FLAT price movements (flat ticks are ignored). Nothing is invented: with no direction there is no third contract and no basket.
 *   strong bullish  : trend bullish AND the last 3 non-flat moves all UP AND at least 4 of the last 5 UP      -> Only Ups   (momentum)
 *   strong bearish  : the mirror image                                                                       -> Only Downs (momentum)
 *   moderate bullish: trend bullish AND at least 3 of the last 5 UP AND not strong AND the last 2 moves are not both DOWN -> Rise (drift)
 *   moderate bearish: the mirror image                                                                       -> Fall (drift)
 *   none            : no confirmed trend, a trend that conflicts with the moves, or fewer than 5 non-flat moves. NOT Rise, NOT bullish, NOT the last tick.
 * Strong wins over moderate. A bullish reading can never pick a bearish contract and the other way round (one trend decides the side).
 */
export const DIRECTION_MOVES = 5;
export function classifyDirection(trend, prices) {
    const moves = [];
    for (let i = prices.length - 1; i > 0 && moves.length < DIRECTION_MOVES; i--) {
        if (prices[i] > prices[i - 1]) moves.push('up');
        else if (prices[i] < prices[i - 1]) moves.push('down');
    }
    moves.reverse(); // oldest -> newest
    const ups = moves.filter(m => m === 'up').length;
    const downs = moves.filter(m => m === 'down').length;
    const none = reason => ({ klass: 'none', direction: null, momentum: false, trend, moves, ups, downs, reason });
    if (moves.length < DIRECTION_MOVES) return none(`insufficient movement data (${moves.length} of ${DIRECTION_MOVES} non-flat moves)`);
    if (trend !== 'bullish' && trend !== 'bearish') return none('no confirmed trend');
    const want = trend === 'bullish' ? 'up' : 'down';
    const against = trend === 'bullish' ? 'down' : 'up';
    const agree = trend === 'bullish' ? ups : downs;
    const strong = moves.slice(-3).every(m => m === want) && agree >= 4;
    if (strong) return { klass: `strong_${trend}`, direction: trend, momentum: true, trend, moves, ups, downs, reason: `strong ${trend} momentum: last 3 moves ${want}, ${agree} of 5 ${want}` };
    const moderate = agree >= 3 && !moves.slice(-2).every(m => m === against);
    if (moderate) return { klass: `moderate_${trend}`, direction: trend, momentum: false, trend, moves, ups, downs, reason: `moderate ${trend} trend: ${agree} of 5 moves ${want}` };
    return none(`the ${trend} trend conflicts with the recent moves (${agree} of 5 ${want}, last moves ${moves.slice(-2).join('/')})`);
}

/** How many of the last entries of a boolean array are true in a row. */
const trailingRun = arr => {
    let k = 0;
    for (let i = arr.length - 1; i >= 0 && arr[i]; i--) k++;
    return k;
};

export function computeRunBias(prices, decimals = 2, total_ticks = prices.length, pip_source = 'deriv') {
    const tail = prices.slice(-RUN_WINDOW);
    const n = tail.length;
    if (n < MIN_RUN_SAMPLE) return { n, min_run: MIN_RUN, rows: [], pairs: [] };
    // ONE authoritative precision: the pip size Deriv reports for this market (the market feed passes it, with where it came from). The decimals the
    // prices print are only a cross-check (checkPrecision). When they disagree, or the pip size is unknown / unconfirmed, digit-based entries are blocked.
    const precision = checkPrecision(tail, decimals, pip_source);
    const reported_dp = decimals;
    decimals = precision.decimals ?? 2; // only used to lay the flags out; with precision.ok === false no digit signal is sent
    const flags = favourFlags(tail, decimals);
    const first_tick_of_window = total_ticks - n; // index (since the symbol started ticking) of tail[0]
    const rows = RUN_CONTRACTS.map(c => {
        const mine = runStats(flags[c.key], MIN_RUN);
        const levels = LEVELS[c.key].map(min_run => {
            const m = runStats(flags[c.key], min_run);
            const t = runStats(flags[c.pair], min_run);
            const both = m.ticks_in_runs + t.ticks_in_runs;
            const out = replayOutcomes(c.key, flags[c.key], tail, min_run, decimals);
            return {
                min_run,
                runs: m.runs,
                ticks_in_runs: m.ticks_in_runs,
                bias: both ? round2((m.ticks_in_runs / both) * 100) : 50,
                outcomes: out.n, // how many times this pattern was replayed (entry tick, exit tick, win or lose)
                wins: out.wins,
                hit: out.hit, // % of those replays that won (null = none yet)
            };
        });
        return {
            key: c.key,
            contract_type: c.contract_type,
            label: c.label,
            runs: levels[0].runs,
            ticks_in_runs: levels[0].ticks_in_runs,
            longest: mine.longest,
            current: mine.current,
            bias: levels[0].bias, // the bias on the shortest level this contract is analysed on
            levels,
            run_start: mine.current ? first_tick_of_window + mine.current_start : null,
            // the last ticks of the run as they print (digit contracts: the last digits; others: the prices), for the trade log
            pattern: mine.current ? tail.slice(-Math.min(mine.current, 3)).map(pr => (['even', 'odd', 'over4', 'under5'].includes(c.key) ? String(lastDigit(pr, decimals)) : Number(pr).toFixed(decimals))) : [],
        };
    });
    // Pair patterns: runs of ticks whose digit sits in the shared set (0,2,4 or 5,7,9)
    const pair_flags = Object.fromEntries(PAIR_PATTERNS.map(pp => [pp.key, pairFlag(pp, tail, flags, decimals)]));
    const pairs = PAIR_PATTERNS.map(pp => {
        const mine = runStats(pair_flags[pp.key], MIN_RUN);
        const levels = PAIR_LEVELS.map(min_run => {
            const m = runStats(pair_flags[pp.key], min_run);
            const t = runStats(pair_flags[pp.versus], min_run);
            const both = m.ticks_in_runs + t.ticks_in_runs;
            const rp = replayPair(pp, pair_flags[pp.key], tail, min_run, decimals);
            const level = { min_run, runs: m.runs, ticks_in_runs: m.ticks_in_runs, bias: both ? round2((m.ticks_in_runs / both) * 100) : 50, outcomes: rp.n, avg_net: rp.avg_net };
            // the basket bases are also replayed as the two-contract basket (what the AI buys)
            if (BASKET_BASE_KEYS.includes(pp.key)) {
                const rb = replayBasket(pp, pair_flags[pp.key], tail, flags, min_run, decimals);
                level.basket = { outcomes: rb.n, avg_net: rb.avg_net, sweeps: rb.sweeps };
            }
            return level;
        });
        return {
            key: pp.key,
            label: pp.label,
            types: pp.types,
            runs: levels[0].runs,
            ticks_in_runs: levels[0].ticks_in_runs,
            longest: mine.longest,
            current: mine.current,
            bias: levels[0].bias,
            levels,
            run_start: mine.current ? first_tick_of_window + mine.current_start : null,
            pattern: mine.current ? tail.slice(-Math.min(mine.current, 3)).map(price => String(lastDigit(price, decimals))) : [],
        };
    });
    // Digit frequency of the same window: 1st / 2nd / 3rd most and the least frequent digit, and what they say about Even / Odd / Over 4 / Under 5.
    // Not computed at all when the precision is unknown or inconsistent: no digit is read from a guess.
    const digits = precision.ok ? digitFrequency(tail.map(price => lastDigit(price, decimals))) : null;
    const trend = detectTrend(tail.slice(-TREND_WINDOW));
    const direction_info = classifyDirection(trend, tail);
    // Measured market conditions for the directional baskets, from the same window: how often the price moved up / down on one tick (Rise / Fall) and
    // on two ticks in a row (Only Ups / Only Downs). A flat tick is neither. These are the probabilities the AI weighs against the REAL proposal payouts.
    let up1 = 0;
    let down1 = 0;
    let up2 = 0;
    let down2 = 0;
    for (let i = 1; i < n; i++) {
        const move = tail[i] - tail[i - 1];
        if (move > 0) up1 += 1;
        else if (move < 0) down1 += 1;
        if (i + 1 < n) {
            const next = tail[i + 1] - tail[i];
            if (move > 0 && next > 0) up2 += 1;
            else if (move < 0 && next < 0) down2 += 1;
        }
    }
    const w1 = n - 1;
    const w2 = n - 2;
    const r4 = v => Math.round(v * 10000) / 10000;
    const directional = { windows1: w1, windows2: w2, rise: r4(up1 / w1), fall: r4(down1 / w1), only_up: r4(up2 / w2), only_down: r4(down2 / w2) };
    return { n, min_run: MIN_RUN, decimals, reported_decimals: reported_dp, precision, tick_index: first_tick_of_window + n - 1, trend, direction_info, direction: direction_info.direction, rise_run: trailingRun(flags.rise), fall_run: trailingRun(flags.fall), digits, directional, rows, pairs };
}

/**
 * What a two-contract basket pays, per 1.00 of TOTAL stake split 50/50, given how often each outcome was MEASURED on this market:
 * `p_first` / `p_second` = only that leg wins, `p_both` = both win, the rest = both lose. `profits` = profit per unit staked on a winning leg.
 * Used by the backend with ESTIMATED profits to decide which candidates are worth a proposal request; the AI recomputes it with the REAL proposal payouts.
 */
export function basketExpectedValue(stats, profits, shares = BASKET_SHARES) {
    const [s1, s2] = shares;
    const [g1, g2] = profits;
    const p_none = Math.max(0, 1 - stats.p_first - stats.p_second - stats.p_both);
    return stats.p_both * (s1 * g1 + s2 * g2) + stats.p_first * (s1 * g1 - s2) + stats.p_second * (s2 * g2 - s1) - p_none;
}

/** How often each outcome of a DIGIT basket happened in this market's digit window (counts of the last digits). */
export function digitBasketStats(digits, pp) {
    const n = digits.n;
    const share = list => list.reduce((sum, d) => sum + digits.counts[d], 0) / n;
    const contract = k => share(DIGIT_CONTRACTS_DIGITS[k]);
    const p_both = share(pp.digits);
    const r4 = v => Math.round(v * 10000) / 10000;
    return { sample: n, p_first: r4(contract(pp.keys[0]) - p_both), p_second: r4(contract(pp.keys[1]) - p_both), p_both: r4(p_both), kind: 'digit' };
}
const DIGIT_CONTRACTS_DIGITS = { even: [0, 2, 4, 6, 8], odd: [1, 3, 5, 7, 9], over4: [5, 6, 7, 8, 9], under5: [0, 1, 2, 3, 4] };

/** How often each outcome of a DIRECTIONAL basket happened in this market's price window (Only Ups / Only Downs on 2 ticks, Rise / Fall on 1). The two legs cannot both win. */
export function directionalBasketStats(directional, key) {
    const only = key === 'only_ups_downs';
    return { sample: only ? directional.windows2 : directional.windows1, p_first: only ? directional.only_up : directional.rise, p_second: only ? directional.only_down : directional.fall, p_both: 0, kind: 'directional' };
}

/**
 * The record that explains one basket signal end to end (the AI tab logs it when it buys or rejects). Everything is read from the same scan.
 * Note the two statistics that are NOT the same sample: the digit frequency and the run bias use the last 300 ticks of this market; the two-tick
 * pattern table (pairScan.js) uses the market feed's 500-tick buffer (498 three-price windows) and overlaps it. They are shown side by side, never combined.
 * The basket has exactly two contracts, so `third` and `regime` are always null (kept so older readers of the record keep working).
 */
export function buildAudit(scan, symbol, o) {
    const d = scan.digits;
    const keys = ['even', 'odd', 'over4', 'under5'];
    const setup_info = o.setup ? basketFor(o.pp.key) : null;
    return {
        ts: Date.now(),
        symbol,
        sample_size: d ? d.n : 0,
        counts: d ? d.counts : [],
        shares: d ? d.pct : [],
        ranked: d ? d.ranked : [],
        key_digits: d ? d.key_digits : [],
        support: d ? Object.fromEntries(keys.map(k => [k, d.contracts[k].support])) : {},
        favoured: d ? keys.filter(k => d.contracts[k].favoured) : [],
        strength: d ? Object.fromEntries(keys.map(k => [k, d.contracts[k].strength])) : {},
        run_current: Object.fromEntries(scan.rows.map(r => [r.key, r.current])),
        run_bias: Object.fromEntries(scan.rows.map(r => [r.key, r.levels[0] ? r.levels[0].bias : null])),
        run_bias_sample: scan.n,
        two_tick: 'see the two-tick table (pairScan.js): 500-tick buffer, 498 windows; a different sample from the 300-tick window above',
        trigger: o.trigger,
        path: o.path,
        base: o.pp.key,
        base_reason: o.base_reason,
        trend: scan.trend,
        last5_moves: o.info ? o.info.moves : [],
        direction_class: 'n/a (two-contract basket, no direction needed)',
        direction_reason: o.base_reason,
        third: null,
        regime: null,
        setup: o.setup ?? null,
        shares_stake: setup_info ? setup_info.shares : null,
    };
}

/**
 * Signals for the AI. One signal per contract per level whose run is on right now:
 *   entry = the run has reached that level (and is not stale) AND the bias on that level is at least 55%.
 * The run id is per run AND per level, so a run can fire at 2 ticks and again at 3 without ever firing the same level twice.
 */
export function computeRunSignals(scan, symbol) {
    if (!scan || !scan.rows.length) return [];
    const info = scan.direction_info ?? classifyDirection(scan.trend, []); // reported in the audit only: the basket has no third contract to point
    const entries = [];
    const extras = [];
    const singles = []; // digit-contract triggers (2 ticks in a row) that can start a basket on their own
    // DIGIT PRECISION: with the market's precision unknown or inconsistent (see checkPrecision) no digit-based signal is sent at all.
    const digit_blocked = scan.precision?.ok === false;
    const DIGIT_ROW_KEYS = ['even', 'odd', 'over4', 'under5'];
    // The digit basket the RANKED digits select (1st, 2nd, 3rd most frequent, in order): the only digit basket the AI may buy on this market right now.
    const rbase = digit_blocked ? null : preferredBase(scan.digits);
    for (const row of scan.rows) {
        if (digit_blocked && DIGIT_ROW_KEYS.includes(row.key)) continue;
        const def = RUN_CONTRACTS.find(c => c.key === row.key);
        // Confluence: EVERY analysed run length of this contract (2 AND 3 ticks for Even/Odd and Over 4/Under 5) favours it at once.
        const confluence = row.levels.every(l => l.bias >= 50 + MIN_ENTRY_BIAS_EDGE);
        // Even / Odd / Over 4 / Under 5 are judged by the FAST rule: 2 consecutive ticks + the digit frequency (2 of the 4 key digits are enough).
        const dc = scan.digits?.contracts?.[row.key];
        const fast = DIGIT_GATE_ON && Boolean(dc);
        for (const level of row.levels) {
            if (!fast && level.bias <= 50) continue;
            const confidence = Math.round(clamp((level.bias - 50) * 2, 0, 100));
            const fresh = row.current >= level.min_run && row.current <= level.min_run + FRESH_SLACK;
            // Rise / Only Ups need a confirmed higher-high trend, Fall / Only Downs a lower-low trend on the 1-tick chart (checked here, so
            // the AI can buy the very next tick without asking for the chart).
            const need = TREND_NEEDED[row.key];
            const trend_ok = !need || scan.trend === need;
            // After the entry and exit ticks are replayed on this market, a contract that has been LOSING after this pattern is not bought
            // (needs enough replays to mean something; a contract bought as a pair is not judged alone).
            const replayed = level.outcomes >= MIN_OUTCOME_SAMPLE && level.hit !== null;
            const hit_ok = !replayed || !NEEDS_BREAK_EVEN.has(row.key) || level.hit >= BREAK_EVEN_PCT;
            // FAST rule: the run is on at 2 ticks AND the digit frequency favours the contract (2 of the 4 key digits: 1st, 2nd, 3rd most and the
            // least frequent). No wait for the 3-tick level, the run bias or the replayed hit rate: those slowed the AI down. The 3-tick level is
            // still reported, but only the 2-tick level fires, so one run is never bought twice.
            const entry = fast ? fresh && dc.favoured && level.min_run === MIN_RUN : fresh && trend_ok && hit_ok && level.bias >= 50 + MIN_ENTRY_BIAS_EDGE;
            const signal = {
                family: 'run_bias',
                strategy: 'run_bias',
                contract_type: row.contract_type,
                duration_ticks: def.duration,
                prediction: row.contract_type === 'DIGITOVER' ? 4 : row.contract_type === 'DIGITUNDER' ? 5 : undefined,
                trend: need ? scan.trend : undefined,
                label: row.label,
                // a signal the digit frequency backs is ranked by whichever is stronger: the run bias or the digit frequency strength
                confidence: dc?.favoured ? Math.max(confidence, dc.strength) : confidence,
                digit_freq: dc ? { favoured: dc.favoured, strength: dc.strength, support: dc.support, share: dc.share, key_digits: scan.digits.key_digits } : undefined,
                entry,
                confluence,
                run_id: entry ? `${row.run_start}:${level.min_run}` : undefined,
                run: { current: row.current, runs: level.runs, ticks_in_runs: level.ticks_in_runs, longest: row.longest, bias: level.bias, min_run: level.min_run, outcomes: level.outcomes, wins: level.wins, hit: level.hit, pattern: row.pattern },
                basis: `Run bias: ${row.label} had ${level.runs} runs of ${level.min_run}+ ticks on ${symbol} over the last ${scan.n} ticks (bias ${level.bias}%, run now ${row.current}). Replayed entry and exit ticks after the same pattern: ${level.wins}/${level.outcomes} won${level.hit === null ? '' : ` (${level.hit}%)`}.${dc ? ` Digit frequency: ${dc.support}/4 key digits (${scan.digits.key_digits.join(',')}) support it, ${dc.share}% of ticks ended on its digits${dc.favoured ? `, strength ${dc.strength}%` : ', not in its favour'}.` : ''}`,
            };
            (entry ? entries : extras).push(signal);
            // A basket trigger: 2 ticks in a row in favour of this digit contract. Which basket it opens is decided by the ranked digits (rbase), not by
            // this contract's own support score, so the contract does not have to be 'favoured' by itself.
            if (fast && fresh && level.min_run === MIN_RUN) singles.push({ row, level, dc, signal });
        }
    }
    // Pair signals: the sequence favours two contracts at once, so both are bought together.
    for (const row of scan.pairs ?? []) {
        if (digit_blocked) break; // every pair pattern has a digit leg
        const pp = PAIR_PATTERNS.find(x => x.key === row.key);
        const confluence = row.levels.every(l => l.bias >= 50 + MIN_ENTRY_BIAS_EDGE);
        // A pair with a digit leg (Even / Odd / Over 4 / Under 5) is judged by the FAST rule: 2 consecutive ticks + the digit frequency favours every digit leg.
        const leg_freq = pp.keys.map(k => scan.digits?.contracts?.[k]).filter(Boolean);
        const fast = DIGIT_GATE_ON && leg_freq.length > 0;
        for (const level of row.levels) {
            if (!fast && level.bias <= 50) continue;
            const fresh = row.current >= level.min_run && row.current <= level.min_run + FRESH_SLACK;
            const replayed = level.outcomes >= MIN_OUTCOME_SAMPLE && level.avg_net !== null;
            const net_ok = !replayed || level.avg_net >= 0; // the pair must have at least broken even after this pattern
            const trend_ok = !pp.trend || scan.trend === pp.trend; // Rise + Odd needs higher highs, Fall + Even lower lows on the 1-tick chart
            // Every digit leg of the pair needs the digit frequency in its favour. Rise + Odd / Fall + Even also keep their 1-tick trend.
            const freq_ok = !fast || leg_freq.every(c => c.favoured);
            const entry = fast ? fresh && trend_ok && freq_ok && level.min_run === MIN_RUN : fresh && net_ok && trend_ok && level.bias >= 50 + MIN_ENTRY_BIAS_EDGE;
            // BASKET ENTRY (two contracts): the full-pair entry above AND this base is the one the RANKED digits select. There is no third contract, so no
            // chart direction is needed. With the digit frequency off (testing), the replayed basket must also not be losing.
            let basket = null;
            if (BASKET_BASE_KEYS.includes(pp.key)) {
                const setup = basketFor(pp.key);
                const rb = level.basket ?? { outcomes: 0, avg_net: null };
                const basket_replayed = rb.outcomes >= MIN_OUTCOME_SAMPLE && rb.avg_net !== null;
                const basket_net_ok = !basket_replayed || rb.avg_net >= 0;
                const on_ranked_base = Boolean(rbase && rbase.key === pp.key);
                basket = { setup: setup.number, ranked_base: rbase ? rbase.key : null, on_ranked_base, outcomes: rb.outcomes, avg_net: rb.avg_net, entry: Boolean(entry && on_ranked_base && (fast || basket_net_ok)) };
            }
            (entry ? entries : extras).push({
                family: 'run_bias',
                strategy: 'run_bias',
                contract_type: pp.types[0], // the first leg; pair_types lists both
                pair_types: pp.types,
                pair_key: pp.key,
                basket_entry: basket ? basket.entry : undefined, // true = the AI may buy the two-contract basket on this signal
                basket_setup: basket ? basket.setup : undefined, // 1-4: which digit basket this signal is (the AI cross-checks it)
                basket: basket ?? undefined,
                basket_stats: basket && basket.entry && scan.digits ? digitBasketStats(scan.digits, pp) : undefined, // measured outcome frequencies the AI weighs against the real payouts
                trend: scan.trend, // the 1-tick chart trend (bullish / bearish / none)
                audit: entry && basket && basket.entry ? buildAudit(scan, symbol, { path: 'pair', trigger: pp.types[0], pp, info, setup: basket.setup, base_reason: rbase ? rbase.reason : 'pair' }) : undefined,
                duration_ticks: 1,
                prediction: pp.types[0] === 'DIGITOVER' ? 4 : undefined,
                label: pp.label,
                confidence: (() => {
                    const base = Math.round(clamp((level.bias - 50) * 2, 0, 100));
                    return leg_freq.length && freq_ok ? Math.max(base, Math.min(...leg_freq.map(c => c.strength))) : base;
                })(), // ranked by the weaker digit leg's strength, never below the run bias
                digit_freq: leg_freq.length ? { favoured: leg_freq.every(c => c.favoured), strength: Math.min(...leg_freq.map(c => c.strength)), legs: pp.keys.filter(k => scan.digits?.contracts?.[k]), key_digits: scan.digits.key_digits } : undefined,
                entry,
                confluence,
                run_id: entry ? `${row.run_start}:${level.min_run}:pair` : undefined,
                run: { current: row.current, runs: level.runs, ticks_in_runs: level.ticks_in_runs, longest: row.longest, bias: level.bias, min_run: level.min_run, outcomes: level.outcomes, avg_net: level.avg_net, pattern: row.pattern },
                basis: `Pair: the last ${pp.cross ? 'ticks' : 'digits'} favour ${pp.label} at once (${pp.cross ? 'price move and digit together' : pp.digits.join(', ')}) on ${symbol}: bias ${level.bias}%, run now ${row.current}, replayed net ${level.avg_net ?? 'n/a'} per pair over ${level.outcomes} entries.`,
            });
        }
    }
    // DIGIT BASKET FROM A TRIGGER: 2 ticks in a row in favour of EITHER contract of the base the ranked digits select is enough. The basket is exactly
    // those two contracts (the base), bought together; the legs do not have to agree with each other. Skipped when the full-pair path already has this
    // market's basket on, and one per market per look. Which base: preferredBase (the 1st, 2nd and 3rd most frequent digits, in order).
    if (SINGLE_BASKET_ON && singles.length && rbase && !entries.some(e => e.pair_key && e.basket_entry === true)) {
        const pp = PAIR_PATTERNS.find(x => x.key === rbase.key);
        const setup = basketFor(pp.key);
        const trigger = singles.filter(t => pp.keys.includes(t.row.key)).sort((a, b) => b.row.run_start - a.row.run_start)[0]; // the most recent run
        if (trigger) {
            const { row, level, dc, signal } = trigger;
            entries.push({
                family: 'run_bias',
                strategy: 'run_bias',
                contract_type: pp.types[0],
                pair_types: pp.types,
                pair_key: pp.key,
                single_basket: true, // started by 2 ticks in favour of ONE leg, below, not by a full digit pair
                trigger_contract: row.contract_type,
                basket_entry: true,
                basket_setup: setup.number,
                basket: { setup: setup.number, ranked_base: rbase.key, on_ranked_base: true, outcomes: 0, avg_net: null, entry: true },
                basket_stats: digitBasketStats(scan.digits, pp),
                trend: scan.trend,
                duration_ticks: 1,
                prediction: pp.types[0] === 'DIGITOVER' ? 4 : undefined,
                label: pp.label,
                // 20 per leading digit that belongs to the base (1 -> 20, 2 -> 40, 3 -> 60), never below the trigger contract's own signal
                confidence: Math.max(signal.confidence, 20 * rbase.digits.length),
                digit_freq: { favoured: dc.favoured, strength: dc.strength, legs: pp.keys, key_digits: scan.digits.key_digits },
                entry: true,
                confluence: signal.confluence,
                run_id: `${row.run_start}:${level.min_run}:single`,
                run: signal.run,
                audit: buildAudit(scan, symbol, { path: 'single', trigger: row.contract_type, pp, info, setup: setup.number, base_reason: rbase.reason }),
                basis: `Digit basket: ${row.label} has 2 ticks in a row on ${symbol}; the ranked digits (${rbase.leading.join(', ')}) select ${pp.label}, so the AI weighs exactly those two contracts (${rbase.reason}).`,
            });
        }
    }
    // DIRECTIONAL BASKET CANDIDATES: Only Ups + Only Downs and Rise + Fall. They are sent only as CANDIDATES, with this market's measured outcome
    // frequencies; the AI prices both legs (real proposals), weighs each candidate against the digit basket and buys at most ONE basket, or waits.
    // Nothing is forced: the backend only drops a candidate whose expected result, even at the estimated payouts, is clearly negative on this market.
    if (DIRECTIONAL_BASKETS_ON && scan.directional && scan.directional.windows2 >= MIN_RUN_SAMPLE - 2) {
        for (const dir of DIRECTIONAL_BASKETS) {
            const setup = basketFor(dir.key);
            const stats = directionalBasketStats(scan.directional, dir.key);
            const nominal_ev = basketExpectedValue(stats, setup.profits);
            if (nominal_ev < DIRECTIONAL_PREFILTER_EV) continue;
            entries.push({
                family: 'run_bias',
                strategy: 'basket',
                contract_type: dir.types[0],
                pair_types: dir.types,
                pair_key: dir.key,
                basket_kind: 'directional',
                // A CANDIDATE, not an entry: `entry` stays false so no other mode (pairs only, single contracts) can ever buy it. Only the AI's basket
                // mode reads `basket_candidate`, prices both legs and decides whether this is the ONE basket to buy.
                basket_candidate: true,
                basket_entry: true,
                basket_setup: setup.number,
                basket: { setup: setup.number, entry: false, nominal_ev: Math.round(nominal_ev * 1000) / 1000 },
                basket_stats: stats,
                trend: scan.trend,
                duration_ticks: dir.key === 'only_ups_downs' ? 2 : 1,
                label: dir.label,
                // 20 = acceptable at the estimated payouts, +2 for every 1% of expected gain per unit staked, never more than 100
                confidence: Math.round(clamp(20 + nominal_ev * 200, 20, 100)),
                entry: false,
                confluence: false,
                run_id: `dir:${dir.key}:${scan.tick_index}`, // one look per tick, so the same tick is never priced twice
                run: { current: 0, runs: 0, ticks_in_runs: 0, longest: 0, bias: 50, min_run: dir.key === 'only_ups_downs' ? 2 : 1, pattern: [] },
                audit: buildAudit(scan, symbol, { path: 'directional', trigger: dir.label, pp: { key: dir.key }, info, setup: setup.number, base_reason: `measured over ${stats.sample} windows: ${dir.keys[0]} ${Math.round(stats.p_first * 1000) / 10}%, ${dir.keys[1]} ${Math.round(stats.p_second * 1000) / 10}%, neither ${Math.round((1 - stats.p_first - stats.p_second) * 1000) / 10}% (estimated expected result ${Math.round(nominal_ev * 1000) / 10}% of the stake)` }),
                basis: `Directional basket candidate on ${symbol}: ${dir.label}. The two legs cannot both win; the AI decides with the real proposal prices.`,
            });
        }
    }
    entries.sort((a, b) => b.confidence - a.confidence);
    extras.sort((a, b) => b.confidence - a.confidence);
    return [...entries, ...extras.slice(0, MAX_EXTRA_SIGNALS)];
}
