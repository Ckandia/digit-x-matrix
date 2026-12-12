import React from 'react';
import { localize } from '@deriv-com/translations';

export const BULK_COUNTS = [3, 5, 10, 20];

type TProps = {
    market: string;
    contract: string;
    counts?: number[];
    trades: number;
    onTrades: (n: number) => void;
    takeProfit: number | undefined;
    stopLoss: number | undefined;
    onTakeProfit: (v: number | undefined) => void;
    onStopLoss: (v: number | undefined) => void;
    takeProfitDisabled: boolean;
    atRisk: number;
    atRiskNote?: string | null;
    currency: string;
    running: boolean;
    toggleLabel: string;
    toggleDisabled: boolean;
    onToggle: () => void;
    hint?: string | null;
    sessionTrades: number;
    sessionProfit: number;
};

/** The Bulk Trader's trade box: number of trades, take profit / stop loss, Total at risk, ONE Start/Stop toggle and the live session. */
export const BulkTradeBox = (p: TProps) => (
    <div className='dm-tradebox'>
        <div className='dm-selected'>
            <div className='dm-selected__market'>{p.market}</div>
            <div className='dm-selected__side'>{p.contract}</div>
        </div>
        <div className='dm-field'>
            <span className='dm-label'>{localize('Number of trades')}</span>
            <div className='dm-chips dm-chips--4'>
                {(p.counts ?? BULK_COUNTS).map(n => (
                    <button key={n} type='button' className={`dm-chip${p.trades === n ? ' is-on' : ''}`} disabled={p.running} aria-pressed={p.trades === n} onClick={() => p.onTrades(n)}>
                        {n}
                    </button>
                ))}
            </div>
        </div>
        <div className='dm-two'>
            <div className='dm-field'>
                <label htmlFor='dm-bulk-tp'>{localize('Take profit')}</label>
                <input id='dm-bulk-tp' type='number' inputMode='decimal' min={0} step='0.01' disabled={p.running || p.takeProfitDisabled} value={p.takeProfit ?? ''} onChange={e => p.onTakeProfit(e.target.value ? Number(e.target.value) : undefined)} />
            </div>
            <div className='dm-field'>
                <label htmlFor='dm-bulk-sl'>{localize('Stop loss')}</label>
                <input id='dm-bulk-sl' type='number' inputMode='decimal' min={0} step='0.01' disabled={p.running} value={p.stopLoss ?? ''} onChange={e => p.onStopLoss(e.target.value ? Number(e.target.value) : undefined)} />
            </div>
        </div>
        <div className='dm-risk' data-testid='total-at-risk'>
            {localize('Total at risk')}: <strong>{p.atRisk.toFixed(2)} {p.currency}</strong>
            {p.atRiskNote && <div className='dm-risk__note'>{p.atRiskNote}</div>}
        </div>
        <button type='button' className={`dm-toggle${p.running ? ' is-stop' : ''}`} disabled={p.toggleDisabled} onClick={p.onToggle}>
            {p.toggleLabel}
        </button>
        {p.hint && <div className='dm-hint'>{p.hint}</div>}
        <div className='dm-session'>
            {localize('Session: {{n}} trades', { n: p.sessionTrades })}
            <br />
            {localize('Profit / loss')}: {p.sessionProfit.toFixed(2)} {p.currency}
        </div>
    </div>
);
