import { AutoPilotEngine, TAutoPilotConfig, buildConfigFromPreset } from '../autoPilotEngine';
import type { TSnapshotMap } from '../analysis-types';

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
    failType = ''; // a buy of this contract type is refused (a partial basket)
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
        if (req.buy && this.failType && req.parameters?.contract_type === this.failType) throw new Error('Deriv refused this buy');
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


// the backend's simple signals, exactly as backend/src/runBias.js sends them (a fresh run id on every read)
const freqSig = (key: string, types: [string, string], confidence = 40, extra: object = {}) =>
    ({ family: 'run_bias', strategy: 'frequency', freq_basket: true, entry: true, basket_entry: true, basket_setup: 0, confluence: false, pair_key: key, pair_types: types, contract_type: types[0], label: 'x', duration_ticks: 1, confidence, get run_id() { return `${++rid}:freq`; }, ...extra }) as never;
const volSig = (confidence = 40) =>
    ({ family: 'run_bias', strategy: 'volatility', vol_basket: true, entry: true, basket_entry: true, basket_setup: 17, confluence: false, pair_key: 'only_ups_downs', pair_types: ['RUNHIGH', 'RUNLOW'], contract_type: 'RUNHIGH', label: 'Only Ups', duration_ticks: 2, confidence, get run_id() { return `${++rid}:vol`; } }) as never;
const fe: Partial<TAutoPilotConfig> = { basket_mode: true, frequency_entry: true, stake: 2, martingale_multiplier: 1.5, max_steps: 5, stop_loss: 1000, take_profit: 1000, recovery_mode: 'flat', min_confidence: 0 };
const types = (h: { conn: Conn }) => h.conn.buys_().map(b => b.parameters.contract_type);

describe('the simple entry: exactly two contracts, no entry filters', () => {
    it('digit basket: Even + Under 5 are bought together, 50/50 of the total, proposals first then both buys', async () => {
        const h = make({ R_A: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER'])] }, fe);
        h.engine.start();
        await wait(300);
        expect(types(h)).toEqual(['DIGITEVEN', 'DIGITUNDER']);
        expect(h.conn.buys_().map(b => b.price)).toEqual([1, 1]);
        expect(h.conn.log.filter(x => x !== 'ticks_history')).toEqual(['proposal', 'proposal', 'buy', 'buy']);
        h.engine.stop();
    });

    it('the two contracts do not have to agree: Even + Over 4 and Odd + Under 5 are bought as they are', async () => {
        for (const [key, t] of [['even_over4', ['DIGITEVEN', 'DIGITOVER']], ['odd_under5', ['DIGITODD', 'DIGITUNDER']]] as const) {
            const h = make({ R_B: [freqSig(key, [t[0], t[1]])] }, fe);
            h.engine.start();
            await wait(300);
            expect(types(h)).toEqual([...t]);
            h.engine.stop();
        }
    });

    it('Only Ups + Only Downs are bought together, both sides, 2 ticks each', async () => {
        const h = make({ R_C: [volSig()] }, fe);
        h.engine.start();
        await wait(300);
        expect(types(h)).toEqual(['RUNHIGH', 'RUNLOW']);
        expect(h.conn.buys_().map(b => b.parameters.duration)).toEqual([2, 2]);
        expect(h.conn.buys_().map(b => b.price)).toEqual([1, 1]);
        h.engine.stop();
    });

    it('ONE basket per decision: the strongest market and basket win, never two baskets', async () => {
        const h = make({ R_WEAK: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER'], 20)], R_STRONG: [freqSig('odd_over4', ['DIGITODD', 'DIGITOVER'], 80), volSig(30)] }, fe);
        h.engine.start();
        await wait(300);
        expect(types(h)).toEqual(['DIGITODD', 'DIGITOVER']);
        expect(h.conn.buys_().every(b => b.parameters.underlying_symbol === 'R_STRONG')).toBe(true);
        h.engine.stop();
    });

    it('nothing qualifies: the AI waits and buys nothing', async () => {
        const h = make({ R_D: [] }, fe);
        h.engine.start();
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('a signal the backend blocked (decimal precision unknown) is not bought', async () => {
        const h = make({ R_E: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER'], 40, { entry: false, basket_entry: false, precision_blocked: true })] }, fe);
        h.engine.start();
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('with the simple entry off the older entry runs unchanged and ignores these signals', async () => {
        const h = make({ R_F: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER']), volSig()] }, { ...fe, frequency_entry: false });
        h.engine.start();
        await wait(300);
        expect(h.conn.buys_()).toHaveLength(0);
        h.engine.stop();
    });

    it('partial purchase: one contract refused, the other is still watched and settles', async () => {
        const h = make({ R_G: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER'])] }, fe);
        h.conn.failType = 'DIGITUNDER';
        h.engine.start();
        await wait(300);
        expect(h.logs.some(l => /could not be bought/.test(l))).toBe(true);
        const watched = [...h.conn.subs.values()].filter(x => x.req.proposal_open_contract);
        expect(watched).toHaveLength(1);
        h.conn.settle(101, 0.95, 1);
        await wait(200);
        expect(h.logs.some(l => /Won|net/.test(l))).toBe(true);
        h.engine.stop();
    });

    it('recovery is unchanged: both legs lose = the total stake x1.5 on the next basket (two legs of 1.5)', async () => {
        const h = make({ R_H: [freqSig('even_under5', ['DIGITEVEN', 'DIGITUNDER'])] }, fe);
        h.engine.start();
        await wait(300);
        h.conn.settle(101, -1, 1);
        h.conn.settle(102, -1, 1);
        await wait(500);
        expect(h.conn.buys_().map(b => b.price)).toEqual([1, 1, 1.5, 1.5]);
        h.engine.stop();
    });

    it('the preset turns the simple entry on and has no minimum-strength filter', () => {
        const c = buildConfigFromPreset('moderate', 1000);
        expect(c.frequency_entry).toBe(true);
        expect(c.basket_mode).toBe(true);
        expect(c.min_confidence).toBe(0);
    });
});
