// The Bulk Trader / AI tab follow every bought contract through ONE shared proposal_open_contract stream (not one request per contract), so a burst of
// contracts can no longer hit Deriv's rate limit and silently lose contracts before they reach the Transactions tray.
import { DerivClientConnection } from '../derivClient';

jest.mock('@/services/derivws-accounts.service', () => ({ DerivWSAccountsService: {} }));
jest.mock('../headerBalance', () => ({ pushHeaderBalance: jest.fn() }));

const make = () => {
    const sent: Record<string, any>[] = [];
    const c = new DerivClientConnection('token');
    c.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)), close: jest.fn() } as never;
    c.isReady = true;
    const push = (msg: Record<string, unknown>) => c._handleMessage(JSON.stringify(msg));
    const streamReq = () => sent.filter(r => r.proposal_open_contract === 1 && r.contract_id === undefined);
    const poc = (id: number, extra: Record<string, unknown> = {}) => ({
        msg_type: 'proposal_open_contract',
        req_id: streamReq()[0]?.req_id ?? 999,
        proposal_open_contract: { contract_id: id, transaction_ids: { buy: id + 1000 }, is_sold: 0, profit: 0, ...extra },
    });
    return { c, sent, push, streamReq, poc };
};

describe('one shared open-contracts stream', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('twenty contracts open exactly ONE proposal_open_contract request (and it has no contract_id)', () => {
        const { c, sent, streamReq } = make();
        for (let i = 1; i <= 20; i++) c.subscribe({ proposal_open_contract: 1, contract_id: i }, jest.fn());
        expect(streamReq()).toHaveLength(1);
        expect(streamReq()[0].subscribe).toBe(1);
        expect(sent.filter(r => r.proposal_open_contract === 1)).toHaveLength(1);
        c.close();
    });
    it('each caller only receives its own contract, with the data exactly as Deriv sent it', () => {
        const { c, push, poc } = make();
        const a = jest.fn();
        const b = jest.fn();
        c.subscribe({ proposal_open_contract: 1, contract_id: 11 }, a);
        c.subscribe({ proposal_open_contract: 1, contract_id: 22 }, b);
        push(poc(11, { profit: 5 }));
        push(poc(22, { profit: -3, is_sold: 1 }));
        push(poc(33)); // somebody else's contract on the same account: ignored
        expect(a).toHaveBeenCalledTimes(1);
        expect(a.mock.calls[0][0].proposal_open_contract.profit).toBe(5);
        expect(a.mock.calls[0][1]).toBeNull();
        expect(b).toHaveBeenCalledTimes(1);
        expect(b.mock.calls[0][0].proposal_open_contract.is_sold).toBe(1);
        c.close();
    });
    it('a contract reported before its listener existed is replayed (an instantly settled contract is not lost)', () => {
        const { c, push, poc } = make();
        c.subscribe({ proposal_open_contract: 1, contract_id: 1 }, jest.fn()); // opens the stream
        push(poc(7, { is_sold: 1, profit: 0.95 }));
        const late = jest.fn();
        c.subscribe({ proposal_open_contract: 1, contract_id: 7 }, late);
        jest.advanceTimersByTime(5);
        expect(late).toHaveBeenCalledTimes(1);
        expect(late.mock.calls[0][0].proposal_open_contract.is_sold).toBe(1);
        c.close();
    });
    it('unsubscribe stops delivery, sends nothing to Deriv, and leaves the stream for the other contracts', () => {
        const { c, sent, push, poc } = make();
        const a = jest.fn();
        const b = jest.fn();
        const ida = c.subscribe({ proposal_open_contract: 1, contract_id: 1 }, a);
        c.subscribe({ proposal_open_contract: 1, contract_id: 2 }, b);
        const before = sent.length;
        void c.unsubscribe(ida);
        expect(sent.length).toBe(before);
        push(poc(1));
        push(poc(2));
        expect(a).not.toHaveBeenCalled();
        expect(b).toHaveBeenCalledTimes(1);
        c.close();
    });
    it('a rate-limit error on the stream is retried with back-off and the listeners keep working; they are not told', () => {
        const { c, sent, push, poc, streamReq } = make();
        const a = jest.fn();
        c.subscribe({ proposal_open_contract: 1, contract_id: 5 }, a);
        const first = streamReq()[0].req_id;
        push({ msg_type: 'proposal_open_contract', req_id: first, error: { code: 'RateLimit', message: 'You have reached the rate limit for proposal_open_contract.' } });
        expect(a).not.toHaveBeenCalled(); // not told: the stream is simply re-opened
        expect(streamReq()).toHaveLength(1);
        jest.advanceTimersByTime(1100);
        expect(streamReq()).toHaveLength(2); // re-opened after 1 s
        expect(streamReq()[1].req_id).not.toBe(first);
        push({ ...poc(5, { profit: 2 }), req_id: streamReq()[1].req_id });
        expect(a).toHaveBeenCalledTimes(1);
        expect(sent.length).toBeGreaterThan(1);
        c.close();
    });
    it('only a stream that keeps failing is reported to the listeners', () => {
        const { c, push, streamReq } = make();
        const a = jest.fn();
        c.subscribe({ proposal_open_contract: 1, contract_id: 5 }, a);
        for (let i = 0; i < 7; i++) {
            const req = streamReq()[streamReq().length - 1].req_id;
            push({ msg_type: 'proposal_open_contract', req_id: req, error: { code: 'RateLimit', message: 'rate limit' } });
            jest.advanceTimersByTime(9000);
        }
        expect(a).toHaveBeenCalled();
        expect(a.mock.calls[a.mock.calls.length - 1][1]).toBeInstanceOf(Error);
        c.close();
    });
    it('safety net: a contract the stream never reports is asked for once, and its answer is delivered', async () => {
        const { c, sent, push } = make();
        const a = jest.fn();
        c.subscribe({ proposal_open_contract: 1, contract_id: 9 }, a);
        jest.advanceTimersByTime(6100); // quiet for longer than 4 s
        const one_off = sent.filter(r => r.proposal_open_contract === 1 && r.contract_id === 9);
        expect(one_off).toHaveLength(1);
        expect(one_off[0].subscribe).toBeUndefined();
        push({ msg_type: 'proposal_open_contract', req_id: one_off[0].req_id, proposal_open_contract: { contract_id: 9, is_sold: 1, profit: 1.5, transaction_ids: { buy: 1 } } });
        await Promise.resolve();
        await Promise.resolve();
        expect(a).toHaveBeenCalledTimes(1);
        expect(a.mock.calls[0][0].proposal_open_contract.profit).toBe(1.5);
        c.close();
    });
    it('the safety net stays quiet while the stream is delivering', () => {
        const { c, sent, push, poc } = make();
        c.subscribe({ proposal_open_contract: 1, contract_id: 9 }, jest.fn());
        for (let i = 0; i < 6; i++) {
            push(poc(9));
            jest.advanceTimersByTime(2000);
        }
        expect(sent.filter(r => r.proposal_open_contract === 1 && r.contract_id === 9)).toHaveLength(0);
        c.close();
    });
    it('other subscriptions (ticks) are untouched, and close() stops the timers', () => {
        const { c, sent } = make();
        c.subscribe({ ticks: 'R_100' }, jest.fn());
        expect(sent.filter(r => r.ticks === 'R_100' && r.subscribe === 1)).toHaveLength(1);
        c.subscribe({ proposal_open_contract: 1, contract_id: 3 }, jest.fn());
        c.close();
        const n = sent.length;
        jest.advanceTimersByTime(60000);
        expect(sent.length).toBe(n);
    });
});
