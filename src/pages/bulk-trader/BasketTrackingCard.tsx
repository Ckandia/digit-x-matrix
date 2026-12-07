import React from 'react';
import { localize } from '@deriv-com/translations';
import type { TSnapshotMap } from './analysis-types';

const shortName = (symbol: string) => symbol.replace(/^1HZ(\d+)V$/, 'V$1 (1s)');
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v * 1000) / 10}%`);

/**
 * What the baskets track, per market, and nothing else (the backend sends it as `basket_track`):
 *   Over 4 / Under 5: the most appearing and the least appearing digit.   Even / Odd: the high % and the low %.
 *   Only Ups + Only Downs: the volatility (how often the price moved the same way twice in a row). Both sides are always bought.
 * The last column is the digit basket the first three give.
 */
export const BasketTrackingCard = ({ snapshots }: { snapshots: TSnapshotMap }) => {
    const symbols = Object.keys(snapshots)
        .filter(s => snapshots[s]?.basket_track)
        .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    return (
        <div className='ai-agent-panel__history ai-agent-panel__pairs'>
            <div className='ai-agent-panel__history-head'>
                <strong>{localize('What the baskets track')}</strong>
                <span>{localize('last 300 ticks per market')}</span>
            </div>
            {!symbols.length ? (
                <div>{localize('No data yet: the backend has not sent the basket tracking (deploy the new backend).')}</div>
            ) : (
                <div className='ai-agent-panel__history-scroll'>
                    <table className='ai-agent-panel__history-table'>
                        <thead>
                            <tr>
                                <th>{localize('Market')}</th>
                                <th>{localize('Most appearing digit')}</th>
                                <th>{localize('Least appearing digit')}</th>
                                <th>{localize('Over / Under')}</th>
                                <th>{localize('Even %')}</th>
                                <th>{localize('Odd %')}</th>
                                <th>{localize('Volatility (Only Ups + Only Downs)')}</th>
                                <th>{localize('Digit basket')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {symbols.map(symbol => {
                                const t = snapshots[symbol].basket_track!;
                                return (
                                    <tr key={symbol}>
                                        <td>{shortName(symbol)}</td>
                                        <td>{t.digits_ok && t.most ? `${t.most.digit} (${t.most.pct}%)` : '-'}</td>
                                        <td>{t.digits_ok && t.least ? `${t.least.digit} (${t.least.pct}%)` : '-'}</td>
                                        <td>{t.digits_ok ? (t.size === 'over4' ? localize('Over 4') : localize('Under 5')) : '-'}</td>
                                        <td className={t.digits_ok && t.parity === 'even' ? 'is-win' : ''}>{t.digits_ok ? `${t.even_pct}%` : '-'}</td>
                                        <td className={t.digits_ok && t.parity === 'odd' ? 'is-win' : ''}>{t.digits_ok ? `${t.odd_pct}%` : '-'}</td>
                                        <td title={`${localize('up-up')} ${pct(t.only_up)}, ${localize('down-down')} ${pct(t.only_down)}`}>{pct(t.volatility)}</td>
                                        <td>{t.digits_ok && t.label ? t.label : localize('blocked: precision')}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            <div style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>
                {localize('Over / Under: the most appearing digit counts 2 points for its own side and the least appearing digit 1 point for the opposite side. Even / Odd: the higher % wins. Only Ups + Only Downs: both sides are bought together, the more volatile market is looked at first. No other entry filter is applied.')}
            </div>
        </div>
    );
};
