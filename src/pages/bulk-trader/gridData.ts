// Live data for the AI tab's market grid and its pin. Pure functions: everything shown is read from the backend's snapshots, nothing is made up.
import { isOneSecondSymbol, SYMBOL_OPTIONS } from './constants';
import type { TSnapshotMap, TSymbolSnapshot } from './analysis-types';

export type TGridFamilyKey = 'even_odd' | 'over_under' | 'match_differ' | 'rise_fall' | 'only_ups_downs';
export const GRID_FAMILIES: { key: TGridFamilyKey; label: string; info?: boolean }[] = [
    { key: 'even_odd', label: 'Even / Odd' },
    { key: 'over_under', label: 'Over / Under' },
    { key: 'match_differ', label: 'Matches / Differs', info: true }, // shown, but the AI does not trade it
    { key: 'rise_fall', label: 'Rise / Fall' },
    { key: 'only_ups_downs', label: 'Only Ups / Downs' },
];
export const GRID_SYMBOLS: string[] = SYMBOL_OPTIONS.map(o => o.value).filter(isOneSecondSymbol);

export type TGridCell = { side: string; share: number | null };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** What one grid cell shows for one market, from that market's live snapshot (share in %, null when the data is not there yet). */
export const gridCell = (snap: TSymbolSnapshot | undefined, family: TGridFamilyKey): TGridCell => {
    const none: TGridCell = { side: '—', share: null };
    const st = snap?.stats;
    if (!snap || !st) return none;
    switch (family) {
        case 'even_odd': {
            const e = num(st.even_pct);
            const o = num(st.odd_pct);
            if (e === null || o === null) return none;
            return e >= o ? { side: 'Even', share: e } : { side: 'Odd', share: o };
        }
        case 'over_under': {
            const over = num(st.over4_pct);
            const under = num(st.under5_pct);
            if (over === null || under === null) return none;
            return over >= under ? { side: 'Over 4', share: over } : { side: 'Under 5', share: under };
        }
        case 'match_differ': {
            const cold = num(st.cold_digit);
            const pct = cold !== null && cold >= 0 ? num(st.digit_percentages?.[cold]) : null;
            if (cold === null || cold < 0 || pct === null) return none;
            return { side: `Differs ${cold}`, share: Math.round((100 - pct) * 100) / 100 };
        }
        case 'rise_fall': {
            const m = snap.run_bias?.model;
            if (!m) return none;
            return m.p_up >= m.p_down ? { side: 'Rise', share: m.p_up * 100 } : { side: 'Fall', share: m.p_down * 100 };
        }
        case 'only_ups_downs': {
            const m = snap.run_bias?.model;
            if (!m) return none;
            return m.p_uu >= m.p_dd ? { side: 'Ups', share: m.p_uu * 100 } : { side: 'Downs', share: m.p_dd * 100 };
        }
    }
};

export const shortMarket = (symbol: string): string => symbol.replace(/^1HZ(\d+)V$/, 'V$1 1s');
export const longMarket = (symbol: string): string => symbol.replace(/^1HZ(\d+)V$/, 'Volatility $1 (1s)');
export const shareText = (share: number | null): string => (share === null ? '—' : `${share.toFixed(share < 10 ? 1 : 0)}%`);

/** How many of the grid's markets have live data right now. */
export const scannedMarkets = (snapshots: TSnapshotMap): number => GRID_SYMBOLS.filter(s => snapshots[s]?.stats).length;

/** The snapshots the AI may look at: only the pinned market when one is pinned (a pinned market with no data = nothing, the AI waits), otherwise all. */
export const pinSnapshots = <T extends Record<string, unknown>>(all: T, pinned: string | null | undefined): T => {
    if (!pinned) return all;
    return (pinned in all ? { [pinned]: all[pinned] } : {}) as T;
};
