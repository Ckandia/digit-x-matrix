// WHAT THE BACKEND TRACKS FOR THE BASKET AI (and nothing more):
//   Over / Under   the MOST appearing and the LEAST appearing digit of the window
//   Even / Odd     the HIGH % and the LOW % (the share of ticks that ended on an even / an odd digit)
//   Only Ups / Only Downs   the VOLATILITY (the last VOL_RECENT ticks against the whole window)
// Pure and stateless: it reads the digit stats (digitFrequency) and the prices of ONE market. No entry filter lives here: the digit basket is always
// available (the side of each market is simply the side the stats point to) and Only Ups + Only Downs is available while the volatility is high.
export const VOL_RECENT = 30; // ticks in the "recent" volatility
export const ONLY_VOL_RATIO = 1; // Only Ups + Only Downs is available while the recent volatility is at least this multiple of the window's
const round2 = n => Math.round(n * 100) / 100;
const EVEN = [0, 2, 4, 6, 8];
const sideOf = d => (d > 4 ? 'over4' : 'under5');

/** Standard deviation of the tick-to-tick change as a % of the price level (so the volatility indices are comparable). */
const spread = prices => {
    if (prices.length < 3) return 0;
    const d = [];
    for (let i = 1; i < prices.length; i++) d.push(prices[i] - prices[i - 1]);
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length);
    const level = prices.reduce((a, b) => a + b, 0) / prices.length;
    return level ? (sd / Math.abs(level)) * 100 : 0;
};

export function volatility(prices) {
    const long_pct = spread(prices);
    const recent_pct = spread(prices.slice(-VOL_RECENT));
    const ratio = long_pct > 0 ? recent_pct / long_pct : 0;
    return { long_pct: Math.round(long_pct * 1e6) / 1e6, recent_pct: Math.round(recent_pct * 1e6) / 1e6, ratio: round2(ratio), high: ratio >= ONLY_VOL_RATIO };
}

/**
 * @param {{ first: {digit:number}, least: {digit:number, count:number, pct:number}, pct: number[] }} digits digitFrequency() result
 * @param {number[]} prices the window's prices, oldest first
 */
export function basketStats(digits, prices) {
    if (!digits || !digits.first || !digits.least || !Array.isArray(digits.pct)) return null;
    const { first: most, least, pct } = digits;
    const even_pct = round2(EVEN.reduce((a, d) => a + pct[d], 0));
    const odd_pct = round2(100 - even_pct);
    const over_pct = round2([5, 6, 7, 8, 9].reduce((a, d) => a + pct[d], 0));
    const under_pct = round2(100 - over_pct);
    // EVEN / ODD: the side with the HIGH %; a tie goes to the side of the most appearing digit.
    const even_odd_side = even_pct === odd_pct ? (most.digit % 2 === 0 ? 'even' : 'odd') : even_pct > odd_pct ? 'even' : 'odd';
    // OVER / UNDER: the most appearing digit votes for its side, the least appearing digit votes for the OTHER side; a tie goes to the higher share.
    const votes = { over4: 0, under5: 0 };
    votes[sideOf(most.digit)] += 1;
    votes[sideOf(least.digit) === 'over4' ? 'under5' : 'over4'] += 1;
    const over_under_side = votes.over4 !== votes.under5 ? (votes.over4 > votes.under5 ? 'over4' : 'under5') : over_pct === under_pct ? sideOf(most.digit) : over_pct > under_pct ? 'over4' : 'under5';
    return {
        over_under: { most, least, over_pct, under_pct, side: over_under_side },
        even_odd: { even_pct, odd_pct, high: even_pct >= odd_pct ? { side: 'even', pct: even_pct } : { side: 'odd', pct: odd_pct }, low: even_pct >= odd_pct ? { side: 'odd', pct: odd_pct } : { side: 'even', pct: even_pct }, side: even_odd_side },
        base: `${even_odd_side}_${over_under_side}`, // even_under5 / odd_over4 / even_over4 / odd_under5
        volatility: volatility(prices),
    };
}
