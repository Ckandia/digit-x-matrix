import { AutoPilotEngine, TAutoPilotConfig, buildConfigFromPreset, BASKET_BASES, basketSetup, basketStakes, basketMinTotal, basketDiagnosis } from '../autoPilotEngine';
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

// a basket signal as the backend sends it: the basket key, its two contract types and its setup number (a fresh run id on every read)
const basketSig = (key: string, types: [string, string], extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'run_bias', entry: true, basket_entry: true, confluence: false, pair_types: types, pair_key: key, basket_setup: basketSetup(key)?.number,
        get run_id() { return `${++rid}:2:pair`; }, contract_type: types[0], label: 'pair', confidence: 70, basis: '', ...extra }) as never;
const bk: Partial<TAutoPilotConfig> = { basket_mode: true, stake: 2, martingale_multiplier: 1.5, max_steps: 5, stop_loss: 1000, take_profit: 1000, recovery_mode: 'flat' };
const EU = ['even_under5', ['DIGITEVEN', 'DIGITUNDER']] as const;
const UD = ['only_ud', ['RUNHIGH', 'RUNLOW']] as const;
const euSig = (extra: object = {}) => basketSig(EU[0], [...EU[1]] as [string, string], extra);
const udSig = (extra: object = {}) => basketSig(UD[0], [...UD[1]] as [string, string], { duration_ticks: 2, ...extra });
const buyTypes = (h: { conn: Conn }, from = 0, n = 2) => h.conn.buys_().slice(from, from + n).map(b => b.parameters.contract_type);
const buyStakes = (h: { conn: Conn }, from = 0, n = 2) => h.conn.buys_().slice(from, from + n).map(b => b.price);
// settles the two legs of the round that starts at buy index `from` (ids are 101, 102, ... in buy order)
const settleRound = (h: { conn: Conn }, from: number, results: number[]) => results.forEach((profit, i) => h.conn.settle(101 + from + i, profit, h.conn.buys_()[from + i].price));
const KEYS = ['even_under5', 'odd_over4', 'even_over4', 'odd_under5', 'only_ud'];

describe('the 5 two-contract setups', () => {
    it('digit baskets 1-4 and Only Ups + Only Downs 5: exactly two contracts, half of the stake each, no Rise / Fall, no third or cover contract', () => {
        const expected: Record<string, [number, string[]]> = {
            even_under5: [1, ['DIGITEVEN', 'DIGITUNDER']],
            odd_over4: [2, ['DIGITODD', 'DIGITOVER']],
            even_over4: [3, ['DIGITEVEN', 'DIGITOVER']],
            odd_under5: [4, ['DIGITODD', 'DIGITUNDER']],
            only_ud: [5, ['RUNHIGH', 'RUNLOW']],
        };
        expect(BASKET_BASES.map(b => b.key)).toEqual(KEYS);
        for (const key of KEYS) {
            const s = basketSetup(key)!;
            expect(s.number).toBe(expected[key][0]);
            expect(s.legs.map(l => l.type)).toEqual(expected[key][1]);
            expect(s.legs.map(l => l.share)).toEqual([0.5, 0.5]);
            expect(s.legs.map(l => l.type)).not.toContain('CALL');
            expect(s.legs.map(l => l.type)).not.toContain('PUT');
        }
        expect(basketSetup('only_ud')!.kind).toBe('directional');
        expect(basketSetup('even_under5')!.kind).toBe('digit');
        expect(basketSetup('rise_odd')).toBeNull();
        expect(basketSetup(undefined)).toBeNull();
    });

    it('stakes split 50/50 to the cent and add up to the total; a tiny total is raised to the 0.35 per contract minimum', () => {
        for (const total of [0.7, 1, 2, 2.01, 3.33, 10]) {
            const stakes = basketStakes(total, basketSetup('even_under5')!.legs);
            expect(stakes).toHaveLength(2);
            expect(Number((stakes[0] + stakes[1]).toFixed(2))).toBe(total);
        }
        expect(basketMinTotal(basketSetup('even_under5')!.legs)).toBe(0.7);
    });

    it('backend and frontend agree: same number, same contract types, same shares for every basket', async () => {
        let backend: { basketFor: (k: string) => { number: number; types: string[]; shares: number[]; kind: string } | null };
        try {
            backend = (await import('../../../../backend/src/runBias.js')) as never;
        } catch {
            return; // the runner cannot load the backend module: the same check runs in backend/test/digitFrequency.check.mjs
        }
        for (const key of KEYS) {
            const b = backend.basketFor(key)!;
            const f = basketSetup(key)!;
            expect(b.number).toBe(f.number);
            expect(b.types).toEqual(f.legs.map(l => l.type));
            expect(b.shares).toEqual(f.legs.map(l => l.share));
            expect(b.kind).toBe(f.kind);
        }
        expect(backend.basketFor('rise_odd')).toBeNull();
    });
});

describe('the basket is bought in one go', () => {
    it('digit basket: one signal = two buys sent in the same tick, 50/50 stakes, 1 tick each', async () => {
        const h = make({ R_B1: [euSig()] }, bk);
        const times: number[] = [];
        const orig = h.conn.send.bind(h.conn);
        h.conn.send = ((r: any) => {
            if (r.buy) times.push(performance.now());
            return orig(r);
        }) as never;
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(buyTypes(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(buyStakes(h)).toEqual([1, 1]);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([1, 1]);
        expect(h.conn.buys_()[1].parameters.barrier).toBe('5');
        expect(Math.max(...times) - Math.min(...times)).toBeLessThan(5);
        h.engine.stop();
    });

    it('Odd + Under 5, Odd + Over 4 and Even + Over 4 build their own two contracts', async () => {
        for (const [key, types] of [['odd_under5', ['DIGITODD', 'DIGITUNDER']], ['odd_over4', ['DIGITODD', 'DIGITOVER']], ['even_over4', ['DIGITEVEN', 'DIGITOVER']]] as const) {
            const h = make({ R_B2: [basketSig(key, [...types] as [string, string])] }, { ...bk, stake: 10 });
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(2);
            expect(buyTypes(h)).toEqual([...types]);
            expect(buyStakes(h)).toEqual([5, 5]);
            h.engine.stop();
        }
    });

    it('Only Ups + Only Downs: two buys, 2 ticks each, 50/50', async () => {
        const h = make({ R_B3: [udSig()] }, bk);
        h.engine.start();
        await wait(200);
        expect(h.conn.buys_()).toHaveLength(2);
        expect(buyTypes(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(buyStakes(h)).toEqual([1, 1]);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([2, 2]);
        h.engine.stop();
    });

    it('a base total too small for two 0.35 contracts is raised to 0.70 (50/50)', async () => {
        const h = make({ R_B4: [euSig()] }, { ...bk, stake: 0.5 });
        h.engine.start();
        await wait(150);
        expect(buyStakes(h)).toEqual([0.35, 0.35]);
        h.engine.stop();
    });

    it('a single-contract signal is never bought in basket mode', async () => {
        const h = make({ R_B5: [sig({ type: 'DIGITEVEN', label: 'Even' })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('a basket the backend rejected is not bought, is logged once and never replayed', async () => {
        const rejected = euSig({ basket_entry: false, basket_setup: null, basket_reject: 'no digit basket: ranked digits 1, 2, 5: only 1 qualifies for Odd + Under 5 (1 of 3) (at least 2 of the 3 most frequent digits must agree)', run_id: '7:2:pair' });
        const h = make({ R_B6: [rejected] }, bk);
        h.engine.start();
        await wait(250);
        expect(h.conn.buys_()).toHaveLength(0);
        expect(h.logs.filter(l => /Signal rejected on R_B6/.test(l))).toHaveLength(1);
        h.engine.stop();
    });

    it('an old backend (no basket_setup at all) buys nothing: the AI never guesses the setup', async () => {
        const h = make({ R_B7: [euSig({ basket_setup: undefined, basket_entry: true })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('the setup number the backend judged must match the one the AI builds, otherwise nothing is bought', async () => {
        const wrong = make({ R_B8: [euSig({ basket_setup: 3 })] }, bk); // Even + Under 5 is setup 1
        wrong.engine.start();
        await wait(150);
        expect(wrong.conn.buys_()).toHaveLength(0);
        expect(wrong.logs.some(l => /judged setup 3 but this signal builds setup 1/.test(l))).toBe(true);
        wrong.engine.stop();
        const right = make({ R_B9: [euSig({ basket_setup: 1 })] }, bk);
        right.engine.start();
        await wait(150);
        expect(buyTypes(right)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        right.engine.stop();
    });

    it('a signal for a basket key that is not a basket (Rise + Odd) is not bought', async () => {
        const h = make({ R_B10: [basketSig('rise_odd', ['CALL', 'DIGITODD'], { basket_setup: 1 })] }, bk);
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('a basket on an unticked base does not fire', async () => {
        const h = make({ R_B11: [euSig()] }, { ...bk, basket_keys: ['odd_over4'] });
        h.engine.start();
        await wait(150);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('the self-review gate (skip "All markets DIGITEVEN / DIGITODD") never blocks a basket; it still blocks single contracts', async () => {
        const gate = { blocked: new Set([typeKey('DIGITEVEN', 'run_bias'), typeKey('DIGITODD', 'run_bias')]), watch: new Set<string>() };
        const run = async (signals: unknown[], cfg: Partial<TAutoPilotConfig>) => {
            const conn = new Conn();
            const snapshots: TSnapshotMap = { R_G1: { stats: {} as never, signals: signals as never } };
            const engine = new AutoPilotEngine(conn as never, 'USD', { ...base, ...cfg }, () => snapshots, () => undefined, undefined, { onLog: () => undefined, gate: () => gate } as never);
            engine.start();
            await wait(150);
            engine.stop();
            return conn.buys_();
        };
        expect(await run([euSig()], bk)).toHaveLength(2);
        expect(await run([sig({ type: 'DIGITEVEN', label: 'Even' })], { recovery_mode: 'flat' })).toHaveLength(0);
    });

    it('if one contract is refused the other still runs and is watched (partial purchase)', async () => {
        const h = make({ R_B12: [euSig()] }, bk);
        const orig = h.conn.send.bind(h.conn);
        h.conn.send = ((r: any) => (r.buy && r.parameters.contract_type === 'DIGITUNDER' ? Promise.reject(new Error('refused')) : orig(r))) as never;
        h.engine.start();
        await wait(150);
        expect(h.logs.some(l => /1 of 2 contracts bought/.test(l))).toBe(true);
        expect(h.logs.some(l => /runs with 1 of 2 contracts/.test(l))).toBe(true);
        settleRound(h, 0, [-1]);
        await wait(250);
        expect(h.logs.some(l => /Basket closed: net -1/.test(l))).toBe(true);
        h.engine.stop();
    });

    describe('all or nothing, and the risk check on the real proposal prices', () => {
        const ok = (req: any, k = 1.9) => ({ proposal: { ask_price: req.amount, payout: req.amount * k } });
        const run = async (mk: () => unknown, quote: ((req: any) => any) | undefined, cfg: Partial<TAutoPilotConfig> = {}) => {
            const h = make({ R_AT: [mk()] }, { ...bk, stake: 2, ...cfg });
            if (quote) h.conn.quote = quote;
            h.engine.start();
            await wait(250);
            h.engine.stop();
            return h;
        };
        it('two valid proposals: both are priced first, then both are bought', async () => {
            const h = await run(() => euSig(), undefined);
            expect(h.conn.log.slice(0, 4)).toEqual(['proposal', 'proposal', 'buy', 'buy']);
            expect(h.logs.some(l => /Proposals valid/.test(l))).toBe(true);
            expect(h.logs.some(l => /Risk on R_AT: cost 2\.00, worst case -2\.00/.test(l))).toBe(true);
            expect(h.logs.some(l => /Atomic purchase result.*2 of 2/.test(l))).toBe(true);
        });
        for (const leg of [0, 1]) {
            it(`proposal ${leg + 1} of 2 is missing: nothing is bought`, async () => {
                let n = 0;
                const h = await run(() => euSig(), req => {
                    if (n++ === leg) throw new Error('Contract not offered');
                    return ok(req);
                });
                expect(h.conn.buys_()).toHaveLength(0);
                expect(h.logs.some(l => /NOT bought.*no proposal/.test(l))).toBe(true);
            });
            it(`proposal ${leg + 1} of 2 is invalid (no price): nothing is bought`, async () => {
                let n = 0;
                const h = await run(() => euSig(), req => (n++ === leg ? { proposal: {} } : ok(req)));
                expect(h.conn.buys_()).toHaveLength(0);
            });
        }
        it('one proposal costs more than its stake: nothing is bought', async () => {
            let n = 0;
            const h = await run(() => euSig(), req => ({ proposal: { ask_price: n++ === 1 ? req.amount * 1.2 : req.amount, payout: req.amount * 1.9 } }));
            expect(h.conn.buys_()).toHaveLength(0);
            expect(h.logs.some(l => /costs .* but its stake/.test(l))).toBe(true);
        });
        it('a proposal that would pay no more than it costs: nothing is bought', async () => {
            let n = 0;
            const h = await run(() => euSig(), req => ({ proposal: { ask_price: req.amount, payout: n++ === 1 ? req.amount : req.amount * 1.9 } }));
            expect(h.conn.buys_()).toHaveLength(0);
        });
        it('Only Ups + Only Downs: bought only when ONE winning leg pays more than the whole total stake', async () => {
            const bad = await run(() => udSig(), req => ok(req, 1.9)); // one leg pays 1.9 on a total of 2: net -0.1
            expect(bad.conn.buys_()).toHaveLength(0);
            expect(bad.logs.some(l => /not worth buying/.test(l))).toBe(true);
            const good = await run(() => udSig(), req => ok(req, 3.8)); // one leg pays 3.8 on a total of 2: net +1.8
            expect(good.conn.buys_()).toHaveLength(2);
        });
        it('a digit basket does not need one leg to cover both stakes (it is bought on its own prices)', async () => {
            const h = await run(() => euSig(), req => ok(req, 1.9));
            expect(h.conn.buys_()).toHaveLength(2);
        });
        it('an expired signal is not bought: slow proposals push the signal past its 1.5 s limit', async () => {
            const h = make({ R_AT: [euSig()] }, { ...bk, stake: 2 });
            h.conn.quote = (req: any) => new Promise(res => setTimeout(() => res(ok(req)), 1700));
            h.engine.start();
            await wait(2100);
            h.engine.stop();
            expect(h.conn.buys_()).toHaveLength(0);
            expect(h.logs.some(l => /signal expired/.test(l))).toBe(true);
        });
        it('the audit record for another market stops the buy (market mismatch)', async () => {
            const h = make({ R_AT: [euSig({ audit: { symbol: 'OTHER', ts: Date.now() } })] }, bk);
            h.engine.start();
            await wait(150);
            h.engine.stop();
            expect(h.conn.buys_()).toHaveLength(0);
        });
        it('the balance cannot cover the basket: nothing is bought', async () => {
            const h = make({ R_AT: [euSig()] }, { ...bk, stake: 50 });
            h.conn.accountInfo.balance = 10;
            h.engine.start();
            await wait(150);
            expect(h.conn.buys_()).toHaveLength(0);
            expect(h.conn.log.filter(x => x === 'proposal')).toHaveLength(0);
        });
        it('the audit record is logged before the buy: digits, ranked base, precision, setup, stake shares', async () => {
            const audit = { ts: Date.now(), symbol: 'R_AT', sample_size: 300, counts: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30], shares: [10, 10, 10, 10, 10, 10, 10, 10, 10, 10], ranked: [2, 4, 6, 0, 1, 3, 5, 7, 8, 9], key_digits: [2, 4, 6, 9], support: { even: 3, odd: 1, over4: 2, under5: 2 }, favoured: ['even', 'under5'], strength: { even: 40, odd: 0, over4: 0, under5: 20 }, run_current: { even: 2, odd: 0, over4: 0, under5: 2 }, run_bias: { even: 55, odd: 45, over4: 50, under5: 50 }, run_bias_sample: 300, two_tick: 'x', trigger: 'DIGITEVEN', path: 'pair', base: 'even_under5', base_reason: 'ranked digits 2, 4, 6: 2 and 4 qualify for Even + Under 5 (2 of 3)', kind: 'digit', selection: 'digit basket: ranked digits 2, 4, 6', precision: '2 decimals confirmed by Deriv and by the prices', trend: 'none', last5_moves: ['up', 'down', 'up', 'up', 'down'], direction_class: 'none', direction_reason: 'no confirmed trend', legs: ['DIGITEVEN', 'DIGITUNDER'], setup: 1, shares_stake: [0.5, 0.5] };
            const h = make({ R_AT: [euSig({ audit })] }, bk);
            h.engine.start();
            await wait(150);
            h.engine.stop();
            const text = h.logs.join('\n');
            expect(text).toMatch(/last 300 ticks, digit counts 0-9/);
            expect(text).toMatch(/ranked 246013578 9|ranked 2460135789/);
            expect(text).toMatch(/precision: 2 decimals confirmed/);
            expect(text).toMatch(/Chosen: digit basket even_under5 \(setup 1; DIGITEVEN \+ DIGITUNDER; stake shares 50%\/50%\)/);
            expect(text).toMatch(/ranked digits 2, 4, 6/);
        });
    });
});

describe('the 1.5x martingale state machine (unchanged, now with two contracts)', () => {
    it('full sweep (both return 0): the total stake x1.5 for the next signal', async () => {
        const h = make({ R_M1: [euSig()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]);
        await wait(250);
        expect(buyStakes(h, 2)).toEqual([1.5, 1.5]); // total 3 = 2 x 1.5
        h.engine.stop();
    });

    it('partial loss (one contract pays but the net is negative): the total stake stays flat', async () => {
        const h = make({ R_M2: [euSig()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [0.76, -1]); // net -0.24, one contract paid
        await wait(250);
        expect(buyStakes(h, 2)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('after a full sweep then a partial loss the raised total stays; a net profit goes back to the base', async () => {
        const h = make({ R_M3: [euSig()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]); // sweep -> total 3
        await wait(250);
        settleRound(h, 2, [1.43, -1.5]); // total 3, net -0.07: partial -> stays 3
        await wait(250);
        expect(buyStakes(h, 4)).toEqual([1.5, 1.5]);
        settleRound(h, 4, [1.43, 1.43]); // net +1.86: reset
        await wait(250);
        expect(buyStakes(h, 6)).toEqual([1, 1]); // back to the base total 2
        h.engine.stop();
    });

    it('a net of exactly 0 counts as profit and resets the stake', async () => {
        const h = make({ R_M4: [euSig()] }, bk);
        h.engine.start();
        await wait(150);
        settleRound(h, 0, [-1, -1]); // total 3 next
        await wait(250);
        settleRound(h, 2, [1.5, -1.5]); // net 0
        await wait(250);
        expect(buyStakes(h, 4)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('recovery stays on the same market and the same basket after a loss', async () => {
        const h = make({ R_M5: [euSig()], R_M6: [basketSig('odd_over4', ['DIGITODD', 'DIGITOVER'])] }, { ...bk, stay_on_market: true });
        h.engine.start();
        await wait(150);
        const first = h.conn.buys_()[0].parameters.symbol;
        settleRound(h, 0, [-1, -1]);
        await wait(300);
        expect(h.conn.buys_()[2].parameters.symbol).toBe(first);
        expect(buyTypes(h, 2)).toEqual(buyTypes(h, 0));
        h.engine.stop();
    });

    it('presets turn the basket on, all five baskets', () => {
        const c = buildConfigFromPreset('moderate', 10000);
        expect(c.basket_mode).toBe(true);
        expect(c.basket_keys).toEqual(KEYS);
        expect(c.martingale_multiplier).toBe(1.5);
    });
});

describe('a silent AI explains itself', () => {
    const snap = (signals: unknown[]) => ({ R_X: { signals } });
    const old = { family: 'run_bias', pair_types: ['DIGITEVEN', 'DIGITUNDER'], pair_key: 'even_under5', entry: true, confidence: 40 };

    it('an OLD backend (no basket fields) is named as the reason', () => {
        expect(basketDiagnosis(snap([old]), {})).toMatch(/OLD version/);
    });

    it('no basket signals at all is reported', () => {
        expect(basketDiagnosis(snap([]), {})).toMatch(/no basket signals at all/);
    });

    it('a quiet market, then the reasons candidates were dropped', () => {
        const b = { ...old, basket_setup: 1, basket_entry: false };
        expect(basketDiagnosis(snap([{ ...b, entry: false }]), {})).toMatch(/No basket qualifies on any market/);
        expect(basketDiagnosis(snap([{ ...b, basket_setup: null }]), {})).toMatch(/1 were rejected by the backend/);
        expect(basketDiagnosis(snap([{ ...b, basket_entry: true, confidence: 12 }]), { min_confidence: 20 })).toMatch(/weaker than the minimum signal strength \(20\)/);
        expect(basketDiagnosis(snap([{ ...b, basket_entry: true }]), { basket_keys: ['odd_over4'] })).toMatch(/unticked basket/);
        expect(basketDiagnosis(snap([{ ...b, basket_entry: true }]), {})).toMatch(/1 basket entry is ready/);
    });

    it('with an old backend the AI logs the reason as an error once it has waited', async () => {
        const h = make({ R_OLD: [{ ...old, run_id: 1, contract_type: 'DIGITEVEN', label: 'x', basis: '' } as never] }, bk);
        h.engine.start();
        await wait(60);
        (h.engine as unknown as { started_at: number }).started_at = Date.now() - 20_000;
        (h.engine as unknown as { last_wait_emit: number }).last_wait_emit = 0;
        await wait(400);
        expect(h.logs.some(l => /Not buying yet: The backend is an OLD version/.test(l))).toBe(true);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });
});
