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
import { digitFrequency, preferredBase, rankedCombination, DIGIT_GATE_ON } from './digitFrequency.js';

export const MIN_RUN = 2; // the shortest run any contract is analysed on
export const RUN_WINDOW = 300; // ticks the bias is measured on (the freshest, so it follows the market)
export const MIN_RUN_SAMPLE = 60; // ticks needed before anything is reported
export const MIN_ENTRY_BIAS_EDGE = 5; // bias must be at least 55 for an entry signal
export const SINGLE_BASKET_ON = (process.env.SINGLE_BASKET ?? 'on') !== 'off'; // ONE confirmed digit contract is enough to buy the basket it belongs to
export const MOMENTUM_TICKS = 3; // the last 3 ticks all moved the trend's way = momentum (Only Ups / Only Downs); otherwise drift (Rise / Fall)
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
// THE 3-CONTRACT BASKET, judged as the basket the AI really buys. One digit-pair pattern + a third contract chosen by the chart:
//   direction = the 1-tick chart trend (bullish / bearish; 'none' = no basket)
//   momentum  = the last MOMENTUM_TICKS ticks all moved that way  -> Only Ups / Only Downs (2 ticks), stakes 40/40/20
//   otherwise = drift                                             -> Rise / Fall (1 tick),            stakes 35/35/30
// The setup number (1-16) is fixed here and the AI checks it against its own table, so backend and AI can never disagree on what a signal buys.
// ---------------------------------------------------------------------------------------------------------------------------------
export const BASKET_BASE_KEYS = ['even_under5', 'odd_over4', 'even_over4', 'odd_under5']; // setups 1-4, 5-8, 9-12, 13-16
export const BASKET_MOMENTUM_SHARES = [0.4, 0.4, 0.2];
export const BASKET_DRIFT_SHARES = [0.35, 0.35, 0.3];
// Profit per unit staked on a winning leg. Digit and Rise/Fall legs pay about 0.95. Only Ups / Only Downs over 2 ticks win about a quarter of the
// time on a random walk, so at the same ~5% margin they pay about 0.95 / 0.25 - 1 = 2.8. It is an ESTIMATE (the real payout comes from Deriv's
// proposal): it only decides whether the replayed basket was above or below break-even, it never moves a stake.
export const ONLY_RUN_PROFIT = 2.8;
const LEG_PROFIT = { even: PAIR_LEG_PROFIT, odd: PAIR_LEG_PROFIT, over4: PAIR_LEG_PROFIT, under5: PAIR_LEG_PROFIT, rise: PAIR_LEG_PROFIT, fall: PAIR_LEG_PROFIT, only_up: ONLY_RUN_PROFIT, only_down: ONLY_RUN_PROFIT };
const THIRD = {
    momentum: { bullish: { key: 'only_up', type: 'RUNHIGH', label: 'Only Ups' }, bearish: { key: 'only_down', type: 'RUNLOW', label: 'Only Downs' } },
    drift: { bullish: { key: 'rise', type: 'CALL', label: 'Rise' }, bearish: { key: 'fall', type: 'PUT', label: 'Fall' } },
};

/** The basket for a base + chart direction + regime: its three contracts (keys and types), their stake shares and the setup number. null = no basket. */
export function basketFor(pair_key, direction, momentum) {
    const index = BASKET_BASE_KEYS.indexOf(pair_key);
    if (index < 0 || (direction !== 'bullish' && direction !== 'bearish')) return null;
    const pp = PAIR_PATTERNS.find(x => x.key === pair_key);
    const regime = momentum ? 'momentum' : 'drift';
    const third = THIRD[regime][direction];
    const shares = momentum ? BASKET_MOMENTUM_SHARES : BASKET_DRIFT_SHARES;
    const keys = [...pp.keys, third.key];
    return {
        number: index * 4 + 1 + (momentum ? 0 : 2) + (direction === 'bullish' ? 0 : 1),
        direction,
        regime,
        keys,
        types: [...pp.types, third.type],
        third,
        shares,
        profits: keys.map(k => LEG_PROFIT[k]),
    };
}

/** How many ticks in a row, ending at each tick, are true: out[i] is the run that ends at tick i. */
const runEndingAt = flag => {
    const out = new Array(flag.length).fill(0);
    for (let i = 0; i < flag.length; i++) out[i] = flag[i] ? (i ? out[i - 1] : 0) + 1 : 0;
    return out;
};

/**
 * Replays the basket the way the AI buys it: every time the pair pattern first reaches `min_run` ticks (tick i), look at what the chart said AT THAT
 * TICK (trend from the prices up to i only, momentum from the rise / fall run ending at i), build that tick's basket, settle all three contracts on
 * their own exit ticks and add up the net result per 1.00 staked in total (stakes split by the basket's shares: a win pays share x profit, a loss
 * costs the share). Ticks with no chart direction are skipped, the AI does not trade them either. `trendAt(i)` can be replaced (tests).
 */
export function replayBasket(pp, flag, prices, flags, min_run, decimals = 2, trendAt = null) {
    const trend_of = trendAt ?? (i => detectTrend(prices.slice(Math.max(0, i + 1 - TREND_WINDOW), i + 1)));
    const rises = runEndingAt(flags.rise);
    const falls = runEndingAt(flags.fall);
    let len = 0;
    let n = 0;
    let net = 0;
    let sweeps = 0;
    for (let i = 0; i < flag.length; i++) {
        len = flag[i] ? len + 1 : 0;
        if (len !== min_run) continue;
        const direction = trend_of(i);
        if (direction !== 'bullish' && direction !== 'bearish') continue;
        const momentum = (direction === 'bullish' ? rises[i] : falls[i]) >= MOMENTUM_TICKS;
        const basket = basketFor(pp.key, direction, momentum);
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

export function computeRunBias(prices, decimals = 2, total_ticks = prices.length, precision = null) {
    const tail = prices.slice(-RUN_WINDOW);
    const n = tail.length;
    if (n < MIN_RUN_SAMPLE) return { n, min_run: MIN_RUN, rows: [], pairs: [] };
    // PRECISION. With a precision record (the live feed: marketFeed.getPrecision) the digits use THAT one authoritative precision and nothing else; if
    // the record says it is not ok (unverified or inconsistent) the digit signals are blocked below. Without a record (direct calls, tests) the old rule
    // is kept: the number of decimals the prices themselves print (see inferDecimals).
    const seen_dp = inferDecimals(tail);
    const reported_dp = decimals;
    decimals = precision && Number.isInteger(precision.dp) ? precision.dp : seen_dp > 0 && seen_dp <= 8 ? seen_dp : Number.isInteger(decimals) ? decimals : 2;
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
            // the basket bases are also replayed as the 3-contract basket (what the AI buys), not only as the two digit legs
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
    const digits = digitFrequency(tail.map(price => lastDigit(price, decimals)));
    const trend = detectTrend(tail.slice(-TREND_WINDOW));
    const direction_info = classifyDirection(trend, tail);
    return { n, min_run: MIN_RUN, decimals, reported_decimals: reported_dp, precision: precision ?? undefined, model: marketModel(tail), trend, direction_info, direction: direction_info.direction, rise_run: trailingRun(flags.rise), fall_run: trailingRun(flags.fall), digits, rows, pairs };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// TWO-CONTRACT BASKETS. A basket is EXACTLY TWO contracts, bought together on one market, equal stakes. Three kinds are considered, never mixed:
//   digit      Even + Under 5 / Odd + Over 4 / Even + Over 4 / Odd + Under 5, chosen by the RANKED digits (rankedCombination)
//   only       Only Ups + Only Downs   (2 ticks: one of them pays when the next two ticks move the same way, both lose otherwise)
//   rise_fall  Rise + Fall             (1 tick: one of them pays unless the price is flat, and both stakes are paid for)
// The backend only says which baskets are LIVE (a fresh 2-tick run on one of their contracts) and describes the market (`basket_model`: the digit
// shares, the 2-tick and 1-tick direction odds of the last 300 ticks). It never claims a basket is profitable: the AI prices both legs with Deriv's
// real proposals and scores each live basket from the actual payouts (autoPilotEngine: evaluateBasket / chooseBasket), then buys ONE or waits.
// ---------------------------------------------------------------------------------------------------------------------------------
export const BASKET_STAKE_SHARES = [0.5, 0.5];
export const MIN_BASKET_SAMPLE = 100; // ticks needed before a basket is considered (the odds below are measured on them)
export const DIRECTIONAL_BASKETS = [
    { kind: 'only', pair_key: 'only_updown', label: 'Only Ups + Only Downs', types: ['RUNHIGH', 'RUNLOW'], keys: ['only_up', 'only_down'] },
    { kind: 'rise_fall', pair_key: 'rise_fall', label: 'Rise + Fall', types: ['CALL', 'PUT'], keys: ['rise', 'fall'] },
];

/**
 * The market's recent direction odds, measured on the same window as the digits. `p_uu` / `p_dd`: the share of overlapping windows (entry tick + the next
 * two) where BOTH of the next two moves were up / down (what Only Ups / Only Downs need). `p_up` / `p_down` / `p_flat`: the share of single moves that rose,
 * fell or did not move (what Rise / Fall need; a flat tick loses both).
 */
export function marketModel(prices) {
    let steps = 0;
    let up = 0;
    let down = 0;
    let flat = 0;
    let windows = 0;
    let uu = 0;
    let dd = 0;
    for (let i = 1; i < prices.length; i++) {
        const d = prices[i] - prices[i - 1];
        steps += 1;
        if (d > 0) up += 1;
        else if (d < 0) down += 1;
        else flat += 1;
        if (i >= 2) {
            const a = prices[i - 1] - prices[i - 2];
            windows += 1;
            if (a > 0 && d > 0) uu += 1;
            else if (a < 0 && d < 0) dd += 1;
        }
    }
    const f = (n, t) => (t ? Math.round((n / t) * 10000) / 10000 : 0);
    return { steps, windows, p_up: f(up, steps), p_down: f(down, steps), p_flat: f(flat, steps), p_uu: f(uu, windows), p_dd: f(dd, windows), p_none: windows ? f(windows - uu - dd, windows) : 0 };
}

/** Is this signal one that depends on a market's last digits (a digit contract, or a pair with a digit leg)? */
export const isDigitSignal = sig => String(sig.contract_type ?? '').startsWith('DIGIT') || (sig.pair_types ?? []).some(t => String(t).startsWith('DIGIT'));

/**
 * The live two-contract basket candidates of one market (0 to 3, at most one per kind). A candidate is live when one of its contracts has just reached a
 * 2-tick run (the same fast trigger as before, on a fresh run only). Rise + Fall and Only Ups + Only Downs have no direction to agree with: both legs are
 * always bought. The digit basket exists only when the ranked digits name a combination.
 */
export function computeBasketCandidates(scan, symbol) {
    if (!scan || !scan.rows?.length || scan.n < MIN_BASKET_SAMPLE) return [];
    const rowOf = k => scan.rows.find(r => r.key === k);
    const fresh = row => Boolean(row) && row.current >= MIN_RUN && row.current <= MIN_RUN + FRESH_SLACK;
    const latest = rows => rows.filter(fresh).sort((a, b) => b.run_start - a.run_start)[0] ?? null;
    const out = [];
    const build = (o, trig, base_reason, model, extra = {}) => {
        const level = trig.levels.find(l => l.min_run === MIN_RUN) ?? trig.levels[0];
        const audit = buildAudit(scan, symbol, { path: 'two-contract basket', trigger: trig.contract_type, pp: { key: o.pair_key }, info: scan.direction_info ?? classifyDirection(scan.trend, []), setup: null, base_reason });
        return {
            family: 'run_bias',
            strategy: 'run_bias',
            contract_type: o.types[0], // the first leg; pair_types lists both
            pair_types: o.types,
            pair_key: o.pair_key,
            basket_kind: o.kind,
            basket_legs: o.types, // EXACTLY two contracts
            basket_entry: true, // live: the AI prices it and decides (it never buys on this flag alone)
            basket_model: model,
            trigger_contract: trig.contract_type,
            trend: scan.trend,
            duration_ticks: 1,
            prediction: o.types[0] === 'DIGITOVER' ? 4 : undefined,
            label: o.label,
            entry: true,
            run_id: `${trig.run_start}:${MIN_RUN}:basket:${o.pair_key}`,
            run: { current: trig.current, runs: level.runs, ticks_in_runs: level.ticks_in_runs, longest: trig.longest, bias: level.bias, min_run: MIN_RUN, outcomes: level.outcomes, wins: level.wins, hit: level.hit, pattern: trig.pattern },
            audit: { ...audit, kind: o.kind, legs: o.types, model, precision: scan.precision ? { dp: scan.precision.dp, source: scan.precision.source, ok: scan.precision.ok } : undefined, ...(extra.audit ?? {}) },
            ...extra.fields,
            basis: `Two-contract basket ${o.label} on ${symbol}: ${trig.label} has just run ${trig.current} ticks in a row. ${base_reason}`,
        };
    };
    // 1. THE DIGIT BASKET: the combination the ranked digits select, live when a leg of it has a fresh 2-tick run.
    const combo = scan.digits ? rankedCombination(scan.digits) : null;
    if (combo) {
        const pp = PAIR_PATTERNS.find(x => x.key === combo.key);
        const trig = latest(pp.keys.map(rowOf));
        if (trig) {
            const model = { kind: 'digit', legs: pp.keys, p_digit: scan.digits.pct.map(x => Math.round(x * 100) / 10000) }; // fractions per digit 0-9
            out.push(
                build({ kind: 'digit', pair_key: pp.key, label: pp.label, types: pp.types }, trig, `Ranked digits: ${combo.reason}.`, model, {
                    fields: { confidence: combo.votes === 3 ? 80 : 60, confluence: combo.votes === 3, ranked_combo: { key: combo.key, votes: combo.votes, digits: combo.digits, top3: combo.top3 } },
                    audit: { ranked_combo: combo.key, ranked_votes: combo.votes },
                })
            );
        }
    }
    // 2 and 3. THE DIRECTIONAL BASKETS: both contracts, no side picked. Live when either contract has a fresh 2-tick run.
    const m = scan.model;
    if (m && m.windows >= MIN_BASKET_SAMPLE - 2) {
        for (const d of DIRECTIONAL_BASKETS) {
            const trig = latest(d.keys.map(rowOf));
            if (!trig) continue;
            const model = d.kind === 'only' ? { kind: 'only', p_uu: m.p_uu, p_dd: m.p_dd, windows: m.windows } : { kind: 'rise_fall', p_up: m.p_up, p_down: m.p_down, p_flat: m.p_flat, steps: m.steps };
            const odds = d.kind === 'only' ? `next two ticks both up ${(m.p_uu * 100).toFixed(1)}%, both down ${(m.p_dd * 100).toFixed(1)}%` : `a tick rises ${(m.p_up * 100).toFixed(1)}%, falls ${(m.p_down * 100).toFixed(1)}%, flat ${(m.p_flat * 100).toFixed(1)}%`;
            const edge = d.kind === 'only' ? m.p_uu + m.p_dd - 0.5 : 0;
            out.push(build(d, trig, `Last ${scan.n} ticks: ${odds}.`, model, { fields: { confidence: Math.round(clamp(50 + edge * 200, 30, 100)), confluence: false } }));
        }
    }
    return out;
}

/**
 * The record that explains one basket signal end to end (the AI tab logs it when it buys or rejects). Everything is read from the same scan.
 * Note the two statistics that are NOT the same sample: the digit frequency and the run bias use the last 300 ticks of this market; the two-tick
 * pattern table (pairScan.js) uses the market feed's 500-tick buffer (498 three-price windows) and overlaps it. They are shown side by side, never combined.
 */
export function buildAudit(scan, symbol, o) {
    const d = scan.digits;
    const keys = ['even', 'odd', 'over4', 'under5'];
    const setup_info = o.setup ? basketFor(o.pp.key, o.info.direction, o.info.momentum) : null;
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
        last5_moves: o.info.moves,
        direction_class: o.info.klass,
        direction_reason: o.info.reason,
        third: setup_info ? setup_info.third.type : null,
        regime: setup_info ? setup_info.regime : null,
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
    const info = scan.direction_info ?? classifyDirection(scan.trend, []); // live direction of the third contract (see classifyDirection)
    const entries = [];
    const extras = [];
    const singles = []; // digit-contract entries (fast rule) that can start a basket on their own
    for (const row of scan.rows) {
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
            if (entry && fast && dc?.favoured) singles.push({ row, level, dc, signal });
        }
    }
    // Pair signals: the sequence favours two contracts at once, so both are bought together.
    for (const row of scan.pairs ?? []) {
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
            // BASKET ENTRY: the pair entry above (fast rule: 2 consecutive ticks + the digit frequency) AND a chart direction, which picks the third
            // contract exactly as the AI does. The third contract's own run bias and the replayed basket result are still reported, but they no
            // longer hold the basket back (with the digit frequency off, the old rule needs both: third bias >= 55% and a basket not losing).
            let basket = null;
            if (BASKET_BASE_KEYS.includes(pp.key)) {
                // The third contract comes ONLY from the live direction (classifyDirection): strong momentum = Only Ups / Only Downs, a moderate trend =
                // Rise / Fall, anything else = NO DIRECTION and no basket (never a default Rise, never the last tick).
                const momentum = info.momentum;
                const direction = info.direction;
                const setup = basketFor(pp.key, direction, momentum);
                const third_row = setup ? scan.rows.find(r => r.key === setup.third.key) : null;
                const third_bias = third_row ? third_row.levels[0].bias : null;
                const third_ok = third_bias !== null && third_bias >= 50 + MIN_ENTRY_BIAS_EDGE;
                const rb = level.basket ?? { outcomes: 0, avg_net: null };
                const basket_replayed = rb.outcomes >= MIN_OUTCOME_SAMPLE && rb.avg_net !== null;
                const basket_net_ok = !basket_replayed || rb.avg_net >= 0;
                basket = { setup: setup ? setup.number : null, direction, regime: direction ? (momentum ? 'momentum' : 'drift') : null, direction_class: info.klass, reject: setup ? undefined : `NO DIRECTION: ${info.reason}`, third: setup ? setup.third.type : null, third_bias, outcomes: rb.outcomes, avg_net: rb.avg_net, entry: Boolean(entry && setup && (fast || (third_ok && basket_net_ok))) };
            }
            (entry ? entries : extras).push({
                family: 'run_bias',
                strategy: 'run_bias',
                contract_type: pp.types[0], // the first leg; pair_types lists both
                pair_types: pp.types,
                pair_key: pp.key,
                basket_entry: basket ? basket.entry : undefined, // true = the AI may buy the 3-contract basket on this signal
                basket_setup: basket ? basket.setup : undefined, // 1-16: which of the 16 setups this signal is (the AI cross-checks it)
                basket: basket ?? undefined,
                trend: scan.trend, // the 1-tick chart trend (bullish / bearish / none)
                cover_digit: basket && scan.digits ? scan.digits.least.digit : undefined, // the digit the optional Differs cover contract bets against (the least frequent one)
                basket_direction: basket && basket.direction ? basket.direction : undefined, // the live direction of the third contract (strong/moderate trend); absent = NO DIRECTION
                basket_reject: basket ? basket.reject : undefined,
                momentum: info.momentum,
                audit: entry && basket ? buildAudit(scan, symbol, { path: 'pair', trigger: pp.types[0], pp, info, setup: basket.setup, base_reason: leg_freq.length ? `both digit legs favoured: ${pp.keys.map(k => `${k} (support ${scan.digits.contracts[k].support}/4, share ${scan.digits.contracts[k].share}%)`).join(' + ')}` : 'pair' }) : undefined,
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
    // SINGLE-CONTRACT BASKET: ONE confirmed digit contract (2 ticks in a row + the digit frequency in its favour) is enough. The basket it belongs to is
    // built around it: that contract, the favoured contract of the other digit class (Even/Odd <-> Over 4/Under 5) and the third contract
    // (Only Ups/Downs or Rise/Fall) leaning the way the chart moves. The legs do not have to agree with each other. Skipped when a full pair
    // basket is already on for this market (it buys the same ticks), and one per market per look: the strongest, then the most recent run.
    if (SINGLE_BASKET_ON && singles.length && !entries.some(e => e.pair_key && e.basket_entry === true)) {
        const base = preferredBase(scan.digits); // the base the live favoured contracts select
        const candidates = [];
        for (const { row, level, dc, signal } of singles) {
            if (!base) continue;
            const pp = PAIR_PATTERNS.find(x => BASKET_BASE_KEYS.includes(x.key) && x.key === base.key && x.keys.includes(row.key)); // X must belong to the selected base
            if (!pp) continue;
            const setup = basketFor(pp.key, info.direction, info.momentum);
            candidates.push({
                family: 'run_bias',
                strategy: 'run_bias',
                contract_type: pp.types[0],
                pair_types: pp.types,
                pair_key: pp.key,
                single_basket: true, // started by ONE confirmed contract (below), not by a full digit pair
                trigger_contract: row.contract_type,
                basket_entry: Boolean(setup),
                basket_setup: setup ? setup.number : null,
                basket_reject: setup ? undefined : `NO DIRECTION: ${info.reason}`,
                basket: { setup: setup ? setup.number : null, direction: info.direction, regime: info.direction ? (info.momentum ? 'momentum' : 'drift') : null, direction_class: info.klass, reject: setup ? undefined : `NO DIRECTION: ${info.reason}`, third: setup ? setup.third.type : null, third_bias: null, outcomes: 0, avg_net: null, entry: Boolean(setup) },
                trend: scan.trend,
                cover_digit: scan.digits.least.digit,
                basket_direction: info.direction ?? undefined,
                momentum: info.momentum,
                duration_ticks: 1,
                prediction: pp.types[0] === 'DIGITOVER' ? 4 : undefined,
                label: pp.label,
                confidence: signal.confidence,
                digit_freq: { favoured: dc.favoured, strength: dc.strength, legs: pp.keys, key_digits: scan.digits.key_digits },
                entry: true,
                confluence: signal.confluence,
                run_id: `${row.run_start}:${level.min_run}:single`,
                run: signal.run,
                audit: buildAudit(scan, symbol, { path: 'single', trigger: row.contract_type, pp, info, setup: setup ? setup.number : null, base_reason: base.reason }),
                basis: `Single-contract basket: ${row.label} is confirmed on ${symbol} (2 ticks in a row, ${dc.support}/4 key digits support it); the AI buys the basket it belongs to: ${pp.label} + ${setup ? setup.third.label : 'NO DIRECTION (' + info.reason + ')'}.`,
                _start: row.run_start,
            });
        }
        if (candidates.length) {
            // A buyable basket first; then the strongest; then the most recent run. One per market per look.
            candidates.sort((a, b) => Number(b.basket_entry) - Number(a.basket_entry) || b.confidence - a.confidence || b._start - a._start);
            const { _start, ...best } = candidates[0];
            if (best.basket_entry || !entries.some(e => e.pair_key)) entries.push(best);
        }
    }
    // TWO-CONTRACT BASKETS: the candidates the AI prices and chooses between (see computeBasketCandidates).
    for (const candidate of computeBasketCandidates(scan, symbol)) entries.push(candidate);
    entries.sort((a, b) => b.confidence - a.confidence);
    extras.sort((a, b) => b.confidence - a.confidence);
    const all = [...entries, ...extras.slice(0, MAX_EXTRA_SIGNALS)];
    // PRECISION BLOCK: when this market's decimals are unverified or inconsistent, no digit-based entry is allowed (never guessed).
    if (scan.precision && scan.precision.ok === false) {
        return all.map(sig => (isDigitSignal(sig) ? { ...sig, entry: false, basket_entry: sig.basket_entry === undefined ? undefined : false, precision_blocked: scan.precision.reason } : sig));
    }
    return all;
}
