import React, { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import { useStore } from '@/hooks/useStore';
import AiAgentPanel from '../bulk-trader/AiAgentPanel';
import './ai-trader.scss';

// The AI auto-trader's own tab. Trading logic lives in
// ../bulk-trader/autoPilotEngine.ts; this page hosts the panel plus the
// risk acknowledgement it requires.
const AiTrader = () => {
    const [hasAcceptedRisk, setHasAcceptedRisk] = useState(false);
    const { run_panel } = useStore();

    return (
        <div className={`ai-trader ${run_panel.is_drawer_open ? 'ai-trader--drawer-open' : ''}`}>
            <label className={`ai-trader__risk ${hasAcceptedRisk ? 'ai-trader__risk--accepted' : ''}`}>
                <input
                    type='checkbox'
                    checked={hasAcceptedRisk}
                    onChange={e => setHasAcceptedRisk(e.target.checked)}
                />
                <span>
                    {localize(
                        'I understand the AI auto-trader places real trades on my active account, reverse martingale increases the stake after wins, and past signals do not predict future results. I can lose my whole balance.'
                    )}
                </span>
            </label>
            <AiAgentPanel
                hasAcceptedRisk={hasAcceptedRisk}
                onNeedsRiskAccept={() =>
                    document.querySelector('.ai-trader__risk')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
            />
        </div>
    );
};

export default observer(AiTrader);
