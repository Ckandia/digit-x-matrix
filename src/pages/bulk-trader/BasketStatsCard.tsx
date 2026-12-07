import React from 'react';
import { localize } from '@deriv-com/translations';
import type { TSnapshotMap } from './analysis-types';

const shortName = (symbol: string) => symbol.replace(/^1HZ(\d+)V$/, 'V$1 (1s)');
const SIDE: Record<string, string> = { even: 'Even', odd: 'Odd', over4: 'Over 4', under5: 'Under 5' };

/**
 * What the backend tracks for the baskets, per market (and nothing else): Over/Under = the most and least appearing digit, Even/Odd = the high % and low %,
 * Only Ups / Only Downs = the volatility (recent against the window). The last column is the basket the digits point to; Only Ups + Only Downs (both sides)
 * is available while the volatility is high.
 */
export const BasketStatsCard = ({ snapshots }: { snapshots: TSnapshotMap }) => {
    const symbols = Object.keys(snapshots)
        .filter(s => snapshots[s]?.basket_stats)
        .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    return (
        <div className='ai-agent-panel__history ai-agent-panel__pairs'>
            <div className='ai-agent-panel__history-head'>
                <strong>{localize('Basket stats (1-second markets)')}</strong>
            </div>
            {!symbols.length ? (
                <div>{localize('No data yet: the backend has not sent the basket stats (deploy the new backend).')}</div>
            ) : (
                <div className='ai-agent-panel__history-scroll'>
                    <table className='ai-agent-panel__history-table'>
                        <thead>
                            <tr>
                                <th>{localize('Market')}</th>
                                <th>{localize('Over/Under: most / least digit')}</th>
                                <th>{localize('Even/Odd: high % / low %')}</th>
                                <th>{localize('Volatility (recent / window)')}</th>
                                <th>{localize('Baskets')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {symbols.map(s => {
                                const st = snapshots[s].basket_stats!;
                                const blocked = snapshots[s].precision?.ok === false;
                                return (
                                    <tr key={s}>
                                        <td>{shortName(s)}</td>
                                        <td>
                                            {st.over_under.most.digit} ({st.over_under.most.pct}%) / {st.over_under.least.digit} ({st.over_under.least.pct}%) {'->'} {SIDE[st.over_under.side]}
                                        </td>
                                        <td title={`Even ${st.even_odd.even_pct}%, Odd ${st.even_odd.odd_pct}%`}>
                                            {SIDE[st.even_odd.high.side]} {st.even_odd.high.pct}% / {SIDE[st.even_odd.low.side]} {st.even_odd.low.pct}%
                                        </td>
                                        <td className={st.volatility.high ? 'is-win' : ''}>
                                            x{st.volatility.ratio} {st.volatility.high ? localize('high') : localize('low')}
                                        </td>
                                        <td title={blocked ? snapshots[s].precision?.reason ?? '' : ''}>
                                            {blocked ? localize('digits blocked') : `${SIDE[st.base.split('_')[0]]} + ${SIDE[st.base.split('_')[1]]}`}
                                            {st.volatility.high ? ` | ${localize('Only Ups + Only Downs')}` : ''}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};
