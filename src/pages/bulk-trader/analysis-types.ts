import { TDigitContractType } from './types';

// The non-digit contract families the AI auto-pilot can also trade — added
// alongside the original digit signals, not replacing them. The Digit Matrix
// grid only ever sees family 'digits' entries; the auto-pilot reads all of them.
export type TContractFamily =
    | 'digits'
    | 'rise_fall'
    | 'only_up_down'
    | 'touch'
    | 'ends'
    | 'range'
    | 'asians'
    | 'high_low_tick'
    | 'reset'
    | 'pairs'
    | 'run_bias';

export type TContractType =
    | TDigitContractType
    | 'CALL'
    | 'PUT'
    | 'RUNHIGH'
    | 'RUNLOW'
    | 'ONETOUCH'
    | 'NOTOUCH'
    | 'EXPIRYRANGE'
    | 'EXPIRYMISS'
    | 'RANGE'
    | 'UPORDOWN'
    | 'ASIANU'
    | 'ASIAND'
    | 'TICKHIGH'
    | 'TICKLOW'
    | 'RESETCALL'
    | 'RESETPUT';

export type TDigitStats = {
    symbol: string;
    total_ticks: number;
    window_size: number;
    last_updated: string | null;
    last_digit: number | null;
    last_digits: number[];
    recent?: Record<string, { n: number; even_pct: number; odd_pct: number; over4_pct?: number; over5_pct: number; under5_pct: number }>;
    digit_counts: number[];
    digit_percentages: number[];
    expected_pct: number;
    hot_digit: number;
    cold_digit: number;
    even_pct: number;
    odd_pct: number;
    over4_pct?: number;
    over5_pct: number;
    under5_pct: number;
    equal5_pct: number;
    streaks: {
        even: number;
        odd: number;
        over4?: number;
        over5: number;
        under5: number;
        same_as_last: number;
    };
};

export type TDigitSignal = {
    family: TContractFamily;
    contract_type: TContractType;
    /** Only present on the non-digit families — digit signals always trade at 1 tick in this app. */
    duration_ticks?: number;
    /** A barrier/prediction value. Digits and High/Low Tick use a number
     *  (predicted digit, or selected_tick); Touch/No Touch and Ends
     *  Between/Outside use a signed offset string (e.g. "+1.5"). */
    prediction?: number | string;
    label: string;
    confidence: number;
    basis: string;
    /** Set when a signal comes from a named playbook strategy (e.g. 'streak_reversal'), so the learner scores it on its own. */
    strategy?: string;
    /** run_bias family only: true when 3 or more ticks in a row favour this contract RIGHT NOW in a market whose bias favours it. The AI buys on it. */
    entry?: boolean;
    /** run_bias family only: the digit sequence favours TWO contracts at once (Even + Under 5, Odd + Over 4); the AI buys both together. */
    pair_types?: string[];
    /** run_bias pair signals: which of the five pairs this is (even_under5, odd_over4, rise_odd, fall_even). */
    pair_key?: string;
    /** Basket bases only: the backend judged the whole 3-contract basket (digit pair + third contract + replayed basket result) and it may be bought. */
    basket_entry?: boolean;
    /** Basket bases only: which of the 16 setups this signal is (null = no chart direction). The AI checks it against its own table. */
    basket_setup?: number | null;
    /** Two-contract baskets: which kind this live candidate is (digit / only / rise_fall) and its EXACTLY two contracts. The AI prices them and buys ONE or waits. */
    basket_kind?: 'digit' | 'only' | 'rise_fall';
    basket_legs?: string[];
    /** The market's odds the AI scores the basket with (digit shares, 2-tick and 1-tick direction odds). */
    basket_model?: { kind: 'digit' | 'only' | 'rise_fall'; p_digit?: number[]; p_uu?: number; p_dd?: number; p_up?: number; p_down?: number; p_flat?: number; windows?: number; steps?: number };
    ranked_combo?: { key: string; votes: number; digits: number[]; top3: number[] };
    /** Set when the market's decimal precision is unverified or inconsistent: this digit-based signal is not tradable. */
    precision_blocked?: string;
    /** Rise / Only Ups need a bullish chart, Fall / Only Downs a bearish one; basket signals carry the chart direction here. */
    momentum?: boolean;
    trend?: string;
    /** Basket bases only: the direction the third contract leans: the confirmed trend, else the way the last tick moved. No confirmed trend is needed to buy. */
    basket_direction?: string;
    /** Basket bases only: the least frequent digit of the window. The optional Differs cover leg bets that this digit does NOT come next. */
    cover_digit?: number;
    /** run_bias family only: every analysed run length of this contract (2 AND 3 ticks for the digit contracts) favours it at once. */
    confluence?: boolean;
    /** run_bias family only: which run of ticks this is (the tick count when it started), so one run is traded once. */
    run_id?: number | string;
    /** Digit frequency behind a digit signal (Even / Odd / Over 4 / Under 5, or a pair with such a leg): strength %, how many of the 4 key digits support it, share of the window. */
    digit_freq?: { favoured: boolean; strength: number; support?: number; share?: number; legs?: string[]; key_digits: number[] };
    /** run_bias family only: the numbers behind the signal (`min_run` = the run length this signal was measured on). */
    run?: { current: number; runs: number; ticks_in_runs: number; longest: number; bias: number; min_run?: number; outcomes?: number; wins?: number; hit?: number | null; pattern?: string[] };
};

/** One contract's row of the backend's two-tick pair scan (see backend/src/pairScan.js). */
export type TPairRow = {
    key: string;
    contract_type: string;
    label: string;
    hits: number;
    /** % of the two-tick windows in which the pattern showed up on both consecutive ticks. */
    pct: number;
    /** What chance alone would give (null until enough ticks are in). */
    expected_pct: number | null;
    z: number | null;
};

export type TPairScan = { n: number; barrier: number; rows: TPairRow[] };

export type TSymbolSnapshot = {
    stats: TDigitStats;
    signals: TDigitSignal[];
    /** Two-tick pair frequencies for the ten contracts on this market. */
    pairs?: TPairScan;
    /** The backend's run bias: how often 3+ ticks in a row favoured each contract (see backend/src/runBias.js). */
    run_bias?: TRunBias;
    /** What the backend tracks for the baskets: Over/Under most + least appearing digit, Even/Odd high % + low %, volatility (see backend basketStats.js). */
    basket_stats?: {
        over_under: { most: { digit: number; count: number; pct: number }; least: { digit: number; count: number; pct: number }; over_pct: number; under_pct: number; side: 'over4' | 'under5' };
        even_odd: { even_pct: number; odd_pct: number; high: { side: 'even' | 'odd'; pct: number }; low: { side: 'even' | 'odd'; pct: number }; side: 'even' | 'odd' };
        base: string;
        volatility: { long_pct: number; recent_pct: number; ratio: number; high: boolean };
    } | null;
    /** The one authoritative decimal precision of this market (see backend getPrecision). ok = false blocks every digit-based entry. */
    precision?: { dp: number; source: 'deriv' | 'fallback'; inferred: number | null; ok: boolean; reason: string | null };
};

export type TRunBiasRow = {
    key: string;
    contract_type: string;
    label: string;
    runs: number;
    ticks_in_runs: number;
    longest: number;
    current: number;
    /** Bias on the shortest run length this contract is analysed on. */
    bias: number;
    /** The same numbers per analysed run length: Even/Odd and Over 4/Under 5 on 2 AND 3 ticks, the others from 2. Bias = share (%) of all run ticks of the pair: 50 = balanced, higher = more favoured. */
    levels?: { min_run: number; runs: number; ticks_in_runs: number; bias: number; outcomes?: number; wins?: number; hit?: number | null }[];
    run_start?: number | null;
};
export type TDigitRank = { digit: number; count: number; pct: number };
export type TDigitContract = { label: string; support: number; supporting: number[]; share: number; favoured: boolean; strength: number };
/** The backend's digit frequency for one market: 1st / 2nd / 3rd most and the least frequent digit, and what they say about Even / Odd / Over 4 / Under 5. */
export type TDigitFrequency = { n: number; counts: number[]; pct: number[]; first: TDigitRank; second: TDigitRank; third: TDigitRank; least: TDigitRank; key_digits: number[]; contracts: Record<string, TDigitContract> };
export type TRunBias = { digits?: TDigitFrequency; n: number; min_run: number; pairs?: (Omit<TRunBiasRow, 'contract_type'> & { types: string[] })[]; /** Decimal places this market really prints, read from its own prices. */ decimals?: number; reported_decimals?: number; rows: TRunBiasRow[]; /** Recent tick-direction odds (fractions 0-1): single moves up / down / flat, and the next two moves both up (p_uu) / both down (p_dd). */ model?: { p_up: number; p_down: number; p_flat: number; p_uu: number; p_dd: number; windows?: number; steps?: number } };

export type TSnapshotMap = Record<string, TSymbolSnapshot>;

export type TConnectionState = 'connecting' | 'open' | 'closed' | 'unconfigured';
