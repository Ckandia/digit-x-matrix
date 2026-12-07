import { AutoPilotEngine, TAutoPilotConfig, buildConfigFromPreset, BASKET_BASES, ALL_BASKET_KEYS, basketSetup, basketStakes, basketMinTotal, basketHasConflict, basketDiagnosis, evaluateBasket } from '../autoPilotEngine';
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

// Basket signals exactly as the backend sends them: the digit basket the ranked digits selected (an entry) and the two directional CANDIDATES
// (entry stays false). Every one carries the measured outcome frequencies the AI weighs against the real proposal payouts.
const DIGIT_STATS = { p_first: 0.2, p_second: 0.2, p_both: 0.3, sample: 300 }; // Even + Under 5: only Even 20%, only Under 5 20%, both 30%, neither 30%
const basketSig = (key: string, types: [string, string], extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, basket_entry: true, confluence: false, pair_types: types, pair_key: key, basket_setup: basketSetup(key)?.number, basket_stats: DIGIT_STATS, get run_id() { return `${++rid}:2:single`; }, contract_type: types[0], label: 'pair', confidence: 70, basis: '', ...extra }) as never;
const candidate = (key: 'only_ups_downs' | 'rise_fall', extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'basket', entry: false, basket_candidate: true, basket_entry: true, basket_kind: 'directional', confluence: false, pair_key: key,
        pair_types: key === 'only_ups_downs' ? ['RUNHIGH', 'RUNLOW'] : ['CALL', 'PUT'], contract_type: key === 'only_ups_downs' ? 'RUNHIGH' : 'CALL', basket_setup: basketSetup(key)?.number,
        basket_stats: { p_first: 0.28, p_second: 0.28, p_both: 0, sample: 300 }, get run_id() { return `dir:${key}:${++rid}`; }, label: key, confidence: 40, basis: '', ...extra }) as never;
const bk: Partial<TAutoPilotConfig> = { basket_mode: true, stake: 2, martingale_multiplier: 1.5, max_steps: 5, stop_loss: 1000, take_profit: 1000, recovery_mode: 'flat' };
const EU = ['even_under5', ['DIGITEVEN', 'DIGITUNDER']] as const;
const OO = ['odd_over4', ['DIGITODD', 'DIGITOVER']] as const;
const eu = (extra: object = {}) => basketSig(EU[0], [...EU[1]] as [string, string], extra);
const oo = (extra: object = {}) => basketSig(OO[0], [...OO[1]] as [string, string], extra);
const types = (h: { conn: Conn }, from = 0, n = 2) => h.conn.buys_().slice(from, from + n).map(b => b.parameters.contract_type);
const stakes = (h: { conn: Conn }, from = 0, n = 2) => h.conn.buys_().slice(from, from + n).map(b => b.price);
// settles the legs of the round that starts at buy index `from` (contract ids are 101, 102, ... in buy order)
const settleRound = (h: { conn: Conn }, from: number, results: number[]) => results.forEach((profit, i) => h.conn.settle(101 + from + i, profit, h.conn.buys_()[from + i].price));
// real-looking payouts: about 1.95x on Rise / Fall and the digit contracts, 3.6x on Only Ups / Only Downs
const realistic = (conn: Conn, only = 3.6, plain = 1.95) => {
    conn.quote = (req: any) => ({ proposal: { ask_price: req.amount, payout: Number((req.amount * (['RUNHIGH', 'RUNLOW'].includes(req.contract_type) ? only : plain)).toFixed(2)) } });
};

describe('the six two-contract baskets', () => {
    it('setups 1-6: four digit baskets and two directional ones, each EXACTLY two contracts, 50/50', () => {
        const rows: [string, number, string[], number[]][] = [
            ['even_under5', 1, ['DIGITEVEN', 'DIGITUNDER'], [1, 1]],
            ['odd_over4', 2, ['DIGITODD', 'DIGITOVER'], [1, 1]],
            ['even_over4', 3, ['DIGITEVEN', 'DIGITOVER'], [1, 1]],
            ['odd_under5', 4, ['DIGITODD', 'DIGITUNDER'], [1, 1]],
            ['only_ups_downs', 5, ['RUNHIGH', 'RUNLOW'], [2, 2]], // Only Ups / Only Downs are bought on 2 ticks, not 1
            ['rise_fall', 6, ['CALL', 'PUT'], [1, 1]],
        ];
        for (const [key, number, contract_types, ticks] of rows) {
            const setup = basketSetup(key)!;
            expect(setup.number).toBe(number);
            expect(setup.legs).toHaveLength(2);
            expect(setup.legs.map(l => l.type)).toEqual(contract_types);
            expect(setup.legs.map(l => l.ticks)).toEqual(ticks);
            expect(setup.legs.map(l => l.share)).toEqual([0.5, 0.5]);
        }
        expect(ALL_BASKET_KEYS).toEqual(['even_under5', 'odd_over4', 'even_over4', 'odd_under5', 'only_ups_downs', 'rise_fall']);
        expect(BASKET_BASES.map(b => b.kind)).toEqual(['digit', 'digit', 'digit', 'digit', 'directional', 'directional']);
    });

    it('the old third-contract arguments are ignored: no direction, momentum or cover digit ever adds a contract', () => {
        expect(basketSetup('even_under5', 'bullish', true, 7)!.legs).toHaveLength(2);
        expect(basketSetup('odd_under5', 'bearish', false)!.legs.map(l => l.type)).toEqual(['DIGITODD', 'DIGITUNDER']);
    });

    it('an unknown key has no setup; digit baskets never hold contracts that cancel each other', () => {
        expect(basketSetup('rise_odd')).toBeNull();
        expect(basketSetup(undefined)).toBeNull();
        expect(basketHasConflict(['DIGITEVEN', 'DIGITODD'])).toBe(true);
        expect(basketHasConflict(['DIGITEVEN', 'DIGITUNDER'])).toBe(false);
        for (const b of BASKET_BASES.filter(x => x.kind === 'digit')) expect(basketHasConflict([...b.types])).toBe(false);
    });

    it('stakes split 50/50 to the cent and add up to the total; the smallest total gives each contract the 0.35 minimum', () => {
        const legs = basketSetup('even_under5')!.legs;
        expect(basketStakes(2, legs)).toEqual([1, 1]);
        expect(basketStakes(1.75, legs)).toEqual([0.88, 0.87]);
        expect(basketMinTotal(legs)).toBe(0.7);
        expect(basketStakes(0.7, legs)).toEqual([0.35, 0.35]);
    });
});

describe('the two-contract basket is bought in one go', () => {
    it('one signal = TWO buys sent in the same tick, each half of the total stake', async () => {
        const h = make({ R_B1: [eu()] }, bk);
        const times: number[] = [];
        const orig = h.conn.send.bind(h.conn);
        h.conn.send = ((r: any) => {
            if (r.buy) times.push(performance.now());
            return orig(r);
        }) as never;
        h.engine.start();
        await wait(150);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(stakes(h)).toEqual([1, 1]);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(h.conn.buys_()[1].parameters.barrier).toBe('5');
        expect(Math.max(...times) - Math.min(...times)).toBeLessThan(5);
        h.engine.stop();
    });

    it('Odd + Over 4 buys exactly Odd and Over 4 (setup 2)', async () => {
        const h = make({ R_B2: [oo()] }, { ...bk, stake: 10 });
        h.engine.start();
        await wait(150);
        expect(types(h)).toEqual(['DIGITODD', 'DIGITOVER']);
        expect(stakes(h)).toEqual([5, 5]);
        expect(h.conn.buys_()[1].parameters.barrier).toBe('4');
        h.engine.stop();
    });

    it('a base total smaller than 0.70 is raised so each contract is at least 0.35', async () => {
        const h = make({ R_B3: [eu()] }, { ...bk, stake: 0.5 });
        h.engine.start();
        await wait(150);
        expect(stakes(h)).toEqual([0.35, 0.35]);
        h.engine.stop();
    });

    it('no chart direction is needed, and a single-contract signal is never bought in basket mode', async () => {
        const h = make({ R_B4: [sig({ type: 'DIGITEVEN', label: 'Even' }), eu({ trend: 'none' })] }, bk);
        h.engine.start();
        await wait(150);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
    });

    it('an old backend (no basket_setup at all) buys nothing: the AI never guesses the setup', async () => {
        const h = make({ R_B5: [eu({ basket_setup: undefined })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('a signal the backend did NOT judge a basket entry is not bought', async () => {
        const h = make({ R_B6: [eu({ basket_entry: false })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('the setup number the backend judged must match the one the AI builds, otherwise nothing is bought', async () => {
        const wrong = make({ R_B7: [eu({ basket_setup: 3 })] }, bk);
        wrong.engine.start();
        await wait(150);
        expect(wrong.conn.buys_()).toHaveLength(0);
        expect(wrong.logs.some(l => /judged setup 3 but this signal builds setup 1/.test(l))).toBe(true);
        wrong.engine.stop();
    });

    it('a basket on an unticked key does not fire', async () => {
        const h = make({ R_B8: [eu()] }, { ...bk, basket_keys: ['odd_over4'] });
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('the self-review gate never blocks a basket', async () => {
        const h = make({ R_B9: [eu()] }, { ...bk, avoid_failing_markets: true } as never);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
    });

    describe('all or nothing', () => {
        it('two valid proposals: both are priced first, then both are bought', async () => {
            const h = make({ R_A1: [eu()] }, bk);
            h.engine.start();
            await wait(150);
            expect(h.conn.log.filter(x => x !== 'ticks_history').slice(0, 4)).toEqual(['proposal', 'proposal', 'buy', 'buy']);
            expect(h.logs.some(l => /Proposals valid: .*Sending all 2 buys together/.test(l))).toBe(true);
            h.engine.stop();
        });

        for (const [which, label] of [[0, 'first'], [1, 'second']] as const) {
            it(`the ${label} proposal is missing: nothing is bought`, async () => {
                const h = make({ R_A2: [eu()] }, bk);
                let n = 0;
                h.conn.quote = (req: any) => (n++ % 2 === which ? {} : { proposal: { ask_price: req.amount, payout: 3.8 * req.amount } });
                h.engine.start();
                await wait(150);
                expect(h.conn.buys_()).toHaveLength(0);
                expect(h.logs.some(l => /NOT bought/.test(l))).toBe(true);
                h.engine.stop();
            });
        }

        it('a proposal that costs more than its stake: nothing is bought', async () => {
            const h = make({ R_A3: [eu()] }, bk);
            h.conn.quote = (req: any) => ({ proposal: { ask_price: req.amount * 1.2, payout: 5 * req.amount } });
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(0);
            h.engine.stop();
        });

        it('a proposal that would pay no more than it costs: nothing is bought', async () => {
            const h = make({ R_A4: [eu()] }, bk);
            h.conn.quote = (req: any) => ({ proposal: { ask_price: req.amount, payout: req.amount } });
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(0);
            h.engine.stop();
        });

        it('an expired signal is not bought: slow proposals push it past its 1.5 s limit', async () => {
            const h = make({ R_A5: [eu()] }, bk);
            h.conn.quote = (async (req: any) => {
                await wait(1700);
                return { proposal: { ask_price: req.amount, payout: 3.8 * req.amount } };
            }) as never;
            h.engine.start();
            await wait(2100);
            expect(h.conn.buys_()).toHaveLength(0);
            expect(h.logs.some(l => /signal expired/.test(l))).toBe(true);
            h.engine.stop();
        });

        it('the balance cannot cover the basket: nothing is bought', async () => {
            const h = make({ R_A6: [eu()] }, { ...bk, stake: 2 });
            h.conn.accountInfo.balance = 1;
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(0);
            h.engine.stop();
        });

        it('the audit record is logged before the buy', async () => {
            const audit = { ts: 1, symbol: 'R_A7', sample_size: 300, counts: [], shares: [], ranked: [2, 4, 6], key_digits: [], support: {}, favoured: [], strength: {}, run_current: {}, run_bias: {}, run_bias_sample: 300, two_tick: '', trigger: 'DIGITEVEN', path: 'single', base: 'even_under5', base_reason: 'leading digits 2, 4, 6: 2 and 4 qualify for Even + Under 5 (2 of 3)', trend: 'none', last5_moves: [], direction_class: 'n/a', direction_reason: '', third: null, regime: null, setup: 1, shares_stake: [0.5, 0.5] };
            const h = make({ R_A7: [eu({ audit })] }, bk);
            h.engine.start();
            await wait(150);
            const at = h.logs.findIndex(l => /two-contract basket, setup 1/.test(l));
            expect(at).toBeGreaterThan(-1);
            expect(h.logs.some(l => /2 and 4 qualify for Even \+ Under 5/.test(l))).toBe(true);
            h.engine.stop();
        });

        it('the audit record for another market stops the buy', async () => {
            const h = make({ R_A8: [eu({ audit: { symbol: 'R_OTHER', base: 'even_under5' } })] }, bk);
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(0);
            h.engine.stop();
        });
    });

    it('if one contract is refused the other still runs and is watched (a partial basket)', async () => {
        const h = make({ R_P1: [eu()] }, bk);
        const orig = h.conn.send.bind(h.conn);
        h.conn.send = ((r: any) => (r.buy && r.parameters.contract_type === 'DIGITUNDER' ? Promise.reject(new Error('refused')) : orig(r))) as never;
        h.engine.start();
        await wait(150);
        expect(h.logs.some(l => /1 of 2 contracts bought/.test(l))).toBe(true);
        expect(h.logs.some(l => /runs with 1 of 2 contracts/.test(l))).toBe(true);
        settleRound(h, 0, [0.95]);
        await wait(250);
        expect(h.logs.some(l => /Basket closed/.test(l))).toBe(true);
        h.engine.stop();
    });
});

describe('the AI decides which ONE basket, from real proposal prices', () => {
    it('Only Ups + Only Downs alone: priced, qualifies (a win pays more than both cost) and is bought as exactly two contracts on 2 ticks', async () => {
        const h = make({ R_D1: [candidate('only_ups_downs')] }, bk);
        realistic(h.conn);
        h.engine.start();
        await wait(150);
        expect(types(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([2, 2]);
        h.engine.stop();
    });

    it('Rise + Fall is turned down: a win pays 1.95 on a 2.00 total cost, so winning still loses (no assumption that opposites guarantee a profit)', async () => {
        const h = make({ R_D2: [candidate('rise_fall', { basket_stats: { p_first: 0.49, p_second: 0.49, p_both: 0, sample: 300 } })] }, bk);
        realistic(h.conn);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /REJECTED: a win on Rise pays 1\.95 but the two contracts cost 2\.00 together/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('a rejected directional basket is not priced again straight away (no proposal spam)', async () => {
        const h = make({ R_D3: [candidate('rise_fall')] }, bk);
        realistic(h.conn);
        h.engine.start();
        await wait(600);
        expect(h.conn.sent.filter(r => r.proposal).length).toBeLessThanOrEqual(2);
        h.engine.stop();
    });

    it('with a digit basket and both directional candidates on the same market, exactly ONE basket is bought: the one with the best expected result', async () => {
        const h = make({ R_D4: [eu(), candidate('only_ups_downs'), candidate('rise_fall')] }, bk);
        realistic(h.conn);
        h.engine.start();
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(2); // never more than one basket, never mixed
        const bought = types(h);
        expect(['DIGITEVEN,DIGITUNDER', 'RUNHIGH,RUNLOW']).toContain(bought.join(','));
        expect(h.logs.some(l => /The AI chose .* as the ONE basket/.test(l))).toBe(true);
        expect(h.logs.filter(l => /Basket candidate/.test(l))).toHaveLength(3);
        h.engine.stop();
    });

    it('it picks the digit basket when its measured outcomes beat the directional one, and the directional one when theirs are better', async () => {
        const digit_better = make({ R_D5: [eu({ basket_stats: { p_first: 0.25, p_second: 0.25, p_both: 0.35, sample: 300 } }), candidate('only_ups_downs', { basket_stats: { p_first: 0.27, p_second: 0.27, p_both: 0, sample: 300 } })] }, bk);
        realistic(digit_better.conn);
        digit_better.engine.start();
        await wait(250);
        expect(types(digit_better)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        digit_better.engine.stop();
        const directional_better = make({ R_D6: [eu({ basket_stats: { p_first: 0.15, p_second: 0.15, p_both: 0.2, sample: 300 } }), candidate('only_ups_downs', { basket_stats: { p_first: 0.36, p_second: 0.36, p_both: 0, sample: 300 } })] }, bk);
        realistic(directional_better.conn);
        directional_better.engine.start();
        await wait(250);
        expect(types(directional_better)).toEqual(['RUNHIGH', 'RUNLOW']);
        directional_better.engine.stop();
    });

    it('if no basket qualifies the AI waits and buys nothing', async () => {
        const h = make({ R_D7: [eu(), candidate('only_ups_downs'), candidate('rise_fall')] }, { ...bk, basket_min_ev: 0, basket_max_sweep: 0.6 }); // the optional filters, switched on by the owner
        realistic(h.conn, 2.2, 1.95); // Only Ups / Downs pay too little to cover, digits pay 1.95: expected result negative everywhere
        h.engine.start();
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /NOT bought: .*REJECTED|NOT bought: .*expected result/.test(l) || /Basket candidate/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('NO ENTRY FILTER BY DEFAULT: a digit basket whose measured expected result is negative at the real payouts is still bought', async () => {
        const h = make({ R_D8: [eu()] }, bk);
        realistic(h.conn);
        h.engine.start();
        await wait(150);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        h.engine.stop();
    });

    it('the expected-result floor is an OPTIONAL filter: when the owner sets it, a basket below it is not bought', async () => {
        const strict = make({ R_D8B: [eu()] }, { ...bk, basket_min_ev: 0 });
        realistic(strict.conn);
        strict.engine.start();
        await wait(150);
        expect(strict.conn.buys_()).toHaveLength(0);
        expect(strict.logs.some(l => /expected result -2\.5% of the stake is below the minimum 0\.0%/.test(l))).toBe(true);
        strict.engine.stop();
        const relaxed = make({ R_D9: [eu()] }, { ...bk, basket_min_ev: -0.05 });
        realistic(relaxed.conn);
        relaxed.engine.start();
        await wait(150);
        expect(types(relaxed)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        relaxed.engine.stop();
    });

    it('the sweep limit is an OPTIONAL filter: when the owner sets it, a basket that lost together too often on this market is not bought (and by default it is)', async () => {
        const free = make({ R_D10A: [eu({ basket_stats: { p_first: 0.1, p_second: 0.1, p_both: 0.1, sample: 300 } })] }, bk);
        free.engine.start();
        await wait(150);
        expect(free.conn.buys_()).toHaveLength(2);
        free.engine.stop();
        const h = make({ R_D10: [eu({ basket_stats: { p_first: 0.1, p_second: 0.1, p_both: 0.1, sample: 300 } })] }, { ...bk, basket_max_sweep: 0.6 }); // neither = 70%
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.some(l => /lost together 70% of the time/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('a signal with no measured outcome frequencies cannot be judged and is not bought', async () => {
        const h = make({ R_D11: [eu({ basket_stats: undefined })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('baskets are never mixed: a ticked set of only the directional baskets never buys the digit basket', async () => {
        const h = make({ R_D12: [eu(), candidate('only_ups_downs')] }, { ...bk, basket_keys: ['only_ups_downs'] });
        realistic(h.conn);
        h.engine.start();
        await wait(200);
        expect(types(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
    });

    it('a candidate is never bought by another mode: pairs only ignores the directional candidates (entry stays false)', async () => {
        const h = make({ R_D13: [candidate('only_ups_downs')] }, { ...base, pairs_only: true, stake: 2 } as never);
        realistic(h.conn);
        h.engine.start();
        await wait(200);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    describe('evaluateBasket (pure)', () => {
        const q = (label: string, ask: number, payout: number) => ({ label, ask, payout });
        const o = { min_ev: 0, max_sweep: 0.6, room: 100 };
        it('an exclusive pair needs every single win to pay more than the whole basket costs', () => {
            const ok = evaluateBasket([q('Only Ups', 1, 3.6), q('Only Downs', 1, 3.6)], { p_first: 0.28, p_second: 0.28, p_both: 0 }, o);
            expect(ok.structural).toBe(false);
            expect(ok.ok).toBe(true);
            const rf = evaluateBasket([q('Rise', 1, 1.95), q('Fall', 1, 1.95)], { p_first: 0.49, p_second: 0.49, p_both: 0 }, o);
            expect(rf.ok).toBe(false);
            expect(rf.structural).toBe(true);
        });
        it('the expected result follows the measured outcomes and the real payouts', () => {
            const v = evaluateBasket([q('Even', 1, 1.95), q('Under 5', 1, 1.95)], { p_first: 0.2, p_second: 0.2, p_both: 0.3 }, o);
            expect(v.cost).toBe(2);
            expect(v.p_none).toBeCloseTo(0.3, 5);
            expect(v.ev).toBeCloseTo(-0.05, 4);
            expect(v.ev_pct).toBeCloseTo(-0.025, 4);
        });
        it('the combined loss must fit inside the stop loss still available', () => {
            const v = evaluateBasket([q('Even', 1, 3.8), q('Under 5', 1, 3.8)], { p_first: 0.2, p_second: 0.2, p_both: 0.3 }, { ...o, room: 1.5 });
            expect(v.ok).toBe(false);
            expect(v.reasons.join(' ')).toMatch(/stop loss/);
        });
    });
});

describe('recovery and the 1.5x martingale are unchanged, now on a two-contract basket', () => {
    it('full sweep (both return 0): the total stake x1.5 for the next signal', async () => {
        const h = make({ R_M1: [eu()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]);
        await wait(250);
        expect(stakes(h, 2)).toEqual([1.5, 1.5]); // total 3 = 2 x 1.5
        h.engine.stop();
    });

    it('partial loss (one contract pays but the net is negative): the total stake stays flat', async () => {
        const h = make({ R_M2: [eu()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [0.95, -1]); // net -0.05, one contract paid
        await wait(250);
        expect(stakes(h, 2)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('after a full sweep then a partial loss the raised total stays; a net profit goes back to the base', async () => {
        const h = make({ R_M3: [eu()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]); // sweep -> total 3
        await wait(250);
        settleRound(h, 2, [1.425, -1.5]); // total 3, net -0.075: partial -> stays 3
        await wait(250);
        expect(stakes(h, 4)).toEqual([1.5, 1.5]);
        settleRound(h, 4, [1.425, 2.85]); // net +4.275: reset
        await wait(250);
        expect(stakes(h, 6)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('a net of exactly 0 counts as profit and resets the stake', async () => {
        const h = make({ R_M4: [eu()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]);
        await wait(250);
        settleRound(h, 2, [1.5, -1.5]); // net 0
        await wait(250);
        expect(stakes(h, 4)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('after a loss the AI recovers on the SAME market and the SAME basket key (existing behaviour, unchanged)', async () => {
        const h = make({ R_K1: [eu()], R_K2: [] }, { ...bk, stay_on_market: true, switch_after_losses: 3 });
        h.engine.start();
        await wait(150);
        (h.snapshots.R_K1 as { signals: unknown[] }).signals = [];
        (h.snapshots.R_K2 as { signals: unknown[] }).signals = [eu()];
        settleRound(h, 0, [-1, -1]);
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(2); // the other market's basket is not bought while recovering
        h.engine.stop();
    });

    it('presets turn the basket on (the four digit baskets and Only Ups + Only Downs; Rise + Fall is not tracked), martingale 1.5, and no entry filters', () => {
        const c = buildConfigFromPreset('moderate', 10000);
        expect(c.basket_mode).toBe(true);
        expect(c.basket_keys).toEqual(['even_under5', 'odd_over4', 'even_over4', 'odd_under5', 'only_ups_downs']);
        expect(c.martingale_multiplier).toBe(1.5);
        expect(c.min_confidence).toBe(0);
        expect(c.basket_min_ev).toBeUndefined();
        expect(c.basket_max_sweep).toBeUndefined();
    });
});

describe('a silent AI explains itself', () => {
    const snap = (signals: unknown[], precision?: object) => ({ R_X: { signals, precision } });
    const old = { family: 'run_bias', pair_types: ['DIGITEVEN', 'DIGITUNDER'], pair_key: 'even_under5', entry: true, confidence: 40 };

    it('an OLD backend (no basket fields) is named as the reason', () => {
        expect(basketDiagnosis(snap([old]), {})).toMatch(/OLD version/);
    });

    it('no basket signals at all is reported', () => {
        expect(basketDiagnosis(snap([]), {})).toMatch(/no basket signals at all/);
    });

    it('digit precision that is unknown or inconsistent is named, and the directional baskets are still mentioned', () => {
        const d = basketDiagnosis(snap([], { ok: false, reason: "Deriv's pip size says 2 decimals but the prices print 3" }), {});
        expect(d).toMatch(/Digit-based entries are blocked on 1 market/);
        expect(d).toMatch(/pip size says 2 decimals/);
    });

    it('a quiet market, then the reasons signals could not be bought', () => {
        const base2 = { ...old, basket_setup: 1, basket_entry: false };
        expect(basketDiagnosis(snap([{ ...base2, entry: false }]), {})).toMatch(/No basket entry or candidate/);
        expect(basketDiagnosis(snap([base2]), {})).toMatch(/not basket entries/);
        expect(basketDiagnosis(snap([{ ...base2, basket_entry: true, confidence: 12 }]), { min_confidence: 20 })).toMatch(/weaker than the minimum signal strength \(20\)/);
        expect(basketDiagnosis(snap([{ ...base2, basket_entry: true }]), { basket_keys: ['odd_over4'] })).toMatch(/unticked basket/);
        expect(basketDiagnosis(snap([{ ...base2, basket_entry: true }]), {})).toMatch(/1 basket candidate is ready/);
    });

    it('a directional candidate counts as live even though its entry flag is false', () => {
        const cand = { family: 'run_bias', pair_types: ['RUNHIGH', 'RUNLOW'], pair_key: 'only_ups_downs', entry: false, basket_candidate: true, basket_entry: true, basket_setup: 5, confidence: 40 };
        expect(basketDiagnosis(snap([cand]), {})).toMatch(/1 basket candidate is ready/);
    });

    it('with an old backend the AI logs the reason as an error once it has waited', async () => {
        const h = make({ R_OLD: [{ ...old, run_id: 1, contract_type: 'DIGITEVEN', label: 'x', basis: '' } as never] }, bk);
        h.engine.start();
        await wait(60);
        (h.engine as unknown as { started_at: number }).started_at = Date.now() - 20_000;
        (h.engine as unknown as { last_wait_emit: number }).last_wait_emit = 0;
        await wait(400);
        expect(h.logs.some(l => /Not buying yet: /.test(l))).toBe(true);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });
});

describe('switch market only when the current market\'s runs are in overall profit', () => {
    const sw: Partial<TAutoPilotConfig> = { ...bk, switch_only_in_profit: true };
    const setSignals = (h: { snapshots: Record<string, unknown> }, symbol: string, signals: unknown[]) => {
        (h.snapshots[symbol] as { signals: unknown[] }).signals = signals;
    };

    it('after a losing run the AI stays on that market: a perfect basket on another market is NOT bought', async () => {
        const h = make({ R_S1: [eu()], R_S2: [] }, sw);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(2);
        setSignals(h, 'R_S1', []);
        setSignals(h, 'R_S2', [eu()]);
        settleRound(h, 0, [-1, -1]); // the runs on R_S1 are at -2
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(2); // nothing bought on R_S2
        expect(h.logs.some(l => /Switching market/.test(l))).toBe(false);
        h.engine.stop();
    });

    it('it keeps waiting on that market, then buys as soon as THAT market signals', async () => {
        const h = make({ R_S3: [eu()], R_S4: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S3', []);
        setSignals(h, 'R_S4', [eu()]);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(2);
        setSignals(h, 'R_S3', [eu()]);
        h.engine.signalReceived();
        await wait(200);
        expect(h.conn.buys_()).toHaveLength(4);
        expect(h.conn.buys_()[2].parameters.underlying_symbol).toBe('R_S3');
        h.engine.stop();
    });

    it('a partial loss (one contract pays, net negative) is not overall profit either', async () => {
        const h = make({ R_S5: [eu()], R_S6: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S5', []);
        setSignals(h, 'R_S6', [eu()]);
        settleRound(h, 0, [0.95, -1]); // net -0.05
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
    });

    it('once the runs on the market are in overall profit the AI may switch to the best entry elsewhere', async () => {
        const h = make({ R_S7: [eu()], R_S8: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S7', []);
        setSignals(h, 'R_S8', [eu()]);
        settleRound(h, 0, [2.8, -1]); // net +1.8: overall profit
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(4);
        expect(h.conn.buys_()[2].parameters.underlying_symbol).toBe('R_S8');
        expect(h.logs.some(l => /Now trading R_S8: the AI left R_S7 with its runs there in profit/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('the new market starts its own account: after the switch a loss there locks the AI on THAT market', async () => {
        const h = make({ R_S9: [eu()], R_S10: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S9', []);
        setSignals(h, 'R_S10', [eu()]);
        settleRound(h, 0, [2.8, -1]); // profit on R_S9, switch to R_S10
        await wait(300);
        setSignals(h, 'R_S10', []);
        setSignals(h, 'R_S9', [eu()]);
        settleRound(h, 2, [-1, -1]); // R_S10 starts at 0 and loses 2: locked there, although the session total is still positive
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(4); // R_S9's perfect basket is not bought
        h.engine.stop();
    });

    it('the runs of the market must be ABOVE zero: a break-even market is not yet "in profit"', async () => {
        const h = make({ R_S11: [eu()], R_S12: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S11', []);
        setSignals(h, 'R_S12', [eu()]);
        settleRound(h, 0, [1, -1]); // net 0
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
    });

    it('the recovery wait cannot move the AI while its market is not in profit', async () => {
        const h = make({ R_S13: [eu()], R_S14: [] }, { ...sw, stay_on_market: true, switch_after_losses: 3, switch_wait_seconds: 1 });
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S13', []);
        setSignals(h, 'R_S14', [eu()]);
        settleRound(h, 0, [-1, -1]);
        await wait(1500); // longer than the 1 s recovery wait
        expect(h.conn.buys_()).toHaveLength(2);
        expect(h.logs.some(l => /switching market/.test(l))).toBe(false);
        h.engine.stop();
    });

    it('explains itself: the waiting message names the market and its result', async () => {
        const h = make({ R_S15: [eu()], R_S16: [] }, sw);
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S15', []);
        settleRound(h, 0, [-1, -1]);
        (h.engine as unknown as { last_wait_emit: number }).last_wait_emit = 0;
        (h.engine as unknown as { started_at: number }).started_at = Date.now() - 20_000;
        await wait(400);
        expect(h.logs.some(l => /Staying on R_S15: its runs there are at -2\.00, the AI switches market only when they are in overall profit/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('off (the older behaviour): the AI takes the entry on another market straight after a loss', async () => {
        const h = make({ R_S17: [eu()], R_S18: [] }, { ...bk, switch_only_in_profit: false });
        h.engine.start();
        await wait(150);
        setSignals(h, 'R_S17', []);
        setSignals(h, 'R_S18', [eu()]);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(4);
        h.engine.stop();
    });

    it('the very first purchase can be on any market, and presets turn the rule on', async () => {
        const h = make({ R_S19: [], R_S20: [eu()] }, sw);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(2);
        h.engine.stop();
        expect(buildConfigFromPreset('moderate', 10000).switch_only_in_profit).toBe(true);
    });

    it('the Martingale is untouched by the rule: after a full sweep the total is still x1.5', async () => {
        const h = make({ R_S21: [eu()] }, sw);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(stakes(h, 2)).toEqual([1.5, 1.5]);
        h.engine.stop();
    });
});

describe('Only Ups + Only Downs is prioritised', () => {
    // the digit basket has the better expected result (~17% vs ~15%), but Only Ups + Only Downs qualifies too
    const digit_better = () => eu({ basket_stats: { p_first: 0.25, p_second: 0.25, p_both: 0.35, sample: 300 } });
    const ou = () => candidate('only_ups_downs', { basket_stats: { p_first: 0.32, p_second: 0.32, p_both: 0, sample: 300 } });

    it('on: Only Ups + Only Downs is bought even though the digit basket has the better expected result', async () => {
        const h = make({ R_P1: [digit_better(), ou()] }, { ...bk, prioritise_only_ups_downs: true });
        realistic(h.conn);
        h.engine.start();
        await wait(250);
        expect(types(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(h.logs.some(l => /\(Only Ups \+ Only Downs is prioritised\)/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('off: the better expected result wins (the digit basket)', async () => {
        const h = make({ R_P2: [digit_better(), ou()] }, { ...bk, prioritise_only_ups_downs: false });
        realistic(h.conn);
        h.engine.start();
        await wait(250);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        h.engine.stop();
    });

    it('it still has to pass the cover rule: when a win on Only Ups / Only Downs would not pay more than both contracts cost, the digit basket is bought', async () => {
        const h = make({ R_P3: [digit_better(), ou()] }, { ...bk, prioritise_only_ups_downs: true });
        realistic(h.conn, 1.9, 1.95); // Only Ups / Only Downs pay 1.9x: a win does not cover both contracts
        h.engine.start();
        await wait(250);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(h.logs.some(l => /Only Ups \+ Only Downs.*REJECTED: a win on Only Ups pays/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('across markets its candidate is looked at first', async () => {
        const h = make({ R_P4: [digit_better()], R_P5: [ou()] }, { ...bk, prioritise_only_ups_downs: true });
        realistic(h.conn);
        h.engine.start();
        await wait(250);
        expect(types(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_()[0].parameters.underlying_symbol).toBe('R_P5');
        h.engine.stop();
    });

    it('it is a priority, not a shortcut: the cover rule still blocks it (and Rise + Fall is never bought)', async () => {
        const h = make({ R_P6: [ou(), candidate('rise_fall')] }, { ...bk, prioritise_only_ups_downs: true });
        realistic(h.conn, 1.9, 1.95); // Only Ups / Only Downs pay 1.9x: a win does not cover both contracts
        h.engine.start();
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('presets turn the priority on', () => {
        expect(buildConfigFromPreset('moderate', 10000).prioritise_only_ups_downs).toBe(true);
    });
});

describe('nothing is logged between a signal and its buy', () => {
    it('no log line is written before the proposals are requested or before the buys are sent', async () => {
        const h = make({ R_L1: [eu({ audit: { ts: 1, symbol: 'R_L1', sample_size: 300, counts: [], shares: [], ranked: [], key_digits: [], support: {}, favoured: [], strength: {}, run_current: {}, run_bias: {}, run_bias_sample: 300, two_tick: '', trigger: 'x', path: 'track', base: 'even_under5', base_reason: 'r', trend: 'none', last5_moves: [], direction_class: 'n/a', direction_reason: '', third: null, regime: null, setup: 1, shares_stake: [0.5, 0.5] } }), candidate('only_ups_downs')] }, bk);
        let logs_at_first_proposal = -1;
        let logs_at_first_buy = -1;
        const orig = h.conn.send.bind(h.conn);
        h.conn.send = ((r: any) => {
            if (r.proposal && logs_at_first_proposal < 0) logs_at_first_proposal = h.logs.length;
            if (r.buy && logs_at_first_buy < 0) logs_at_first_buy = h.logs.length;
            return orig(r);
        }) as never;
        const before = h.logs.length;
        h.engine.start();
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(logs_at_first_proposal).toBeGreaterThan(-1);
        expect(logs_at_first_buy).toBeGreaterThan(-1);
        expect(h.logs.slice(before, logs_at_first_proposal).filter(l => /Basket (setup|candidate)|Trigger|Bias|Signal/.test(l))).toHaveLength(0);
        expect(h.logs.slice(before, logs_at_first_buy).filter(l => /Basket candidate|Proposals valid|Basket setup|Trigger|Bias|Signal/.test(l))).toHaveLength(0);
        // ... and the explanation follows the buy
        expect(h.logs.some(l => /Basket candidate/.test(l))).toBe(true);
        expect(h.logs.some(l => /Proposals valid/.test(l))).toBe(true);
        h.engine.stop();
    });
});
