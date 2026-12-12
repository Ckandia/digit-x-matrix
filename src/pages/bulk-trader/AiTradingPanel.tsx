import React, { useState } from 'react';
import { localize } from '@deriv-com/translations';

type TProps = {
    market: string | null; // null = all markets (the AI chooses)
    side?: string;
    share?: string;
    pinned: boolean;
    onClearPin: () => void;
    stake: number | undefined;
    takeProfit: number | undefined;
    stopLoss: number | undefined;
    onStake: (v: number) => void;
    onTakeProfit: (v: number) => void;
    onStopLoss: (v: number) => void;
    fieldsDisabled: boolean;
    running: boolean;
    starting: boolean;
    canToggle: boolean;
    onToggle: () => void;
    trades: number;
    profit: number;
    currency: string;
    hint?: string | null;
};

const NumField = ({ id, label, value, disabled, onChange }: { id: string; label: string; value: number | undefined; disabled: boolean; onChange: (v: number) => void }) => (
    <div className='dm-field'>
        <label htmlFor={id}>{label}</label>
        <input id={id} type='number' inputMode='decimal' min={0} step='0.01' disabled={disabled} value={value ?? ''} onChange={e => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber > 0 && onChange(e.target.valueAsNumber)} />
    </div>
);

/** The AI tab's trading panel: the selected market and result, stake / take profit / stop loss, ONE Start/Stop toggle, and the live session. */
export const AiTradingPanel = (p: TProps) => {
    const [open, setOpen] = useState(false); // phones: the panel is a bottom sheet
    const label = p.starting ? localize('Starting…') : p.running ? localize('Stop bot') : localize('Start bot');
    return (
        <aside className={`dm-panel${open ? ' dm-panel--open' : ''}${p.running ? ' is-running' : ''}`} aria-label={localize('Trading panel')}>
            <button type='button' className='dm-panel__handle' onClick={() => setOpen(o => !o)} aria-expanded={open}>
                <span className='dm-panel__grip' />
                <span>{p.market ?? localize('All 1s markets')}</span>
            </button>
            <h2>{localize('Trading panel')}</h2>
            <div className='dm-selected'>
                <div className='dm-selected__market'>{p.market ?? localize('All 1s markets (the AI chooses)')}</div>
                <div className='dm-selected__side'>{p.side ?? localize('Auto baskets')}</div>
                <div className='dm-selected__share'>{p.share ? localize('Seen {{share}} in recent ticks', { share: p.share }) : localize('Tap a result in the grid to look at it.')}</div>
                {p.pinned && (
                    <button type='button' className='dm-link' disabled={p.running} onClick={p.onClearPin}>
                        {localize('The AI trades only this market · show all')}
                    </button>
                )}
            </div>
            <NumField id='dm-stake' label={`${localize('Stake')} (${p.currency})`} value={p.stake} disabled={p.fieldsDisabled} onChange={p.onStake} />
            <div className='dm-field'>
                <label htmlFor='dm-ticks'>{localize('Duration (ticks)')}</label>
                <input id='dm-ticks' readOnly disabled value={localize('Set by the AI: digits 1, Only Ups / Downs 2')} />
            </div>
            <div className='dm-two'>
                <NumField id='dm-tp' label={localize('Take profit')} value={p.takeProfit} disabled={p.fieldsDisabled} onChange={p.onTakeProfit} />
                <NumField id='dm-sl' label={localize('Stop loss')} value={p.stopLoss} disabled={p.fieldsDisabled} onChange={p.onStopLoss} />
            </div>
            <button type='button' className={`dm-toggle${p.running ? ' is-stop' : ''}`} disabled={!p.canToggle} onClick={p.onToggle}>
                {label}
            </button>
            {p.hint && <div className='dm-hint'>{p.hint}</div>}
            <div className='dm-session'>
                {localize('Session: {{n}} trades', { n: p.trades })}
                <br />
                {localize('Profit / loss')}: {p.profit.toFixed(2)} {p.currency}
            </div>
        </aside>
    );
};
