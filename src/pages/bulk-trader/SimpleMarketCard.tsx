import React from 'react';
import { localize } from '@deriv-com/translations';
import type { TSnapshotMap } from './analysis-types';

const shortName = (symbol: string) => symbol.replace(/^1HZ(\d+)V$/, 'V$1 (1s)');

/**
 * What the backend tracks per market, and nothing else: Even % and Odd % (the higher one is bought), the most and the least appearing digit
 * (they decide Over 4 / Under 5) and the volatility (recent tick moves vs the window average: at 1.25x or more Only Ups + Only Downs fire together).
 * Green = the basket the backend is sending for that market right now.
 */
export const SimpleMarketCard = ({ snapshots }: { snapshots: TSnapshotMap }) => {
    const symbols = Object.keys(snapshots)
        .filter(s => snapshots[s]?.run_bias?.digits)
        .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    return (
        <div className='ai-agent-panel__history ai-agent-panel__pairs'>
            <div className='ai-agent-panel__history-head'>
                <strong>{localize('What the backend tracks')}</strong>
            </div>
            {!symbols.length ? (
                <div>{localize('No data yet: deploy the new backend.')}</div>
            ) : (
                <div className='ai-agent-panel__history-scroll'>
                    <table className='ai-agent-panel__history-table'>
                        <thead>
                            <tr>
                                <th>{localize('Market')}</th>
                                <th>{localize('Even %')}</th>
                                <th>{localize('Odd %')}</th>
                                <th>{localize('Most / least digit')}</th>
                                <th>{localize('Volatility')}</th>
                                <th>{localize('Basket now')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {symbols.map(s => {
                                const rb = snapshots[s].run_bias;
                                const c = rb?.digits?.contracts;
                                const sigs = (snapshots[s].signals ?? []).filter(x => x.family === 'run_bias' && x.entry);
                                const names = sigs.map(x => (x as { pair_label?: string }).pair_label ?? x.label).join(' | ');
                                return (
                                    <tr key={s} title={rb?.precision_ok === false ? localize('Decimal precision unknown or inconsistent: digit entries are blocked') : ''}>
                                        <td>{shortName(s)}</td>
                                        <td>{c ? `${c.even.share.toFixed(1)}%` : '-'}</td>
                                        <td>{c ? `${c.odd.share.toFixed(1)}%` : '-'}</td>
                                        <td>{rb?.digits ? `${rb.digits.first.digit} / ${rb.digits.least.digit}` : '-'}</td>
                                        <td>{rb?.volatility ? `${rb.volatility.ratio.toFixed(2)}x` : '-'}</td>
                                        <td className={names ? 'is-win' : ''}>{rb?.precision_ok === false ? localize('blocked') : names || localize('waiting')}</td>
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
