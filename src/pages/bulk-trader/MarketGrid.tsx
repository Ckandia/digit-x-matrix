import React from 'react';
import { localize } from '@deriv-com/translations';
import type { TSnapshotMap } from './analysis-types';
import { GRID_FAMILIES, GRID_SYMBOLS, gridCell, shareText, shortMarket, type TGridFamilyKey } from './gridData';

export type TGridSel = { symbol: string; family: TGridFamilyKey };

/** Every 1-second volatility market x every contract family, from live backend data. Tapping a result selects it (the trading panel shows it). */
export const MarketGrid = ({ snapshots, selected, onSelect, disabled = false }: { snapshots: TSnapshotMap; selected: TGridSel | null; onSelect: (sel: TGridSel) => void; disabled?: boolean }) => (
    <div className='dm-grid' role='grid' aria-label={localize('Markets and contracts')}>
        <div className='dm-grid__row dm-grid__row--head'>
            <span className='dm-grid__market'>{localize('Market')}</span>
            {GRID_FAMILIES.map(f => (
                <span key={f.key}>{localize(f.label)}</span>
            ))}
        </div>
        {GRID_SYMBOLS.map(symbol => (
            <div className='dm-grid__row' key={symbol} role='row'>
                <div className='dm-grid__market'>
                    <span className={`dm-grid__dot${selected?.symbol === symbol ? ' is-on' : ''}`} />
                    <span>{shortMarket(symbol)}</span>
                </div>
                {GRID_FAMILIES.map(f => {
                    const cell = gridCell(snapshots[symbol], f.key);
                    const sel = selected?.symbol === symbol && selected.family === f.key;
                    const blocked = disabled || cell.share === null || Boolean(f.info);
                    return (
                        <button
                            key={f.key}
                            type='button'
                            className={`dm-cell${sel ? ' is-selected' : ''}${f.info ? ' is-info' : ''}`}
                            aria-pressed={sel}
                            aria-disabled={blocked}
                            disabled={blocked}
                            title={f.info ? localize('Shown for information: the AI does not trade Matches / Differs.') : localize('Share of recent ticks, not a win chance.')}
                            onClick={() => onSelect({ symbol, family: f.key })}
                        >
                            <span className='dm-cell__side'>{cell.side}</span>
                            <span className='dm-cell__share'>{shareText(cell.share)}</span>
                        </button>
                    );
                })}
            </div>
        ))}
    </div>
);
