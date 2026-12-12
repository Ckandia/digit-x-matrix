import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { GRID_FAMILIES, GRID_SYMBOLS, gridCell, pinSnapshots, scannedMarkets, shortMarket, longMarket } from '../gridData';
import { MarketGrid } from '../MarketGrid';
import { AiTradingPanel } from '../AiTradingPanel';
import { BulkTradeBox } from '../BulkTradeBox';
import { totalAtRisk } from '../tradeMath';

jest.mock('@deriv-com/translations', () => ({ localize: (s: string, v?: Record<string, unknown>) => (v ? s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(v[k])) : s) }));

const snap = (over: Record<string, unknown> = {}) =>
    ({
        stats: { even_pct: 52, odd_pct: 48, over4_pct: 47, under5_pct: 53, cold_digit: 3, digit_percentages: [10, 11, 9, 6, 10, 12, 10, 11, 10, 11] },
        signals: [],
        run_bias: { n: 300, min_run: 2, rows: [], model: { p_up: 0.49, p_down: 0.51, p_flat: 0, p_uu: 0.27, p_dd: 0.25 } },
        ...over,
    }) as never;
const all = Object.fromEntries(GRID_SYMBOLS.map(s => [s, snap()])) as never;

describe('grid data comes from the live snapshot', () => {
    it('there is one row for every 1-second market', () => {
        expect(GRID_SYMBOLS.length).toBeGreaterThanOrEqual(5);
        expect(GRID_SYMBOLS.every(s => /^1HZ\d+V$/.test(s))).toBe(true);
        expect(shortMarket('1HZ10V')).toBe('V10 1s');
        expect(longMarket('1HZ100V')).toBe('Volatility 100 (1s)');
    });
    it('each cell shows the side with the higher share, read from the snapshot', () => {
        const s = snap();
        expect(gridCell(s, 'even_odd')).toEqual({ side: 'Even', share: 52 });
        expect(gridCell(s, 'over_under')).toEqual({ side: 'Under 5', share: 53 });
        expect(gridCell(s, 'match_differ')).toEqual({ side: 'Differs 3', share: 94 });
        expect(gridCell(s, 'rise_fall').side).toBe('Fall');
        expect(gridCell(s, 'rise_fall').share).toBeCloseTo(51, 5);
        expect(gridCell(s, 'only_ups_downs').side).toBe('Ups');
        expect(gridCell(s, 'only_ups_downs').share).toBeCloseTo(27, 5);
    });
    it('no data yet = a dash, never an invented number', () => {
        for (const f of GRID_FAMILIES) expect(gridCell(undefined, f.key)).toEqual({ side: '—', share: null });
        expect(gridCell(snap({ run_bias: undefined }), 'rise_fall').share).toBeNull();
        expect(scannedMarkets({} as never)).toBe(0);
        expect(scannedMarkets(all)).toBe(GRID_SYMBOLS.length);
    });
});

describe('pinning the AI to the tapped market', () => {
    it('only the pinned market is visible to the AI; no pin = all; a pinned market with no data = nothing (the AI waits)', () => {
        const m = { a: 1, b: 2, c: 3 };
        expect(pinSnapshots(m, 'b')).toEqual({ b: 2 });
        expect(pinSnapshots(m, null)).toBe(m);
        expect(pinSnapshots(m, undefined)).toBe(m);
        expect(pinSnapshots(m, 'zzz')).toEqual({});
    });
});

describe('MarketGrid', () => {
    it('shows live numbers and a tap selects that market and contract family', () => {
        const onSelect = jest.fn();
        render(<MarketGrid snapshots={all} selected={null} onSelect={onSelect} />);
        expect(screen.getAllByText('52%').length).toBeGreaterThan(0);
        const evenCells = screen.getAllByText('Even');
        fireEvent.click(evenCells[0].closest('button') as HTMLElement);
        expect(onSelect).toHaveBeenCalledWith({ symbol: GRID_SYMBOLS[0], family: 'even_odd' });
    });
    it('Matches / Differs is shown but cannot be selected, and a missing market has no live data and cannot be tapped', () => {
        const onSelect = jest.fn();
        render(<MarketGrid snapshots={{ [GRID_SYMBOLS[0]]: snap() } as never} selected={null} onSelect={onSelect} />);
        fireEvent.click(screen.getAllByText('Differs 3')[0].closest('button') as HTMLElement);
        const empty = screen.getAllByText('—')[0].closest('button') as HTMLButtonElement;
        expect(empty.disabled).toBe(true);
        fireEvent.click(empty);
        expect(onSelect).not.toHaveBeenCalled();
    });
    it('the selected cell is marked, and the grid is locked while the bot runs', () => {
        const { rerender } = render(<MarketGrid snapshots={all} selected={{ symbol: GRID_SYMBOLS[1], family: 'over_under' }} onSelect={jest.fn()} />);
        expect(document.querySelectorAll('.dm-cell.is-selected')).toHaveLength(1);
        rerender(<MarketGrid snapshots={all} selected={null} onSelect={jest.fn()} disabled />);
        expect((screen.getAllByText('Even')[0].closest('button') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('AiTradingPanel: ONE Start/Stop toggle', () => {
    const base = { market: 'Volatility 10 (1s)', side: 'Even', share: '52%', pinned: true, onClearPin: jest.fn(), stake: 1, takeProfit: 5, stopLoss: 5, onStake: jest.fn(), onTakeProfit: jest.fn(), onStopLoss: jest.fn(), fieldsDisabled: false, running: false, starting: false, canToggle: true, onToggle: jest.fn(), trades: 3, profit: -0.15, currency: 'USD' };
    it('one button: Start bot when idle, Stop bot when running, calling the same handler', () => {
        const onToggle = jest.fn();
        const { rerender } = render(<AiTradingPanel {...base} onToggle={onToggle} />);
        expect(screen.getAllByRole('button', { name: /Start bot|Stop bot/ })).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Start bot' }));
        rerender(<AiTradingPanel {...base} running onToggle={onToggle} />);
        expect(screen.getAllByRole('button', { name: /Start bot|Stop bot/ })).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Stop bot' }));
        expect(onToggle).toHaveBeenCalledTimes(2);
    });
    it('shows the live session and the selected result; the fields lock while running', () => {
        render(<AiTradingPanel {...base} running fieldsDisabled />);
        expect(screen.getByText(/Session: 3 trades/)).toBeTruthy();
        expect(screen.getByText(/-0\.15 USD/)).toBeTruthy();
        expect(screen.getAllByText('Even').length).toBeGreaterThan(0);
        expect((screen.getByLabelText(/Stake/) as HTMLInputElement).disabled).toBe(true);
    });
    it('editing a field reports a positive number, and the pin can be cleared only while stopped', () => {
        const onStake = jest.fn();
        const onClearPin = jest.fn();
        const { rerender } = render(<AiTradingPanel {...base} onStake={onStake} onClearPin={onClearPin} />);
        fireEvent.change(screen.getByLabelText(/Stake/), { target: { value: '2.5' } });
        expect(onStake).toHaveBeenCalledWith(2.5);
        fireEvent.change(screen.getByLabelText(/Stake/), { target: { value: '0' } });
        expect(onStake).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByText(/show all/));
        expect(onClearPin).toHaveBeenCalled();
        rerender(<AiTradingPanel {...base} running onClearPin={onClearPin} />);
        expect((screen.getByText(/show all/) as HTMLButtonElement).disabled).toBe(true);
    });
    it('phones: the handle opens and closes the bottom sheet', () => {
        render(<AiTradingPanel {...base} />);
        const panel = document.querySelector('.dm-panel') as HTMLElement;
        expect(panel.className).not.toMatch(/dm-panel--open/);
        fireEvent.click(document.querySelector('.dm-panel__handle') as HTMLElement);
        expect(panel.className).toMatch(/dm-panel--open/);
    });
});

describe('Total at risk (Bulk Trader)', () => {
    it('stake x number of trades, doubled when both sides are bought, 0 for nothing', () => {
        expect(totalAtRisk(1, 5)).toBe(5);
        expect(totalAtRisk(0.35, 20)).toBe(7);
        expect(totalAtRisk(1.5, 10, true)).toBe(30);
        expect(totalAtRisk(0, 5)).toBe(0);
        expect(totalAtRisk(1, 0)).toBe(0);
        expect(totalAtRisk(NaN, 5)).toBe(0);
        expect(totalAtRisk(0.1, 3)).toBe(0.3);
    });
});

describe('BulkTradeBox', () => {
    const base = { market: 'Volatility 100 (1s)', contract: 'Even', trades: 5, onTrades: jest.fn(), takeProfit: 5, stopLoss: 5, onTakeProfit: jest.fn(), onStopLoss: jest.fn(), takeProfitDisabled: false, atRisk: 5, currency: 'USD', running: false, toggleLabel: 'Place 5 trades', toggleDisabled: false, onToggle: jest.fn(), sessionTrades: 5, sessionProfit: -0.15 };
    it('shows Total at risk, one toggle, the count chips and the live session', () => {
        const onToggle = jest.fn();
        const onTrades = jest.fn();
        render(<BulkTradeBox {...base} onToggle={onToggle} onTrades={onTrades} />);
        expect(screen.getByTestId('total-at-risk').textContent).toMatch(/Total at risk: 5\.00 USD/);
        fireEvent.click(screen.getByRole('button', { name: '10' }));
        expect(onTrades).toHaveBeenCalledWith(10);
        expect(screen.getByRole('button', { name: '5' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: 'Place 5 trades' }));
        expect(onToggle).toHaveBeenCalled();
        expect(screen.getByText(/Session: 5 trades/)).toBeTruthy();
        expect(screen.getByText(/-0\.15 USD/)).toBeTruthy();
    });
    it('running: the same button stops, and the count chips and take profit / stop loss lock', () => {
        render(<BulkTradeBox {...base} running toggleLabel='Stop' />);
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
        expect((screen.getByRole('button', { name: '10' }) as HTMLButtonElement).disabled).toBe(true);
        expect((screen.getByLabelText('Take profit') as HTMLInputElement).disabled).toBe(true);
        expect((screen.getByLabelText('Stop loss') as HTMLInputElement).disabled).toBe(true);
    });
    it('take profit can be cleared (undefined) and the note explains what the total leaves out', () => {
        const onTakeProfit = jest.fn();
        render(<BulkTradeBox {...base} onTakeProfit={onTakeProfit} atRiskNote='Both sides: 2 contracts on every trade' />);
        fireEvent.change(screen.getByLabelText('Take profit'), { target: { value: '' } });
        expect(onTakeProfit).toHaveBeenCalledWith(undefined);
        expect(screen.getByText(/Both sides/)).toBeTruthy();
    });
});
