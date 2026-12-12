/** The most a bulk burst can lose: stake x number of trades (x2 when both sides of a pair are bought on every trade). */
export const totalAtRisk = (stake: number, trades: number, both_sides = false): number => {
    const s = Number(stake);
    const n = Math.max(0, Math.floor(Number(trades)));
    if (!Number.isFinite(s) || s <= 0 || n <= 0) return 0;
    return Math.round(s * n * (both_sides ? 2 : 1) * 100) / 100;
};
