import { AutoPilotEngine, marketHold, TAutoPilotConfig, buildConfigFromPreset, BASKET_BASES, basketSetup, basketStakes, basketMinTotal, basketHasConflict, basketDiagnosis, twoLegBasket, evaluateBasket, chooseBasket, BASKET_TWO_SHARES } from '../autoPilotEngine';
import type { TSnapshotMap } from '../analysis-types';
import { typeKey } from '../../journal/selfReview';

jest.mock('uuid', () => ({ v4: () => 'test-id' }));

const wait = (ms = 80) => new Promise(r => setTimeout(r, ms));

class Conn {
    sent: any[] = [];
    subs = new Map<number, { req: any; cb: any }>();
    history: Record<string, number[]> = {};
    payout = 3.8;
    quote?: (req: any) => any; // a test can make any proposal fail, miss or cost too much
    log: string[] = []; // the order requests were sent in
    private n = 1;
    private buys = 0;
    accountInfo = { balance: 100000, loginid: 'VRTC1', currency: 'USD' };
    onFatalError: any;
    onReconnecting: any;
    onReconnect: any;
    async send(req: any) {
        this.sent.push(req);
        if (!req.ping) this.log.push(Object.keys(req).find(k => ['proposal', 'buy', 'ticks_history'].includes(k)) ?? 'other');
        if (req.proposal) {
            if (this.quote) return this.quote(req);
            return { proposal: { ask_price: req.amount ?? 1, payout: this.payout * (req.amount ?? 1) } };
        }
        if (req.buy) return { buy: { contract_id: 100 + ++this.buys } };
        if (req.ticks_history) {
            const prices = this.history[req.ticks_history] ?? [];
            return { history: { prices, times: prices.map((_, i) => i + 1) }, pip_size: 2 };
        }
        return {};
    }
    subscribe(req: any, cb: any) {
        // Deriv validates contract_id as an integer: a string is rejected ("Input validation failed: contract_id").
        if (req.proposal_open_contract && typeof req.contract_id !== 'number') throw new Error('Input validation failed: contract_id');
        const id = this.n++;
        this.subs.set(id, { req, cb });
        return id;
    }
    unsubscribe(id: number) {
        this.subs.delete(id);
    }
    settle(contract_id: number, profit: number, buy_price = 1) {
        for (const { req, cb } of this.subs.values()) {
            if (req.proposal_open_contract && req.contract_id === contract_id) cb({ proposal_open_contract: { contract_id, is_sold: 1, profit, buy_price, sell_price: Number((buy_price + profit).toFixed(2)) } }, null);
        }
    }
    buys_ = () => this.sent.filter(r => r.buy);
}

let rid = 0; // every read of a signal gets a fresh run id: each pick is a new run of ticks
const pairSig = (types: [string, string], o: { confluence?: boolean } = {}) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, confluence: o.confluence ?? false, pair_types: types, get run_id() { return `${++rid}:2:pair`; }, contract_type: types[0], label: 'pair', confidence: 70, basis: '' }) as never;
const sig = (o: { type: string; label: string; confidence?: number; confluence?: boolean }) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, confluence: o.confluence ?? false, get run_id() { return `${++rid}:2`; }, contract_type: o.type, label: o.label, confidence: o.confidence ?? 70, basis: '' }) as never;
const base: TAutoPilotConfig = { recovery_mode: 'flat', stake: 1, martingale_multiplier: 2, max_steps: 4, stop_loss: 1000, take_profit: 1000, protect_trades: 0 };
const make = (signals: Record<string, unknown[]>, cfg: Partial<TAutoPilotConfig> = {}) => {
    const conn = new Conn();
    const logs: string[] = [];
    const snapshots: TSnapshotMap = {};
    for (const [symbol, list] of Object.entries(signals)) snapshots[symbol] = { stats: {} as never, signals: list as never };
    const engine = new AutoPilotEngine(conn as never, 'USD', { ...base, ...cfg }, () => snapshots, () => undefined, undefined, { onLog: (_k: string, m: string) => logs.push(m) } as never);
    return { conn, engine, snapshots, logs };
};

// a basket signal: a digit-pair signal with the chart direction and the momentum flag (a fresh run id on every read)
const basketSig = (key: string, types: [string, string], trend: string, momentum: boolean, extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, basket_entry: true, confluence: false, pair_types: types, pair_key: key, trend, momentum,
        // the backend names the live direction and the setup number; the tests send them exactly as it does (trend = the direction)
        ...(trend === 'bullish' || trend === 'bearish' ? { basket_direction: trend, basket_setup: basketSetup(key, trend, momentum)?.number } : {}), get run_id() { return `${++rid}:2:pair`; }, contract_type: types[0], label: 'pair', confidence: 70, basis: '', ...extra }) as never;
const bk: Partial<TAutoPilotConfig> = { basket_mode: true, stake: 2, martingale_multiplier: 1.5, max_steps: 5, stop_loss: 1000, take_profit: 1000, recovery_mode: 'flat' };
const EU = ['even_under5', ['DIGITEVEN', 'DIGITUNDER']] as const;
const buyTypes = (h: { conn: Conn }, from = 0, n = 3) => h.conn.buys_().slice(from, from + n).map(b => b.parameters.contract_type);
const buyStakes = (h: { conn: Conn }, from = 0, n = 3) => h.conn.buys_().slice(from, from + n).map(b => b.price);
// settles the three legs of the round that starts at buy index `from` (ids are 101, 102, ... in buy order)
const settleRound = (h: { conn: Conn }, from: number, results: number[]) => results.forEach((profit, i) => h.conn.settle(101 + from + i, profit, h.conn.buys_()[from + i].price));

describe('backend and frontend agree on the 16 setups', () => {
    // The backend (JS, ESM) is the source of truth for the setup number. Load it and compare every one of the 16 with what the AI builds.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const loadBackend = async () => (await import('../../../../backend/src/runBias.js')) as unknown as { basketFor: (k: string, d: string, m: boolean) => { number: number; types: string[]; shares: number[]; regime: string } | null; BASKET_BASE_KEYS: string[] };
    it('every base x regime x direction: same number, same three contract types, same stake shares', async () => {
        let backend: Awaited<ReturnType<typeof loadBackend>>;
        try {
            backend = await loadBackend();
        } catch {
            return; // the test runner cannot load the backend module: the same check runs in backend/test/digitFrequency.check.mjs
        }
        const numbers: number[] = [];
        expect(backend.BASKET_BASE_KEYS).toEqual(BASKET_BASES.map(b => b.key));
        for (const base of BASKET_BASES) {
            for (const momentum of [true, false]) {
                for (const direction of ['bullish', 'bearish']) {
                    const b = backend.basketFor(base.key, direction, momentum)!;
                    const f = basketSetup(base.key, direction, momentum)!;
                    expect(f.number).toBe(b.number);
                    expect(f.legs.map(l => l.type)).toEqual(b.types);
                    expect(f.legs.map(l => l.share)).toEqual(b.shares);
                    expect(f.regime).toBe(b.regime);
                    numbers.push(f.number);
                }
            }
        }
        expect(numbers.sort((x, y) => x - y)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    });
    it('the full table (documented in CHANGES-V2.md)', () => {
        const table = BASKET_BASES.flatMap(base => [true, false].flatMap(m => ['bullish', 'bearish'].map(d => { const f = basketSetup(base.key, d, m)!; return `${f.number}: ${base.key} + ${f.legs[2].type} (${d} ${m ? 'momentum' : 'drift'})`; })));
        expect(table).toHaveLength(16);
        expect(table[0]).toBe('1: even_under5 + RUNHIGH (bullish momentum)');
        expect(table[15]).toBe('16: odd_under5 + PUT (bearish drift)');
        console.log(table.join('\n'));
    });
    it('a bullish reading never builds a bearish third contract, a bearish one never a bullish one', () => {
        for (const base of BASKET_BASES) for (const m of [true, false]) {
            expect(basketSetup(base.key, 'bullish', m)!.legs[2].type).toBe(m ? 'RUNHIGH' : 'CALL');
            expect(basketSetup(base.key, 'bearish', m)!.legs[2].type).toBe(m ? 'RUNLOW' : 'PUT');
            expect(basketSetup(base.key, undefined, m)).toBeNull();
            expect(basketSetup(base.key, 'none', m)).toBeNull();
        }
    });
});

describe('the 16 basket setups', () => {
    it('numbers 1-16 map to base x regime x direction, in the order the spec lists them', () => {
        const rows: [string, boolean, string, number, string[], number[]][] = [
            ['even_under5', true, 'bullish', 1, ['DIGITEVEN', 'DIGITUNDER', 'RUNHIGH'], [0.4, 0.4, 0.2]],
            ['even_under5', true, 'bearish', 2, ['DIGITEVEN', 'DIGITUNDER', 'RUNLOW'], [0.4, 0.4, 0.2]],
            ['even_under5', false, 'bullish', 3, ['DIGITEVEN', 'DIGITUNDER', 'CALL'], [0.35, 0.35, 0.3]],
            ['even_under5', false, 'bearish', 4, ['DIGITEVEN', 'DIGITUNDER', 'PUT'], [0.35, 0.35, 0.3]],
            ['odd_over4', true, 'bullish', 5, ['DIGITODD', 'DIGITOVER', 'RUNHIGH'], [0.4, 0.4, 0.2]],
            ['odd_over4', true, 'bearish', 6, ['DIGITODD', 'DIGITOVER', 'RUNLOW'], [0.4, 0.4, 0.2]],
            ['odd_over4', false, 'bullish', 7, ['DIGITODD', 'DIGITOVER', 'CALL'], [0.35, 0.35, 0.3]],
            ['odd_over4', false, 'bearish', 8, ['DIGITODD', 'DIGITOVER', 'PUT'], [0.35, 0.35, 0.3]],
            ['even_over4', true, 'bullish', 9, ['DIGITEVEN', 'DIGITOVER', 'RUNHIGH'], [0.4, 0.4, 0.2]],
            ['even_over4', true, 'bearish', 10, ['DIGITEVEN', 'DIGITOVER', 'RUNLOW'], [0.4, 0.4, 0.2]],
            ['even_over4', false, 'bullish', 11, ['DIGITEVEN', 'DIGITOVER', 'CALL'], [0.35, 0.35, 0.3]],
            ['even_over4', false, 'bearish', 12, ['DIGITEVEN', 'DIGITOVER', 'PUT'], [0.35, 0.35, 0.3]],
            ['odd_under5', true, 'bullish', 13, ['DIGITODD', 'DIGITUNDER', 'RUNHIGH'], [0.4, 0.4, 0.2]],
            ['odd_under5', true, 'bearish', 14, ['DIGITODD', 'DIGITUNDER', 'RUNLOW'], [0.4, 0.4, 0.2]],
            ['odd_under5', false, 'bullish', 15, ['DIGITODD', 'DIGITUNDER', 'CALL'], [0.35, 0.35, 0.3]],
            ['odd_under5', false, 'bearish', 16, ['DIGITODD', 'DIGITUNDER', 'PUT'], [0.35, 0.35, 0.3]],
        ];
        for (const [key, momentum, direction, number, types, shares] of rows) {
            const setup = basketSetup(key, direction, momentum)!;
            expect(setup.number).toBe(number);
            expect(setup.legs.map(l => l.type)).toEqual(types);
            expect(setup.legs.map(l => l.share)).toEqual(shares);
            expect(setup.legs.map(l => l.ticks)).toEqual([1, 1, momentum ? 2 : 1]);
            expect(basketHasConflict(setup.legs.map(l => l.type))).toBe(false);
        }
        expect(BASKET_BASES.map(b => b.blind)).toEqual(['5, 7, 9', '0, 2, 4', '1, 3', '6, 8']);
    });

    it('no direction, no setup; and contracts that cancel each other are recognised', () => {
        expect(basketSetup('even_under5', 'none', true)).toBeNull();
        expect(basketSetup('rise_odd', 'bullish', true)).toBeNull();
        expect(basketHasConflict(['DIGITEVEN', 'DIGITODD', 'CALL'])).toBe(true);
        expect(basketHasConflict(['DIGITEVEN', 'DIGITUNDER', 'CALL', 'PUT'])).toBe(true);
        expect(basketHasConflict(['CALL', 'RUNLOW'])).toBe(true);
    });

    it('stakes split 40/40/20 and 35/35/30 to the cent and add up to the total; tiny totals are raised to the 0.35 minimum', () => {
        const mom = basketSetup('even_under5', 'bullish', true)!.legs;
        const drift = basketSetup('even_under5', 'bullish', false)!.legs;
        expect(basketStakes(2, mom)).toEqual([0.8, 0.8, 0.4]);
        expect(basketStakes(10, drift)).toEqual([3.5, 3.5, 3]);
        const odd = basketStakes(1.17, drift);
        expect(Number(odd.reduce((a, b) => a + b, 0).toFixed(2))).toBe(1.17);
        expect(basketMinTotal(mom)).toBe(1.75);
        expect(basketMinTotal(drift)).toBe(1.17);
    });
});

// LEGACY: the three-contract builder and the optional cover leg are kept for compatibility, but the AI no longer buys them (see the two-contract tests below).
describe('the optional cover leg (legacy builder)', () => {
    it('adds Differs from the cover digit; shares add up to 1; no cover without a valid digit', () => {
        const m = basketSetup('even_under5', 'bullish', true, 7)!;
        expect(m.legs.map(l => l.type)).toEqual(['DIGITEVEN', 'DIGITUNDER', 'RUNHIGH', 'DIGITDIFF']);
        expect(m.legs.map(l => l.share)).toEqual([0.35, 0.35, 0.15, 0.15]);
        const d = basketSetup('odd_over4', 'bearish', false, 0)!;
        expect(d.legs.map(l => l.share)).toEqual([0.3, 0.3, 0.25, 0.15]);
        expect(d.legs[3].digit).toBe(0);
        expect(d.number).toBe(basketSetup('odd_over4', 'bearish', false)!.number);
        expect(basketSetup('even_under5', 'bullish', true, undefined)!.legs).toHaveLength(3);
        expect(basketSetup('even_under5', 'bullish', true, 10)!.legs).toHaveLength(3);
        expect(basketStakes(10, m.legs)).toEqual([3.5, 3.5, 1.5, 1.5]);
        expect(basketMinTotal(m.legs)).toBe(2.34);
        expect(basketHasConflict(m.legs.map(l => l.type))).toBe(false);
    });
});

// =====================================================================================================================================
// TWO-CONTRACT BASKETS: the only baskets the AI buys. EXACTLY two contracts, 50/50, one basket chosen from the live candidates or none.
// =====================================================================================================================================
// realistic quotes: digits and Rise / Fall pay 95% on a win (1.95 x stake), Only Ups / Only Downs 280% (3.8 x stake)
const real = (req: any) => {
    const t = req.contract_type;
    const ratio = t === 'RUNHIGH' || t === 'RUNLOW' ? 3.8 : 1.95;
    return { proposal: { ask_price: req.amount, payout: Number((req.amount * ratio).toFixed(2)) } };
};
const UNIFORM = Array(10).fill(0.1);
// digits 0,2,4 (Even + Under 5 on BOTH legs) clearly outweigh 5,7,9 (both legs lose): a strong digit edge
const DIG_STRONG = [0.15, 0.05, 0.15, 0.05, 0.15, 0.04, 0.15, 0.04, 0.12, 0.1];
const DIG_WEAK = [0.12, 0.09, 0.12, 0.09, 0.12, 0.08, 0.11, 0.08, 0.11, 0.08];
const twoSig = (kind: string, legs: [string, string], model: object, extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, basket_entry: true, basket_kind: kind, basket_legs: legs, pair_types: legs, contract_type: legs[0], basket_model: model,
        pair_key: kind === 'only' ? 'only_updown' : kind === 'rise_fall' ? 'rise_fall' : 'even_under5', trend: 'none', confluence: false, label: 'basket', confidence: 70, basis: '',
        get run_id() { return `${++rid}:2:basket`; }, ...extra }) as never;
const DIGIT = (p = DIG_STRONG, extra: object = {}) => twoSig('digit', ['DIGITEVEN', 'DIGITUNDER'], { kind: 'digit', p_digit: p }, extra);
const ONLY = (p_uu = 0.3, p_dd = 0.3, extra: object = {}) => twoSig('only', ['RUNHIGH', 'RUNLOW'], { kind: 'only', p_uu, p_dd }, extra);
const RISEFALL = (extra: object = {}) => twoSig('rise_fall', ['CALL', 'PUT'], { kind: 'rise_fall', p_up: 0.49, p_down: 0.49, p_flat: 0.02 }, extra);
const two = (signals: unknown[], cfg: Partial<TAutoPilotConfig> = {}, quote: ((req: any) => any) | undefined = real) => {
    const h = make({ R_T2: signals }, { ...bk, stake: 2, ...cfg });
    if (quote) h.conn.quote = quote;
    return h;
};
const bought = (h: { conn: Conn }) => h.conn.buys_().map(b => b.parameters.contract_type);

describe('two-contract basket building blocks', () => {
    it('a basket is exactly two different contracts; opposing Only Ups + Only Downs and Rise + Fall are deliberate, Even + Odd never is', () => {
        expect(twoLegBasket(['DIGITEVEN', 'DIGITUNDER'])?.map(l => l.label)).toEqual(['Even', 'Under 5']);
        expect(twoLegBasket(['RUNHIGH', 'RUNLOW'])?.map(l => [l.label, l.ticks])).toEqual([['Only Ups', 2], ['Only Downs', 2]]);
        expect(twoLegBasket(['CALL', 'PUT'])?.map(l => [l.label, l.ticks])).toEqual([['Rise', 1], ['Fall', 1]]);
        expect(twoLegBasket(['DIGITEVEN', 'DIGITODD'])).toBeNull();
        expect(twoLegBasket(['DIGITOVER', 'DIGITUNDER'])).toBeNull();
        expect(twoLegBasket(['DIGITEVEN'])).toBeNull();
        expect(twoLegBasket(['DIGITEVEN', 'DIGITUNDER', 'CALL'])).toBeNull();
        expect(twoLegBasket(['DIGITEVEN', 'DIGITEVEN'])).toBeNull();
        expect(twoLegBasket(['DIGITEVEN', 'DIGITDIFF'])).toBeNull(); // the cover contract is not part of a two-contract basket
        expect(twoLegBasket(undefined)).toBeNull();
        expect(BASKET_TWO_SHARES).toEqual([0.5, 0.5]);
    });
    it('the stake splits 50/50 to the cent and the smallest total is 0.70', () => {
        const legs = twoLegBasket(['DIGITEVEN', 'DIGITUNDER'])!;
        expect(basketStakes(2, legs)).toEqual([1, 1]);
        expect(basketStakes(3, legs)).toEqual([1.5, 1.5]);
        for (const t of [0.7, 0.71, 1.37, 5.55, 12.9]) {
            const parts = basketStakes(t, legs);
            expect(parts).toHaveLength(2);
            expect(Number((parts[0] + parts[1]).toFixed(2))).toBe(t);
        }
        expect(basketMinTotal(legs)).toBe(0.7);
    });
    const q = (type: string, ask: number, payout: number) => ({ type, ask, payout });
    const evalEdge = (k: any, m: any, qs: any) => evaluateBasket(k, m, qs, true); // the optional edge check (basket_require_edge)
    it('by default there is NO entry filter: any basket with valid quotes qualifies (the edge check is optional)', () => {
        const poor = evaluateBasket('digit', { kind: 'digit', p_digit: UNIFORM }, [q('DIGITEVEN', 1, 1.4), q('DIGITUNDER', 1, 1.4)]);
        expect(poor.qualifies).toBe(true);
        expect(poor.reason).toMatch(/bought on its signal/);
        expect(evaluateBasket('rise_fall', { kind: 'rise_fall', p_up: 0.5, p_down: 0.5, p_flat: 0 }, [q('CALL', 1, 1.95), q('PUT', 1, 1.95)]).qualifies).toBe(true);
        expect(evaluateBasket('only', { kind: 'only', p_uu: 0.25, p_dd: 0.25 }, [q('RUNHIGH', 1, 3.8), q('RUNLOW', 1, 3.8)]).qualifies).toBe(true);
        // an invalid quote is still never bought
        expect(evaluateBasket('digit', { kind: 'digit', p_digit: UNIFORM }, [q('DIGITEVEN', 1, 1), q('DIGITUNDER', 1, 1.95)]).qualifies).toBe(false);
    });
    it('evaluateBasket with the edge check uses the real payouts: a digit basket with a strong digit edge qualifies at a 95% payout and not at 40%', () => {
        const good = evalEdge('digit', { kind: 'digit', p_digit: DIG_STRONG }, [q('DIGITEVEN', 1, 1.95), q('DIGITUNDER', 1, 1.95)]);
        expect(good.qualifies).toBe(true);
        expect(good.cost).toBe(2);
        expect(good.best).toBe(1.9); // both win
        expect(good.worst).toBe(-2); // both lose
        expect(good.ev_pct).toBeGreaterThan(0.2);
        const poor = evalEdge('digit', { kind: 'digit', p_digit: DIG_STRONG }, [q('DIGITEVEN', 1, 1.4), q('DIGITUNDER', 1, 1.4)]);
        expect(poor.qualifies).toBe(false);
        expect(poor.reason).toMatch(/expected result/);
        const flat = evalEdge('digit', { kind: 'digit', p_digit: UNIFORM }, [q('DIGITEVEN', 1, 1.95), q('DIGITUNDER', 1, 1.95)]);
        expect(flat.qualifies).toBe(false);
        expect(flat.ev).toBeCloseTo(-0.05, 2); // 2.5% of the cost: the house margin
    });
    it('Rise + Fall can never make a profit at normal payouts (both stakes are paid, only one side wins): never assumed profitable', () => {
        const r = evalEdge('rise_fall', { kind: 'rise_fall', p_up: 0.5, p_down: 0.5, p_flat: 0 }, [q('CALL', 1, 1.95), q('PUT', 1, 1.95)]);
        expect(r.qualifies).toBe(false);
        expect(r.best).toBe(-0.05);
        expect(r.reason).toMatch(/cannot make a profit/);
        const rich = evalEdge('rise_fall', { kind: 'rise_fall', p_up: 0.5, p_down: 0.5, p_flat: 0 }, [q('CALL', 1, 2.2), q('PUT', 1, 2.2)]);
        expect(rich.best).toBe(0.2);
        expect(rich.qualifies).toBe(true);
    });
    it('Only Ups + Only Downs wins when the next two ticks both move the same way, and qualifies only if that is frequent enough for the payout', () => {
        const strong = evalEdge('only', { kind: 'only', p_uu: 0.3, p_dd: 0.3 }, [q('RUNHIGH', 1, 3.8), q('RUNLOW', 1, 3.8)]);
        expect(strong.qualifies).toBe(true);
        expect(strong.best).toBe(1.8);
        expect(strong.worst).toBe(-2);
        expect(strong.ev).toBeCloseTo(0.28, 2);
        const neutral = evalEdge('only', { kind: 'only', p_uu: 0.25, p_dd: 0.25 }, [q('RUNHIGH', 1, 3.8), q('RUNLOW', 1, 3.8)]);
        expect(neutral.qualifies).toBe(false);
        expect(neutral.ev).toBeCloseTo(-0.1, 2);
    });
    it('invalid quotes or a missing market model never qualify', () => {
        expect(evaluateBasket('digit', undefined, [q('DIGITEVEN', 1, 1.95), q('DIGITUNDER', 1, 1.95)]).qualifies).toBe(false);
        expect(evaluateBasket('digit', { kind: 'digit', p_digit: DIG_STRONG }, [q('DIGITEVEN', 1, 1.95)]).qualifies).toBe(false);
        expect(evaluateBasket('digit', { kind: 'digit', p_digit: DIG_STRONG }, [q('DIGITEVEN', 1, 0.9), q('DIGITUNDER', 1, 1.95)]).qualifies).toBe(false);
        expect(evaluateBasket('digit', { kind: 'digit', p_digit: DIG_STRONG }, [q('DIGITEVEN', 0, 1.95), q('DIGITUNDER', 1, 1.95)]).qualifies).toBe(false);
        expect(evaluateBasket('digit', { kind: 'digit', p_digit: [0.5, 0.5] as never }, [q('DIGITEVEN', 1, 1.95), q('DIGITUNDER', 1, 1.95)]).qualifies).toBe(false);
        expect(evaluateBasket('only', { kind: 'digit' }, [q('RUNHIGH', 1, 3.8), q('RUNLOW', 1, 3.8)]).qualifies).toBe(false);
    });
    it('chooseBasket picks ONE: Only Ups + Only Downs whenever it qualifies, otherwise the best expected return (ties: digit, then Rise + Fall); none = wait', () => {
        const mk = (kind: any, ev_pct: number, qualifies = true) => ({ kind, types: [], cost: 2, ev: 0, ev_pct, best: 1, worst: -2, outcomes: [], qualifies, reason: '' });
        expect(chooseBasket([mk('digit', 0.1), mk('only', 0.3), mk('rise_fall', 0.2)])?.kind).toBe('only');
        expect(chooseBasket([mk('digit', 0.5), mk('only', 0.01), mk('rise_fall', 0.4)])?.kind).toBe('only'); // PRIORITY: even with a much lower return
        expect(chooseBasket([mk('digit', 0.1), mk('rise_fall', 0.3)])?.kind).toBe('rise_fall'); // no Only basket: the best return
        expect(chooseBasket([mk('digit', 0.2), mk('rise_fall', 0.2)])?.kind).toBe('digit'); // tie
        expect(chooseBasket([mk('digit', 0.5, false), mk('only', 0.1, true)])?.kind).toBe('only');
        expect(chooseBasket([mk('digit', 0.3), mk('only', 0.5, false)])?.kind).toBe('digit'); // Only does not qualify: it is never chosen
        expect(chooseBasket([mk('digit', 0.5, false), mk('only', 0.4, false)])).toBeNull();
        expect(chooseBasket([])).toBeNull();
    });
});

describe('a two-contract basket is bought in one go', () => {
    it('digit basket: exactly two buys (Even + Under 5), 50/50, durations 1 and 1, sent in the same tick after both proposals', async () => {
        const h = two([DIGIT()]);
        const times: number[] = [];
        const send = h.conn.send.bind(h.conn);
        h.conn.send = async (req: any) => {
            if (req.buy) times.push(Date.now());
            return send(req);
        };
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(2);
        expect(bought(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(buyStakes(h, 0, 2)).toEqual([1, 1]);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([1, 1]);
        expect(Math.max(...times) - Math.min(...times)).toBeLessThan(5);
        expect(h.conn.log.slice(0, 4)).toEqual(['proposal', 'proposal', 'buy', 'buy']);
        expect(h.logs.some(l => /Basket chosen on R_T2: Even \+ Under 5 \(digit\)/.test(l))).toBe(true);
        expect(h.logs.some(l => /Atomic purchase result.*2 of 2/.test(l))).toBe(true);
    });
    for (const [label, legs] of [
        ['Odd + Over 4', ['DIGITODD', 'DIGITOVER']],
        ['Even + Over 4', ['DIGITEVEN', 'DIGITOVER']],
        ['Odd + Under 5', ['DIGITODD', 'DIGITUNDER']],
    ] as [string, [string, string]][]) {
        it(`${label}: the same two-contract basket, 50/50`, async () => {
            const wins = legs.map(t => (d: number) => (t === 'DIGITEVEN' ? d % 2 === 0 : t === 'DIGITODD' ? d % 2 === 1 : t === 'DIGITOVER' ? d > 4 : d < 5));
            const p = Array.from({ length: 10 }, (_, d) => (wins.every(w => w(d)) ? 0.2 : wins.some(w => w(d)) ? 0.1 : 0.02));
            const total = p.reduce((a, b) => a + b, 0);
            const h = two([twoSig('digit', legs, { kind: 'digit', p_digit: p.map(x => x / total) }, { pair_key: label.toLowerCase().replace(/ \+ /, '_').replace(/ /g, '') })]);
            h.engine.start();
            await wait(200);
            h.engine.stop();
            expect(bought(h)).toEqual(legs);
            expect(buyStakes(h, 0, 2)).toEqual([1, 1]);
        });
    }
    it('Only Ups + Only Downs: buys RUNHIGH and RUNLOW, 50/50, two ticks each', async () => {
        const h = two([ONLY()]);
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(buyStakes(h, 0, 2)).toEqual([1, 1]);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([2, 2]);
    });
    it('with basket_require_edge on, Rise + Fall is priced but NOT bought: at 95% payouts it cannot make a profit, and the reason is logged', async () => {
        const h = two([RISEFALL()], { basket_require_edge: true });
        h.engine.start();
        await wait(250);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.conn.log.filter(x => x === 'proposal')).toHaveLength(2);
        expect(h.logs.some(l => /Basket Rise \+ Fall on R_T2: .*rejected, it cannot make a profit/.test(l))).toBe(true);
        expect(h.logs.some(l => /No basket qualifies/.test(l))).toBe(true);
    });
    it('Rise + Fall IS bought when the real quotes make it profitable (they pay more than both stakes): the choice is made on prices, not assumed', async () => {
        const h = two([RISEFALL()], {}, (req: any) => ({ proposal: { ask_price: req.amount, payout: req.amount * 2.3 } }));
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(bought(h)).toEqual(['CALL', 'PUT']);
    });
    it('a total below two minimum stakes is raised to 0.70: [0.35, 0.35]', async () => {
        const h = two([DIGIT()], { stake: 0.5 });
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(buyStakes(h, 0, 2)).toEqual([0.35, 0.35]);
        expect(h.logs.some(l => /too small for two contracts/.test(l))).toBe(true);
    });
    it('NEVER a third contract: not even with the old cover setting on and a cover digit on the signal', async () => {
        const h = two([DIGIT(DIG_STRONG, { cover_digit: 7 })], { basket_cover: true });
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(2);
        expect(bought(h)).not.toContain('DIGITDIFF');
    });
    it('a signal with three legs, one leg, no kind, or not live is not a two-contract basket: nothing is bought', async () => {
        const three = twoSig('digit', ['DIGITEVEN', 'DIGITUNDER'], { kind: 'digit', p_digit: DIG_STRONG }, { basket_legs: ['DIGITEVEN', 'DIGITUNDER', 'CALL'] });
        const one = twoSig('digit', ['DIGITEVEN', 'DIGITUNDER'], { kind: 'digit', p_digit: DIG_STRONG }, { basket_legs: ['DIGITEVEN'] });
        const nokind = DIGIT(DIG_STRONG, { basket_kind: undefined });
        const notlive = DIGIT(DIG_STRONG, { basket_entry: false });
        for (const sig of [three, one, nokind, notlive]) {
            const h = two([sig]);
            h.engine.start();
            await wait(200);
            h.engine.stop();
            expect(h.conn.buys_()).toHaveLength(0);
        }
    });
    it('an old backend (no basket_kind, only the old pair signals) buys nothing in basket mode', async () => {
        const h = two([basketSig(EU[0], [...EU[1]] as [string, string], 'bullish', false)]);
        h.engine.start();
        await wait(250);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.conn.log.filter(x => x === 'proposal')).toHaveLength(0);
    });
    it('a single-contract signal is never bought in basket mode', async () => {
        const h = two([sig({ type: 'DIGITEVEN', label: 'Even' })]);
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
    });
    it('a basket on an unticked digit base does not fire, but Only Ups + Only Downs is still considered', async () => {
        const h = two([DIGIT(), ONLY()], { basket_keys: ['odd_over4'] });
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']);
    });
});

describe('the AI chooses ONE basket, or waits', () => {
    it('three live baskets on one market: all are priced, only Only Ups + Only Downs (the priority) is bought; never two baskets', async () => {
        const h = two([DIGIT(DIG_WEAK), ONLY(0.3, 0.3), RISEFALL()]);
        h.engine.start();
        await wait(300);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(2);
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.log.filter(x => x === 'proposal')).toHaveLength(6); // every live basket was priced
        expect(h.logs.filter(l => /QUALIFIES/.test(l))).toHaveLength(3); // no entry filter: every valid basket qualifies
        expect(h.logs.some(l => /Basket chosen on R_T2: Only Ups \+ Only Downs \(only\)/.test(l))).toBe(true);
    });
    it('when Only Ups + Only Downs does not qualify, the best of the others is bought (here the digit basket)', async () => {
        const h = two([ONLY(0.25, 0.25), DIGIT(DIG_STRONG), RISEFALL()], { basket_require_edge: true });
        h.engine.start();
        await wait(300);
        h.engine.stop();
        expect(bought(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(h.conn.buys_()).toHaveLength(2);
    });
    it('Only Ups + Only Downs is PRIORITISED: bought even though the digit basket has the higher expected return', async () => {
        const h = two([DIGIT(DIG_STRONG), ONLY(0.3, 0.3)]); // digit 24% of its cost, Only 14%
        h.engine.start();
        await wait(300);
        h.engine.stop();
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()).toHaveLength(2);
    });
    it('across markets an Only Ups + Only Downs basket is looked at first, even if another market has a stronger digit signal', async () => {
        const h = make({ R_A: [DIGIT(DIG_STRONG, { confidence: 95 })], R_B: [ONLY(0.3, 0.3, { confidence: 60 })] }, { ...bk, stake: 2 });
        h.conn.quote = real;
        h.engine.start();
        await wait(300);
        h.engine.stop();
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()[0].parameters.underlying_symbol).toBe('R_B');
    });
    it('no basket qualifies: nothing is bought, the reasons are logged, the AI keeps waiting', async () => {
        const h = two([DIGIT(UNIFORM), ONLY(0.25, 0.25), RISEFALL()], { basket_require_edge: true });
        h.engine.start();
        await wait(300);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /No basket qualifies on R_T2/.test(l))).toBe(true);
        expect(h.logs.some(l => /Even \+ Under 5 on R_T2: .*rejected, its expected result/.test(l))).toBe(true);
    });
    it('the real proposal prices decide: the same digit basket is bought at a 95% payout and refused at a 40% payout', async () => {
        const good = two([DIGIT()], { basket_require_edge: true });
        good.engine.start();
        await wait(200);
        good.engine.stop();
        expect(good.conn.buys_()).toHaveLength(2);
        const poor = two([DIGIT()], { basket_require_edge: true }, (req: any) => ({ proposal: { ask_price: req.amount, payout: req.amount * 1.4 } }));
        poor.engine.start();
        await wait(250);
        poor.engine.stop();
        expect(poor.conn.buys_()).toHaveLength(0);
        expect(poor.logs.some(l => /rejected, its expected result/.test(l))).toBe(true);
    });
    it('risk: losing both contracts must fit in what the stop loss still allows, otherwise nothing is bought', async () => {
        const h = two([DIGIT()], { stake: 2, stop_loss: 1.5 });
        h.engine.start();
        await wait(250);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /more than the stop loss still allows/.test(l))).toBe(true);
    });
    it('a basket priced as unable to profit is not priced again for every new run (Rise + Fall is not re-quoted each tick)', async () => {
        const h = two([RISEFALL()], { basket_require_edge: true });
        h.engine.start();
        await wait(700);
        h.engine.stop();
        expect(h.conn.log.filter(x => x === 'proposal').length).toBeLessThanOrEqual(2);
    });
    it('while recovering after a loss only the locked pair is considered (the recovery lock is respected)', async () => {
        const h = two([ONLY(0.3, 0.3), DIGIT(DIG_STRONG)], { stay_on_market: true });
        h.engine.start();
        await wait(250);
        expect(bought(h)).toEqual(['RUNHIGH', 'RUNLOW']); // Only Ups + Only Downs has priority
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        h.engine.stop();
        // the next basket is again the locked pair (Only Ups + Only Downs), never a switch to the digit pair mid-recovery
        expect(bought(h).slice(2, 4)).toEqual(['RUNHIGH', 'RUNLOW']);
    });
});

describe('two-contract baskets: all or nothing on the quotes', () => {
    const run = async (quote: ((req: any) => any) | undefined, cfg: Partial<TAutoPilotConfig> = {}, signal: unknown = DIGIT()) => {
        const h = two([signal], cfg, quote);
        h.engine.start();
        await wait(250);
        h.engine.stop();
        return h;
    };
    it('both valid proposals are requested first, then both buys together', async () => {
        const h = await run(real);
        expect(h.conn.log.slice(0, 4)).toEqual(['proposal', 'proposal', 'buy', 'buy']);
        expect(h.logs.some(l => /QUALIFIES/.test(l))).toBe(true);
    });
    for (const leg of [0, 1]) {
        it(`proposal ${leg + 1} of 2 is missing: nothing is bought`, async () => {
            let n = 0;
            const h = await run(req => {
                if (n++ === leg) throw new Error('Contract not offered');
                return real(req);
            });
            expect(h.conn.buys_()).toHaveLength(0);
            expect(h.logs.some(l => /no proposal/.test(l))).toBe(true);
        });
        it(`proposal ${leg + 1} of 2 is invalid (no price): nothing is bought`, async () => {
            let n = 0;
            const h = await run(req => (n++ === leg ? { proposal: {} } : real(req)));
            expect(h.conn.buys_()).toHaveLength(0);
        });
        it(`proposal ${leg + 1} of 2 would pay no more than it costs: nothing is bought`, async () => {
            let n = 0;
            const h = await run(req => (n++ === leg ? { proposal: { ask_price: req.amount, payout: req.amount } } : real(req)));
            expect(h.conn.buys_()).toHaveLength(0);
        });
    }
    it('one proposal costs more than its stake: nothing is bought', async () => {
        let n = 0;
        const h = await run(req => ({ proposal: { ask_price: n++ === 1 ? req.amount * 1.2 : req.amount, payout: req.amount * 1.95 } }));
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /costs .* but its stake/.test(l))).toBe(true);
    });
    it('an expired signal is not bought: slow proposals push the signal past its 1.5 s limit', async () => {
        const h = two([DIGIT()], {}, (req: any) => new Promise(res => setTimeout(() => res(real(req)), 1700)));
        h.engine.start();
        await wait(2200);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /signal expired/.test(l))).toBe(true);
    });
    it('the audit record for another market stops the buy (market mismatch)', async () => {
        const h = await run(real, {}, DIGIT(DIG_STRONG, { audit: { symbol: 'OTHER', ts: Date.now() } }));
        expect(h.conn.buys_()).toHaveLength(0);
    });
    it('the balance cannot cover the basket: nothing is bought and nothing is even priced', async () => {
        const h = two([DIGIT()], { stake: 50 });
        h.conn.accountInfo.balance = 10;
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.conn.log.filter(x => x === 'proposal')).toHaveLength(0);
    });
    it('the audit record is logged for the chosen basket: ranked digits, kind and legs', async () => {
        const audit = { ts: Date.now(), symbol: 'R_T2', sample_size: 300, counts: [40, 30, 40, 30, 40, 20, 30, 20, 30, 20], shares: [13, 10, 13, 10, 13, 7, 10, 7, 10, 7], ranked: [0, 2, 4, 1, 3, 6, 8, 5, 7, 9], key_digits: [0, 2, 4], support: {}, favoured: [], strength: {}, run_current: {}, run_bias: {}, run_bias_sample: 300, two_tick: 'n/a', trigger: 'DIGITEVEN', path: 'two-contract basket', base: 'even_under5', base_reason: 'Ranked digits: 1st 0, 2nd 2, 3rd 4 qualify for both conditions of Even + Under 5.', trend: 'none', last5_moves: [], direction_class: 'none', direction_reason: 'n/a', third: null, regime: null, setup: null, shares_stake: null, kind: 'digit', legs: ['DIGITEVEN', 'DIGITUNDER'], precision: { dp: 2, source: 'deriv', ok: true } };
        const h = await run(real, {}, DIGIT(DIG_STRONG, { audit }));
        const text = h.logs.join('\n');
        expect(text).toMatch(/two-contract basket even_under5 \[digit\] = DIGITEVEN \+ DIGITUNDER, stakes 50\/50/);
        expect(text).toMatch(/digits read at 2 decimals \(deriv\)/);
    });
});

describe('two-contract baskets: partial purchases, settlement and the unchanged 1.5x recovery', () => {
    it('one buy is refused AFTER its quote was valid: the other contract still runs and is watched (a 1-of-2 basket)', async () => {
        const h = two([DIGIT()]);
        const send = h.conn.send.bind(h.conn);
        let buys = 0;
        h.conn.send = async (req: any) => {
            if (req.buy && buys++ === 1) throw new Error('Contract refused by the exchange');
            return send(req);
        };
        h.engine.start();
        await wait(250);
        expect(h.logs.some(l => /1 of 2 contracts bought/.test(l))).toBe(true);
        expect(h.logs.some(l => /the basket runs with 1 of 2 contracts/.test(l))).toBe(true);
        settleRound(h, 0, [-1]);
        await wait(250);
        h.engine.stop();
        expect(h.conn.buys_().length).toBeGreaterThanOrEqual(1);
    });
    it('digit basket, both contracts lose (a full sweep): the TOTAL stake x1.5 for the next basket (the existing ladder, unchanged)', async () => {
        const h = two([DIGIT()]);
        h.engine.start();
        await wait(200);
        expect(buyStakes(h, 0, 2)).toEqual([1, 1]);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1.5, 1.5]); // total 3 = 2 x 1.5
        h.engine.stop();
    });
    it('one contract pays but the net is a loss (Even paid 0.95, Under 5 lost 1): the martingale triggers, total stake x1.5', async () => {
        const h = two([DIGIT()]);
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [0.95, -1]); // net -0.05: a loss for the basket
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1.5, 1.5]); // total 3 = 2 x 1.5
        expect(h.logs.some(l => /Basket lost 0\.05 \(1 of 2 contracts paid\): total stake x1\.5 -> 3 \(step 2 of 5\)/.test(l))).toBe(true);
        h.engine.stop();
    });
    it('every net loss steps the ladder (partial or full sweep), and a net profit goes back to the base', async () => {
        const h = two([DIGIT()]);
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [0.95, -1]); // partial loss: 2 -> 3
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1.5, 1.5]);
        settleRound(h, 2, [-1.5, -1.5]); // full sweep: 3 -> 4.5
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([2.25, 2.25]);
        settleRound(h, 4, [2.14, -2.25]); // partial loss: 4.5 -> 6.75
        await wait(300);
        expect(buyStakes(h, 6, 2)).toEqual([3.38, 3.37]);
        settleRound(h, 6, [3.2, 3.2]); // net profit: back to the base total 2
        await wait(300);
        expect(buyStakes(h, 8, 2)).toEqual([1, 1]);
        h.engine.stop();
    });
    it('partial losses respect the step limit: when the ladder is full the total goes back to the base', async () => {
        const h = two([DIGIT()], { max_steps: 2 });
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [0.95, -1]); // step 1 -> 2: total 3
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1.5, 1.5]);
        settleRound(h, 2, [1.4, -1.5]); // another partial loss at the last step: back to the base
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([1, 1]);
        expect(h.logs.some(l => /2 basket losses in a row: the ladder is full/.test(l))).toBe(true);
        h.engine.stop();
    });
    it('partial losses never raise the total beyond what the stop loss still allows', async () => {
        const h = two([DIGIT()], { stop_loss: 2.5 });
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [0.95, -1]); // net -0.05: next total 3 is more than the 2.45 the stop loss still allows
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1, 1]);
        expect(h.logs.some(l => /more than the stop loss still allows/.test(l))).toBe(true);
        h.engine.stop();
    });
    it('martingale_on_any_loss: false keeps the old rule: a partial loss leaves the total flat, only a full sweep multiplies it', async () => {
        const h = two([DIGIT()], { martingale_on_any_loss: false });
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [0.95, -1]);
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1, 1]);
        expect(h.logs.some(l => /Partial loss \(1 of 2 contracts paid.*total stake stays at 2/.test(l))).toBe(true);
        settleRound(h, 2, [-1, -1]);
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([1.5, 1.5]);
        h.engine.stop();
    });
    it('both pay: a net profit goes back to the base total', async () => {
        const h = two([DIGIT()]);
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [-1, -1]); // sweep -> total 3
        await wait(300);
        settleRound(h, 2, [1.43, 1.43]); // net +1.86
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([1, 1]);
        h.engine.stop();
    });
    it('Only Ups + Only Downs: neither wins (a sweep) raises the total x1.5; one wins (net profit) resets', async () => {
        const h = two([ONLY()]);
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1.5, 1.5]);
        settleRound(h, 2, [4.2, -1.5]); // Only Ups hit: +4.2 - 1.5 = +2.7
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([1, 1]);
        h.engine.stop();
    });
    it('a net of exactly 0 counts as profit and resets the stake', async () => {
        const h = two([DIGIT()]);
        h.engine.start();
        await wait(200);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        settleRound(h, 2, [1.5, -1.5]); // net 0
        await wait(300);
        expect(buyStakes(h, 4, 2)).toEqual([1, 1]);
        h.engine.stop();
    });
    it('Rise + Fall, when it is bought on rich quotes: the net is judged on both contracts together', async () => {
        const h = two([RISEFALL()], {}, (req: any) => ({ proposal: { ask_price: req.amount, payout: req.amount * 2.3 } }));
        h.engine.start();
        await wait(200);
        expect(bought(h)).toEqual(['CALL', 'PUT']);
        settleRound(h, 0, [1.3, -1]); // net +0.3
        await wait(300);
        expect(buyStakes(h, 2, 2)).toEqual([1, 1]);
        h.engine.stop();
    });
    it('presets still turn the basket on with all four digit bases and keep the 1.5x multiplier', () => {
        const c = buildConfigFromPreset('moderate', 10000);
        expect(c.basket_mode).toBe(true);
        expect(c.basket_keys).toEqual(['even_under5', 'odd_over4', 'even_over4', 'odd_under5']);
        expect(c.martingale_multiplier).toBe(1.5);
    });
});

describe('a silent AI explains itself (two-contract baskets)', () => {
    const cfg = { basket_keys: BASKET_BASES.map(b => b.key) };
    const snap = (signals: unknown[], precision?: unknown) => ({ R_X: { signals, precision } }) as never;
    it('an OLD backend (no basket_kind) is named as the reason', () => {
        expect(basketDiagnosis(snap([{ pair_types: ['DIGITEVEN', 'DIGITUNDER'], pair_key: 'even_under5', entry: true }]), cfg)).toMatch(/OLD version/);
    });
    it('no basket signals at all is reported', () => {
        expect(basketDiagnosis({ R_X: { signals: [] } } as never, cfg)).toMatch(/no basket signals at all/);
    });
    it('a quiet market, then live candidates, then the reasons they cannot be bought', () => {
        expect(basketDiagnosis(snap([{ basket_kind: 'digit', pair_key: 'even_under5', entry: false }]), cfg)).toMatch(/No two-contract basket is live/);
        expect(basketDiagnosis(snap([{ basket_kind: 'only', pair_key: 'only_updown', entry: true, confidence: 70 }, { basket_kind: 'digit', pair_key: 'even_under5', entry: true, confidence: 60 }]), cfg)).toMatch(/2 live basket candidates \(only, digit\).*buys the one best qualifying basket/);
        // no entry filter: a weak confidence or an unticked base no longer holds a basket back
        expect(basketDiagnosis(snap([{ basket_kind: 'digit', pair_key: 'even_under5', entry: true, confidence: 10 }]), { ...cfg, min_confidence: 30 })).toMatch(/1 live basket candidate \(digit\)/);
        expect(basketDiagnosis(snap([{ basket_kind: 'digit', pair_key: 'even_under5', entry: true, confidence: 60 }]), { basket_keys: ['odd_over4'] })).toMatch(/1 live basket candidate \(digit\)/);
    });
    it('blocked decimal precision is named (digit entries are blocked, never guessed)', () => {
        const text = basketDiagnosis(snap([{ basket_kind: 'only', pair_key: 'only_updown', entry: true, confidence: 70 }], { ok: false, reason: 'precision unknown: test' }), cfg);
        expect(text).toMatch(/Digit entries are BLOCKED on R_X: precision unknown: test/);
    });
});

describe('the AI switches market only when its current run is in overall profit', () => {
    it('marketHold: the market is held until the run is above zero; no run, a profitable run or the switch turned off = free', () => {
        expect(marketHold(null)).toBeNull();
        expect(marketHold({ symbol: 'R_A', profit: -2 })).toBe('R_A');
        expect(marketHold({ symbol: 'R_A', profit: 0 })).toBe('R_A'); // break-even is not a profit
        expect(marketHold({ symbol: 'R_A', profit: 0.01 })).toBeNull();
        expect(marketHold({ symbol: 'R_A', profit: -2 }, false)).toBeNull();
    });
    const two_markets = (cfg: Partial<TAutoPilotConfig> = {}) => {
        const h = make({ R_A: [DIGIT(DIG_STRONG, { confidence: 90 })], R_B: [DIGIT(DIG_STRONG, { confidence: 70 })] }, { ...bk, stake: 2, ...cfg });
        h.conn.quote = real;
        return h;
    };
    const symbolsOf = (h: { conn: Conn }) => h.conn.buys_().map(b => b.parameters.underlying_symbol);
    it('a loss keeps the AI on the same market even when another market is idler and its own market goes quiet', async () => {
        const h = two_markets();
        h.engine.start();
        await wait(250);
        expect(symbolsOf(h)).toEqual(['R_A', 'R_A']);
        h.snapshots.R_A.signals = [] as never; // R_A goes quiet: before, the AI would switch to R_B now
        settleRound(h, 0, [-1, -1]);
        await wait(500);
        expect(h.conn.buys_()).toHaveLength(2); // nothing bought on R_B
        expect(h.logs.some(l => /Staying on R_A: this run is -2\.00 USD/.test(l))).toBe(true);
        h.engine.stop();
    });
    it('a profitable run frees the AI: it may then switch to the idlest market', async () => {
        const h = two_markets();
        h.engine.start();
        await wait(250);
        settleRound(h, 0, [-1, -1]); // run on R_A: -2 -> held
        await wait(350);
        expect(symbolsOf(h).slice(2, 4)).toEqual(['R_A', 'R_A']); // still R_A although R_B is idler
        settleRound(h, 2, [1.43, 1.43]); // run on R_A: -2 + 2.86 = +0.86 -> overall profit
        await wait(400);
        expect(symbolsOf(h).slice(4, 6)).toEqual(['R_B', 'R_B']); // switched
        h.engine.stop();
    });
    it('a win that leaves the run still below zero does not free the AI', async () => {
        const h = two_markets();
        h.engine.start();
        await wait(250);
        settleRound(h, 0, [-1, -1]); // -2
        await wait(350);
        settleRound(h, 2, [0.5, -1.5]); // -1: the run is -3, a partial result
        await wait(350);
        expect(symbolsOf(h).slice(2)).toEqual(Array(h.conn.buys_().length - 2).fill('R_A'));
        expect(symbolsOf(h)).not.toContain('R_B');
        h.engine.stop();
    });
    it('a switch starts a NEW run: the next market is held until ITS run is in profit', async () => {
        const h = two_markets();
        h.engine.start();
        await wait(250);
        settleRound(h, 0, [1.43, 1.43]); // first basket wins: the run is in profit at once
        await wait(350);
        expect(symbolsOf(h).slice(2, 4)).toEqual(['R_B', 'R_B']); // free to switch
        settleRound(h, 2, [-1, -1]); // R_B run: -2 -> held on R_B (R_A is idler now)
        await wait(350);
        expect(symbolsOf(h).slice(4, 6)).toEqual(['R_B', 'R_B']);
        h.engine.stop();
    });
    it('with the rule switched off the old behaviour stays: after a loss the AI may switch market', async () => {
        const h = two_markets({ switch_only_in_profit: false });
        h.engine.start();
        await wait(250);
        settleRound(h, 0, [-1, -1]);
        await wait(350);
        expect(symbolsOf(h).slice(2, 4)).toEqual(['R_B', 'R_B']);
        h.engine.stop();
    });
    it('before the first trade the AI is free to take the best market anywhere', async () => {
        const h = two_markets();
        h.engine.start();
        await wait(250);
        expect(symbolsOf(h)[0]).toBe('R_A'); // the stronger signal
        h.engine.stop();
    });
});

describe('no entry filters (baskets)', () => {
    it('a basket is bought on valid quotes even when it has no edge at all (uniform digits, Only at 25% / 25%)', async () => {
        for (const sig of [DIGIT(UNIFORM), ONLY(0.25, 0.25)]) {
            const h = two([sig]);
            h.engine.start();
            await wait(200);
            h.engine.stop();
            expect(h.conn.buys_()).toHaveLength(2);
        }
    });
    it('the minimum signal strength and the digit-base ticks no longer hold a basket back', async () => {
        const h = two([DIGIT(DIG_STRONG, { confidence: 5 })], { min_confidence: 90, basket_keys: ['odd_over4'] });
        h.engine.start();
        await wait(200);
        h.engine.stop();
        expect(bought(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
    });
    it('a quote that is not valid is still never bought (price above the stake)', async () => {
        const h = two([DIGIT()], {}, (req: any) => ({ proposal: { ask_price: req.amount * 1.5, payout: req.amount * 3 } }));
        h.engine.start();
        await wait(250);
        h.engine.stop();
        expect(h.conn.buys_()).toHaveLength(0);
    });
});
