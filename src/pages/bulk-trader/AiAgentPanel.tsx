import React, { useEffect, useMemo, useRef, useState } from 'react';
import { localize } from '@deriv-com/translations';
import { useApiBase } from '@/hooks/useApiBase';
import { getActiveToken } from './tokenStorage';
import { DerivClientConnection } from './derivClient';
import { getFeedLagMs, getSignalSnapshots, useDigitSignals } from './useDigitSignals';
import { aiRuntime, aiSet, holdSignals, releaseRun, useAiRuntime, watchAccount } from './aiRuntime';
import {
    AutoPilotEngine,
    buildConfigFromPreset,
    ALL_FAMILY_KEYS,
    DEFAULT_MAX_LATENCY_MS,
    CONTRACT_FAMILIES,
    TRADE_PAIRS,
    ALL_PAIR_KEYS,
    ALL_BASKET_KEYS,
    RISK_PRESETS,
    TAutoPilotConfig,
    TAutoPilotEvent,
    TRiskLevel,
    EXPECTED_LOSS_PER_STAKE,
    SPREAD_PER_STAKE,
} from './autoPilotEngine';
import InfoNote from './InfoNote';
import { useStore } from '@/hooks/useStore';
import { MessageTypes } from '@/external/bot-skeleton';
import { getDurationTicks, mergeTradeRow } from './tradeHistory';
import type { TRecoveryMode } from './autoPilotEngine';
import { BasketStatsCard } from './BasketStatsCard';
import { LearningEngine, makeProfileId, TLearningMode } from './learningEngine';
import { keepScreenAwake } from './wakeLock';
import { loadLiveRules } from './contractRules';
import { CONTRACT_NOTES, playbookLines } from './tradingKnowledge';
import { activeAccount } from '../journal/derivMapping';
import { journalStore } from '../journal/journalStore';
import { labReport, suggestLimits, TLabRow } from './strategyLab';
import './ai-agent-panel.scss';

const RISK_LEVELS: { value: TRiskLevel; label: string }[] = [
    { value: 'conservative', label: 'Conservative' },
    { value: 'moderate', label: 'Moderate' },
    { value: 'aggressive', label: 'Aggressive' },
];

const AiAgentPanel = ({
    hasAcceptedRisk,
    onNeedsRiskAccept,
}: {
    hasAcceptedRisk: boolean;
    onNeedsRiskAccept: () => void;
}) => {
    const { snapshots } = useDigitSignals();
    const { run_panel, transactions, summary_card, journal } = useStore();
    const { isAuthorized, authData, activeLoginid } = useApiBase();
    const snapshotsRef = useRef(snapshots);
    useEffect(() => {
        snapshotsRef.current = snapshots;
    }, [snapshots]);

    // Run state lives in aiRuntime (module level), not in this component: switching to another tab unmounts
    // this panel, and the run must carry on and be here, intact, when you come back.
    const { status, stopReason, error, totalProfit, ladder, history, activity, config, riskLevel, learnMode } = useAiRuntime();
    const setStatus = aiSet.status;
    const setStopReason = aiSet.stopReason;
    const setError = aiSet.error;
    const setTotalProfit = aiSet.totalProfit;
    const setLadder = aiSet.ladder;
    const setHistory = aiSet.history;
    const setActivity = aiSet.activity;
    const setConfig = aiSet.config;
    const setRiskLevel = aiSet.riskLevel;
    const setLearnMode = aiSet.learnMode;
    const [balance, setBalance] = useState<number | null>(null);
    // The balance the risk-preset numbers (stake, stop loss, take profit) were built from. It is NOT
    // moved by every live balance tick, so editing a field is never overwritten mid-edit.
    const [presetBalance, setPresetBalance] = useState<number | null>(null);
    const [balanceLive, setBalanceLive] = useState(false);
    const [selfReviewOn, setSelfReviewOn] = useState(journalStore.selfReviewEnabled());
    const [connectedLoginid, setConnectedLoginid] = useState('');
    const [connectedType, setConnectedType] = useState('');
    const [currency, setCurrency] = useState('USD');


    const [learnInfo, setLearnInfo] = useState<ReturnType<LearningEngine['summary']> | null>(null);
    const [labRows, setLabRows] = useState<TLabRow[]>([]);
    const [limitNote, setLimitNote] = useState('');
    const { learnerRef, capStopLossRef, connectionRef, engineRef } = aiRuntime;
    const runLoginIdRef = useRef<string | null>(null);

    // A new snapshot from the backend: a waiting AI looks at it right now instead of at its next poll, so a signal is bought on the next tick.
    useEffect(() => {
        engineRef.current?.signalReceived();
    }, [snapshots, engineRef]);
    const is_running = status === 'running';
    const [latency, setLatency] = useState<number | null>(null);
    // The connection to Deriv, measured by the running AI: shown so a slow line is seen before it costs trades.
    useEffect(() => {
        if (!is_running) {
            setLatency(null);
            return;
        }
        const t = setInterval(() => setLatency(engineRef.current?.latencyMs() ?? null), 1500);
        return () => clearInterval(t);
    }, [is_running, engineRef]);

    const [connectError, setConnectError] = useState<string | null>(null);
    const [isConnecting, setIsConnecting] = useState(false);

    // Opens a trading connection for the account that is active in the app and wires its LIVE
    // balance stream into the panel. Used by the first connect, by a header account switch, and by Start.
    const bindBalance = React.useCallback((connection: DerivClientConnection) => {
        connection.onBalance = (b, c) => {
            setBalance(b);
            setCurrency(c || 'USD');
            setBalanceLive(true);
            setPresetBalance(prev => prev ?? b);
        };
    }, []);

    const openConnection = React.useCallback(async (token: string) => {
        const connection = new DerivClientConnection(token);
        bindBalance(connection);
        const auth = await connection.connect();
        setBalance(auth.authorize.balance ?? 0);
        setCurrency(auth.authorize.currency || 'USD');
        setBalanceLive(connection.balanceLive);
        setConnectedLoginid(auth.authorize.loginid);
        setConnectedType(auth.authorize.type || '');
        setPresetBalance(prev => prev ?? (auth.authorize.balance ?? 0));
        return connection;
    }, [bindBalance]);

    // Opens this tab's own trading connection and reads the balance. Errors
    // are shown (not swallowed) so "not connected" always says why.
    const connectAccount = React.useCallback(async () => {
        const token = getActiveToken();
        if (!token) {
            setConnectError(localize('No active login found. Log in with your Deriv account first.'));
            return;
        }
        setIsConnecting(true);
        setConnectError(null);
        try {
            connectionRef.current?.close();
            connectionRef.current = await openConnection(token);
        } catch (err) {
            setConnectError(err instanceof Error ? err.message : localize('Could not connect to Deriv.'));
        } finally {
            setIsConnecting(false);
        }
    }, [openConnection]);

    useEffect(() => {
        aiRuntime.mounted += 1;
        const live_connection = connectionRef.current;
        if (engineRef.current?.isRunning && live_connection) {
            // The run kept going while this tab was closed: pick it up again instead of opening a second
            // connection (which would also drop the one the run is trading on).
            bindBalance(live_connection);
            const info = live_connection.accountInfo;
            if (info) {
                setBalance(info.balance ?? 0);
                setCurrency(info.currency || 'USD');
                setBalanceLive(live_connection.balanceLive);
                setConnectedLoginid(info.loginid);
                setConnectedType(info.type || '');
                setPresetBalance(prev => prev ?? (info.balance ?? 0));
            }
        } else {
            connectAccount();
        }
        return () => {
            aiRuntime.mounted -= 1;
            if (engineRef.current?.isRunning) {
                // Leaving the tab never stops a run. Just stop this (unmounted) panel listening for balance ticks.
                if (connectionRef.current) connectionRef.current.onBalance = null;
            } else if (aiRuntime.get().status !== 'connecting') {
                connectionRef.current?.close();
                connectionRef.current = null;
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Show what the learner knows as the run progresses (and again when the tab is reopened).
    useEffect(() => {
        if (learnerRef.current) setLearnInfo(learnerRef.current.summary());
    }, [ladder, totalProfit]); // eslint-disable-line react-hooks/exhaustive-deps

    // While the AI runs, re-read the real balance from Deriv every few seconds and right after each trade. The balance
    // stream's callback can go quiet during a run (it is detached when this tab is left and re-attached on return,
    // and a stream can stall), which left the number frozen until the run stopped. This does not depend on it.
    useEffect(() => {
        if (status !== 'running') return;
        let alive = true;
        const refresh = async () => {
            const conn = connectionRef.current;
            if (!conn?.isReady) return;
            if (!conn.onBalance) bindBalance(conn); // re-attach if something detached it
            const value = await conn.refreshBalance();
            if (alive && value != null) {
                setBalance(value);
                setBalanceLive(true);
            }
        };
        void refresh();
        const timer = setInterval(() => void refresh(), 5000);
        return () => {
            alive = false;
            clearInterval(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, ladder.length]);

    // After a run ends, rebuild the risk preset from the account's balance as it is now.
    useEffect(() => {
        if (status === 'stopped') setPresetBalance(connectionRef.current?.accountInfo?.balance ?? null);
    }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

    // If our own connection couldn't read a balance, fall back to the one the
    // main app already has for the active account so presets still show.
    useEffect(() => {
        if (balance == null && typeof authData?.balance === 'number') {
            setBalance(authData.balance);
            setCurrency(authData.currency || 'USD');
            setPresetBalance(prev => prev ?? authData.balance);
        }
    }, [authData, balance]);

    // The user switched account (demo <-> real) in the header. This panel's connection is bound to the
    // account it opened with, so left alone it would show and trade on the OLD account. A running AI
    // is stopped (it must never carry on trading on a different account than the one on screen);
    // then the panel reconnects to the new account and starts learning from that account's own record.
    const lastLoginidRef = useRef(activeLoginid);
    useEffect(() => {
        const previous = lastLoginidRef.current;
        lastLoginidRef.current = activeLoginid;
        const conn = connectionRef.current;
        const bound = conn?.accountInfo?.loginid;
        if (!activeLoginid || !bound || activeLoginid === bound) return;
        // Coming back to this tab (the panel was re-created) is NOT an account switch: a run that kept going
        // while another tab was open must never be stopped by it. Only a change made while this panel is on screen counts.
        if (engineRef.current?.isRunning && previous === activeLoginid) return;
        if (engineRef.current?.isRunning) engineRef.current.stop('the active account was switched in the header');
        learnerRef.current = null;
        setPresetBalance(null);
        setBalanceLive(false);
        void connectAccount();
    }, [activeLoginid, connectAccount]);

    // Recompute the preset's numbers whenever the level or balance changes,
    // as long as nothing is running — this intentionally overwrites any
    // manual edits, since picking a preset is "start over from here."
    useEffect(() => {
        if (is_running || presetBalance == null) return;
        const preset_config = buildConfigFromPreset(riskLevel, presetBalance);
        capStopLossRef.current = preset_config.stop_loss; // the hard cap the AI may never exceed
        setConfig(preset_config);
    }, [riskLevel, presetBalance, is_running]);

    const updateField = (key: keyof TAutoPilotConfig, value: number) => {
        setConfig(prev => (prev ? { ...prev, [key]: value } : prev));
    };

    const handleEngineEvent = (event: TAutoPilotEvent) => {
        if (event.phase === 'started') {
            setStatus('running');
            keepScreenAwake('ai', true);
            setLadder([]);
            setTotalProfit(0);
        } else if (event.phase === 'entering' && event.symbol && event.contract_type) {
            setLadder(prev => [
                ...prev,
                {
                    step: event.step || 1,
                    symbol: event.symbol!,
                    label: event.label || event.contract_type!,
                    stake: event.stake || 0,
                    tag: event.tag,
                },
            ]);
        } else if (event.phase === 'settled') {
            setLadder(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last) {
                    last.result = event.result;
                    last.profit = event.profit;
                }
                return next;
            });
            setTotalProfit(event.total_profit ?? 0);
        } else if (event.phase === 'stopped') {
            setStatus('stopped');
            keepScreenAwake('ai', false);
            setStopReason(event.reason);
            journal.pushMessage(`AI auto-pilot stopped: ${event.reason ?? 'no reason given'}`, MessageTypes.NOTIFY);
            releaseRun();
        } else if (event.phase === 'error') {
            setStatus('error');
            keepScreenAwake('ai', false);
            setError(event.error || 'Something went wrong.');
            releaseRun();
        }
    };

    const handleStart = async () => {
        setError(null);
        setStopReason(undefined);
        if (!hasAcceptedRisk) {
            onNeedsRiskAccept();
            return;
        }
        if (!config) {
            setError(localize('Still reading your account balance — try again in a moment.'));
            return;
        }
        const token = getActiveToken();
        if (!token) {
            setError(localize('No active session token found. Please log in again.'));
            return;
        }

        setStatus('connecting');
        try {
            runLoginIdRef.current = activeLoginid ?? connectedLoginid ?? null;
            let connection = connectionRef.current;
            const on_wrong_account = !!activeLoginid && !!connection?.accountInfo && connection.accountInfo.loginid !== activeLoginid;
            if (!connection || !connection.isReady || on_wrong_account) {
                connection?.close();
                connection = await openConnection(token);
                connectionRef.current = connection;
                learnerRef.current = null;
            }
            if (activeLoginid && connection.accountInfo && connection.accountInfo.loginid !== activeLoginid) {
                connection.close();
                connectionRef.current = null;
                throw new Error(
                    localize('The AI connected to account {{ai}} but the header shows {{shown}}. Not starting, so it cannot trade on the wrong account.', {
                        ai: connection.accountInfo.loginid,
                        shown: activeLoginid,
                    })
                );
            }
            // Read the real balance right before trading, so the AI never works from a stale number.
            const live_balance = await connection.refreshBalance();
            if (live_balance != null) setBalance(live_balance);
            if (live_balance == null && !connection.balanceLive) {
                throw new Error(localize('Could not read your live account balance from Deriv. Try again in a moment.'));
            }
            const trade_currency = connection.accountInfo?.currency || currency;

            await loadLiveRules(Object.keys(snapshotsRef.current));
            if (!learnerRef.current) {
                const learner = new LearningEngine(await makeProfileId(connection.accountInfo?.loginid || activeLoginid || 'account'), learnMode);
                await learner.syncFromBackend();
                learnerRef.current = learner;
            }
            learnerRef.current.mode = learnMode;
            setLearnInfo(learnerRef.current.summary());

            const journal_account = connection.accountInfo?.loginid || activeLoginid || activeAccount();
            const logLine = (kind: 'info' | 'success' | 'error', message: string) => {
                setActivity(prev => [{ ts: Date.now(), kind, text: message }, ...prev].slice(0, 40));
                journal.pushMessage(
                    message,
                    kind === 'error' ? MessageTypes.ERROR : kind === 'success' ? MessageTypes.SUCCESS : MessageTypes.NOTIFY
                );
            };
            const engine = new AutoPilotEngine(
                connection,
                trade_currency,
                config,
                getSignalSnapshots,
                handleEngineEvent,
                learnerRef.current,
                {
                    onContract: contract => {
                        // Guard: ignore contract updates that belong to a run started on a different account.
                        const start_login = runLoginIdRef.current;
                        if (start_login && activeLoginid && start_login !== activeLoginid) return;
                        setHistory(prev => mergeTradeRow(prev, contract));
                        const c = { ...contract, id: contract.id ?? contract.contract_id };
                        transactions.onBotContractEvent(c as never);
                        summary_card.onBotContractEvent(c as never);
                        run_panel.onBotContractEvent(c as never);
                    },
                    onLog: logLine,
                    // Every settled trade goes into the journal with the AI's own context, so it can review itself.
                    onSettled: s => {
                        const start_login = runLoginIdRef.current;
                        if (start_login && activeLoginid && start_login !== activeLoginid) return;
                        journalStore.addAi(
                            {
                                id: s.contract_id,
                                account: journal_account,
                                symbol: s.symbol,
                                type: s.contract_type,
                                stake: s.stake,
                                payout: s.payout,
                                profit: s.profit,
                                buy_ts: s.buy_ts,
                                sell_ts: s.sell_ts,
                                ticks: s.duration_ticks,
                                source: 'ai',
                            },
                            { strategy: s.strategy, step: s.step, base_stake: s.base_stake, mode: s.mode, confidence: s.confidence, tag: s.tag }
                        );
                    },
                    // Before each pick the AI consults its own record: skip proven losers, rank lagging ones lower.
                    gate: () => journalStore.gate(journal_account),
                    feedLagMs: getFeedLagMs,
                }
            );
            run_panel.run_id = `ai-${Date.now()}`;
            run_panel.toggleDrawer(true);
            journal.pushMessage('AI auto-pilot started', MessageTypes.NOTIFY);
            engineRef.current = engine;
            // Start by reading out what the AI concluded about its own past trades.
            if (journalStore.selfReviewEnabled()) {
                journalStore
                    .review(journal_account)
                    .lines.slice(0, 3)
                    .forEach(line => logLine('info', `Self-review: ${line}`));
            }
            holdSignals(); // the run keeps its own hold on the live signals, so leaving this tab does not starve it
            watchAccount();
            engine.start();
        } catch (err) {
            setStatus('error');
            setError(err instanceof Error ? err.message : localize('Could not connect to Deriv.'));
        }
    };

    const handleStop = () => engineRef.current?.stop('stopped by user');

    // --- Digit Galaxy (live scan grid) ---
    const GALAXY_FAMILIES = [
        { key: 'even_odd', label: 'Even / Odd', pick: (s: any) => (s.signals || []).find((x: any) => x.contract_type === 'DIGITEVEN' || x.contract_type === 'DIGITODD') },
        { key: 'over_under', label: 'Over / Under', pick: (s: any) => (s.signals || []).find((x: any) => x.contract_type === 'DIGITOVER' || x.contract_type === 'DIGITUNDER') },
        { key: 'matches_differs', label: 'Matches / Differs', pick: (s: any) => (s.signals || []).find((x: any) => x.contract_type === 'DIGITMATCH' || x.contract_type === 'DIGITDIFF') },
        { key: 'rise_fall', label: 'Rise / Fall', pick: (s: any) => (s.signals || []).find((x: any) => x.contract_type === 'CALL' || x.contract_type === 'PUT') },
        { key: 'runs', label: 'Only Ups / Downs', pick: (s: any) => (s.signals || []).find((x: any) => x.contract_type === 'RUNHIGH' || x.contract_type === 'RUNLOW') },
    ] as const;
    type TGalaxyFamily = (typeof GALAXY_FAMILIES)[number]['key'];
    const [selectedSymbol, setSelectedSymbol] = useState<string>('1HZ10V');
    const [selectedFamily, setSelectedFamily] = useState<TGalaxyFamily>('even_odd');
    const galaxyMarkets = Object.keys(snapshots || {}).filter(s => /^1HZ\d+V$/.test(s)).sort((a,b)=> (parseInt(a.replace(/\D/g,''))||0)-(parseInt(b.replace(/\D/g,''))||0));
    const marketList = galaxyMarkets.length ? galaxyMarkets : ['1HZ10V','1HZ15V','1HZ25V','1HZ30V','1HZ50V','1HZ75V','1HZ90V','1HZ100V'];
    const familyToContract = (family: TGalaxyFamily, snap: any): { label: string; pct: number | null; basis: string } => {
        const sig = GALAXY_FAMILIES.find(f=>f.key===family)?.pick(snap) as any;
        if (sig) {
            const pct = typeof sig.confidence === 'number' ? Math.max(0, Math.min(100, 50 + sig.confidence / 2)) : null;
            return { label: sig.label || sig.contract_type || '?', pct, basis: sig.basis || localize('Live signal') };
        }
        // fallback from digit stats
        const st = snap?.stats;
        if (st && (family === 'even_odd' || family === 'over_under')) {
            const even = (st.digit_percentages||[]).reduce((a:number,p:number,i:number)=>a+(i%2===0?(p||0):0),0);
            if (family === 'even_odd') {
                const side = even >= 50 ? localize('Even') : localize('Odd');
                return { label: side, pct: Math.max(even, 100-even), basis: localize('From recent ticks') };
            }
            const over = (st.digit_percentages||[]).reduce((a:number,p:number,i:number)=>a+(i>4?(p||0):0),0);
            const side = over >= 50 ? localize('Over 4') : localize('Under 5');
            return { label: side, pct: Math.max(over,100-over), basis: localize('From recent ticks') };
        }
        return { label: '?', pct: null, basis: localize('Waiting for ticks?') };
    };
    const selectedSnap = (snapshots as any)[selectedSymbol] || {};
    const selectedCell = familyToContract(selectedFamily, selectedSnap);
    const sessionTrades = closed.length;
    const sessionPL = closed.reduce((a,r)=>a + (r.profit||0), 0);
    const marketLabel = (s:string) => `Volatility ${s.replace(/\D/g,'')} (1s)`;

    // When the user taps a grid cell, load that family into the trading config (UI-only selection feeding existing config).
    useEffect(() => {
        if (!config || is_running) return;
        const map: Record<string, string> = { even_odd: 'even_odd', over_under: 'over_under', rise_fall: 'rise_fall', runs: 'only_ups_downs' };
        const mapped = map[selectedFamily];
        if (mapped) {
            setConfig(prev => (prev ? { ...prev, contract_families: [mapped] } : prev));
        }
        // matches/differs has no direct family toggle in the engine; leave existing families.
    }, [selectedFamily, is_running]); // eslint-disable-line react-hooks/exhaustive-deps

    const closed = history.filter(r => !r.open);

    const bar = useMemo(() => {
        if (!config) return null;
        const span = config.stop_loss + config.take_profit;
        const marker_pct = span > 0 ? (config.stop_loss / span) * 100 : 50;
        const loss_pct = totalProfit < 0 ? clampPct((-totalProfit / config.stop_loss) * marker_pct) : 0;
        return { marker_pct, loss_pct };
    }, [config, totalProfit]);

    return (
        <section className='ai-agent-panel ai-galaxy'>
            <div className='ai-galaxy__layout'>
                <div className='ai-galaxy__board'>
                    <div className='ai-galaxy__header'>
                        <div className='ai-galaxy__spinner' aria-hidden='true' />
                        <div>
                            <h1 className='ai-galaxy__title'>{localize('Digit Galaxy')}</h1>
                            <div className='ai-galaxy__subtitle'>
                                {localize('Scanning {{m}} markets (1s) ? {{f}} contract families at once', { m: marketList.length, f: GALAXY_FAMILIES.length })} ? {localize('live data')}
                            </div>
                        </div>
                    </div>

                    <div className='ai-galaxy__grid-head'>
                        <span>{localize('Market')}</span>
                        {GALAXY_FAMILIES.map(f => <span key={f.key}>{localize(f.label)}</span>)}
                    </div>

                    <div className='ai-galaxy__rows'>
                        {marketList.map(symbol => {
                            const snap = (snapshots as any)[symbol] || {};
                            const activeRow = symbol === selectedSymbol;
                            return (
                                <div key={symbol} className='ai-galaxy__row'>
                                    <div className='ai-galaxy__market'>
                                        <span className={`ai-galaxy__dot ${activeRow ? 'is-active' : ''}`} />
                                        <span>{marketLabel(symbol)}</span>
                                    </div>
                                    {GALAXY_FAMILIES.map(f => {
                                        const cell = familyToContract(f.key, snap);
                                        const selected = activeRow && selectedFamily === f.key;
                                        return (
                                            <button
                                                type='button'
                                                key={f.key}
                                                className={`ai-galaxy__cell ${selected ? 'is-selected' : ''}`}
                                                onClick={() => { setSelectedSymbol(symbol); setSelectedFamily(f.key); }}
                                            >
                                                <span className='ai-galaxy__cell-side'>{cell.label}</span>
                                                <span className='ai-galaxy__cell-pct'>{cell.pct != null ? `${cell.pct.toFixed(0)}%` : '?'}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            );
                        })}
                    </div>

                    <div className='ai-galaxy__note'>
                        {localize('Percentages are past ticks, not win chances. Payouts differ by contract. Trading involves risk.')} {localize('Powered by Deriv.')}
                    </div>
                </div>

                <div className='ai-galaxy__panel'>
                    <h2 className='ai-galaxy__panel-title'>{localize('Trading panel')}</h2>

                    <div className='ai-galaxy__selected'>
                        <div className='ai-galaxy__selected-market'>{marketLabel(selectedSymbol)}</div>
                        <div className='ai-galaxy__selected-side'>{selectedCell.label}</div>
                        <div className='ai-galaxy__selected-share'>{selectedCell.pct != null ? localize('Seen {{p}}% in recent ticks', { p: selectedCell.pct.toFixed(0) }) : selectedCell.basis}</div>
                    </div>

                    {error && <div className='ai-agent-panel__error'>{error}</div>}

                    <div className='ai-galaxy__field'>
                        <span className='ai-galaxy__field-label'>{localize('Stake (USD)')}</span>
                        <input
                            type='number'
                            className='ai-galaxy__input'
                            value={config?.stake ?? ''}
                            step={0.01}
                            disabled={is_running || !config}
                            onChange={e => updateField('stake', Number(e.target.value))}
                        />
                    </div>

                    <div className='ai-galaxy__field'>
                        <span className='ai-galaxy__field-label'>{localize('Duration (ticks)')}</span>
                        <input type='number' className='ai-galaxy__input' value={1} disabled readOnly />
                        <span className='ai-galaxy__field-hint'>{localize('Fixed to 1 tick for this mode.')}</span>
                    </div>

                    <div className='ai-galaxy__field-row'>
                        <div className='ai-galaxy__field'>
                            <span className='ai-galaxy__field-label'>{localize('Take profit')}</span>
                            <input
                                type='number'
                                className='ai-galaxy__input'
                                value={config?.take_profit ?? ''}
                                step={0.01}
                                disabled={is_running || !config}
                                onChange={e => updateField('take_profit', Number(e.target.value))}
                            />
                        </div>
                        <div className='ai-galaxy__field'>
                            <span className='ai-galaxy__field-label'>{localize('Stop loss')}</span>
                            <input
                                type='number'
                                className='ai-galaxy__input'
                                value={config?.stop_loss ?? ''}
                                step={0.01}
                                disabled={is_running || !config}
                                onChange={e => updateField('stop_loss', Number(e.target.value))}
                            />
                        </div>
                    </div>

                    <div className='ai-galaxy__account'>
                        <span className={`ai-agent-panel__dot ai-agent-panel__dot--${connectionRef.current?.isReady ? 'on' : 'off'}`} />
                        <span>
                            {connectionRef.current?.isReady
                                ? `${localize('Connected')} ? ${connectedLoginid || activeLoginid || '?'}`
                                : (isConnecting ? localize('Connecting?') : (connectError || localize('Not connected')))}
                        </span>
                        {!connectionRef.current?.isReady && !isConnecting && (
                            <button type='button' className='ai-agent-panel__retry' onClick={connectAccount}>{localize('Retry')}</button>
                        )}
                    </div>

                    <button
                        type='button'
                        className={`ai-galaxy__toggle ${is_running ? 'is-running' : ''}`}
                        disabled={status === 'connecting' || (!is_running && !config)}
                        onClick={() => (is_running ? handleStop() : handleStart())}
                    >
                        {status === 'connecting' ? localize('Starting?') : is_running ? localize('Stop bot') : localize('Start bot')}
                    </button>

                    <div className='ai-galaxy__session'>
                        <div>{localize('Session')}: {sessionTrades} {localize('trades')}</div>
                        <div>{localize('Profit / loss')}: <span className={sessionPL >= 0 ? 'is-win' : 'is-loss'}>{sessionPL >= 0 ? '+' : ''}{sessionPL.toFixed(2)} USD</span></div>
                        {balance != null && <div className='ai-galaxy__session-balance'>{localize('Balance')}: {currency} {balance.toFixed(2)} {balanceLive ? `(${localize('live')})` : ''}</div>}
                    </div>

                    <div className='ai-galaxy__disclaimer'>
                        {localize('Trading involves risk. Past signals do not predict future results.')} {localize('Powered by Deriv.')}
                    </div>
                </div>
            </div>
        </section>
    );
};

const clampPct = (value: number) => Math.max(0, Math.min(100, value));

const FieldBox = ({
    label,
    value,
    step = 0.01,
    disabled,
    onChange,
}: {
    label: string;
    value: number;
    step?: number;
    disabled?: boolean;
    onChange: (value: number) => void;
}) => (
    <div className='ai-agent-panel__field'>
        <span className='ai-agent-panel__field-label'>{label}</span>
        <input
            type='number'
            className='ai-agent-panel__field-input'
            value={value}
            step={step}
            disabled={disabled}
            onChange={e => onChange(Number(e.target.value))}
        />
    </div>
);

export default AiAgentPanel;
