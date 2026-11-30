# V3: two-contract baskets, ranked-digit selection, Only Ups + Only Downs, precision guard

Built on `digit-x-matrix-v2.zip`. The project was modified in place: same files, same architecture, same Deriv WebSocket, app ID, DEMO/REAL toggle, backend, settings and deployment files. No packages were added or changed.

## Where the logic lives (what was inspected first)
- `backend/src/runBias.js`: `basketFor`, `computeRunSignals`, `buildAudit`, `computeRunBias` (the backend decides which basket a signal is).
- `backend/src/digitFrequency.js`: the ranked digits and the existing frequency analysis.
- `backend/src/marketFeed.js`: the market precision (pip size).
- `src/pages/bulk-trader/autoPilotEngine.ts`: `basketSetup`, `_pickSignal`, `_enterBasket` (proposals-first buying).
- `src/pages/bulk-trader/AiAgentPanel.tsx`: the basket settings and text.

## Files changed
| File | Change |
|---|---|
| `backend/src/digitFrequency.js` | NEW exports `rankedBase()`, `baseOfDigit()`, `RANKED_MIN_MATCH`. The existing frequency analysis is untouched. |
| `backend/src/runBias.js` | Baskets are exactly 2 contracts (`basketFor(key)`, setups 1-5, shares 50/50). Digit basket chosen by `rankedBase`. New Only Ups + Only Downs candidate. Rise/Fall/third/cover removed from baskets. `checkPrecision()`; digit entries blocked on unknown or inconsistent precision. `replayBasket` replays the 2-leg basket. Audit record updated. |
| `backend/src/marketFeed.js` | Tracks which symbols' pip size Deriv confirmed (`pip_confirmed`) and passes it to `computeRunBias`. The fallback table is never treated as confirmed. |
| `src/pages/bulk-trader/autoPilotEngine.ts` | `BASKET_BASES` now 4 digit baskets + `only_ud`; `basketSetup(key)` builds 2 legs; `_enterBasket` risk check on the real proposals; first-leg trend rule skipped for baskets; log/diagnosis/audit text. |
| `src/pages/bulk-trader/AiAgentPanel.tsx` | Basket text updated; the "Differs cover" checkbox removed (a basket can no longer hold more than two contracts). The new Only Ups + Only Downs tick-box appears with the others. |
| `src/pages/bulk-trader/analysis-types.ts` | Comments only. |
| Tests | `backend/test/digitFrequency.check.mjs`, `backend/test/runBias.check.mjs`, `src/pages/bulk-trader/__tests__/basket.spec.ts` rewritten for the two-contract rules. |
| Docs | this file, `docs/BUY-LOGIC-PROMPT.md`, `FIXES-AND-SETUP.md`, `PROJECT-MEMORY.md`. |

## What changed, by your numbered requirement
1-2. **Exactly two contracts.** Even + Under 5 (1), Odd + Over 4 (2), Even + Over 4 (3), Odd + Under 5 (4). No third contract, no Rise/Fall leg, no Differs cover leg.
3. **Ranked digits decide.** The 1st, 2nd and 3rd most frequent digits are read in rank order; each belongs to one base; the base most of them qualify for wins (ties go to the better-ranked digit). At least 2 of the 3 must agree, otherwise no digit basket. 2, 4, 6 selects Even + Under 5. Support scores, favoured and strength are still computed and logged but no longer choose the basket. A 1-tick trigger remains: one of the basket's contracts (or its pair) must show 2 ticks in a row, once per run.
4-5. **Directional candidate and one basket per signal.** Only Ups + Only Downs (setup 5) is considered only when no digit basket was selected on that market, and only on strong momentum (confirmed trend, last 3 non-flat moves with it, 4 of the last 5 with it, a fresh 3-tick run). Rise + Fall was dropped completely, as you decided. The two basket types are never combined; if nothing qualifies the AI waits.
6. **Risk check on the real proposals.** Both contracts are priced first; all-or-nothing buying is kept. The AI logs cost, worst case (both lose = the whole total), one leg wins, both win. Only Ups + Only Downs is bought only when ONE winning leg pays more than the whole total stake (option A). Nothing says a basket guarantees a profit.
7. **Decimal precision.** One authoritative source: the pip size Deriv reports (`getPipSize`, confirmed by `active_symbols` or the tick frame). Digit entries need that confirmed pip size AND prices that print exactly that many decimals; trailing zeros are preserved by formatting at the reported precision. Unknown, unconfirmed (fallback table) or inconsistent precision blocks digit-based entries; Only Ups + Only Downs, which does not read digits, is not blocked.
8. **Martingale and recovery: not rewritten.** `_basketNext`, `_holdMarket`, the multiplier, steps, resets, partial-loss handling, same-market recovery, market switching, stop loss and take profit are unchanged (they judge the basket's net result and work for any number of legs). The loss-martingale, stay-on-market, market-switch and safe-plan specs pass unchanged.

## Things that touch stake exposure (please read)
- **Per-leg stake split is now 50/50** instead of 40/40/20 or 35/35/30. The TOTAL stake, the multiplier and the ladder are unchanged; only how the total is divided between contracts changed. This is the minimum change needed for two contracts.
- **The minimum total stake falls from 1.75 to 0.70** (two legs of 0.35). If your base stake was below 1.75 and was being raised automatically, the bot now trades a smaller total.
- **Opposing contracts rarely produce a "win".** In Only Ups + Only Downs at most one leg can win, and a Rise/Fall-style hedge loses a little every time. The ladder only resets on a net profit, so a series of "one leg wins, net negative" baskets keeps the total stake flat (partial loss) and does not reset. That is why Only Ups + Only Downs is gated on a net-profitable single win.

## Tests actually run (a Jest stand-in and Node; DEMO/offline only, no real trades, no network)
- `src/pages/bulk-trader/__tests__/basket.spec.ts`: 38 passed, 0 failed. Covers the 5 setups, 50/50 stakes and the 0.70 minimum, backend/frontend agreement, two buys in the same tick, proposals-before-buys, each missing/invalid/dear/no-profit proposal, the Only Ups + Only Downs net-profit gate, expired signal, market mismatch, balance, partial purchase (1 of 2 bought, then settlement), full-sweep/partial/profit/zero-net recovery behaviour, same-market recovery, old backend, diagnosis text.
- All 17 other frontend specs in `__tests__` pass (ai-trader-rules, bulk-contracts, edge-gate, entry-exit-ticks, fast-entry, follow-stream, header-balance, loss-martingale, market-switch, one-second-only, overlap-pairs, pairs-only, safe-plan, signal-entry, slow-internet, stay-on-market).
- `backend/test/digitFrequency.check.mjs`: passed (ranked digits including all 720 ordered triples, the 5 setups, pair and single paths, ranked-vs-support independence, precision blocking, Only Ups + Only Downs cases, your V10/V25/V50/V75/V100 snapshot windows).
- `backend/test/runBias.check.mjs`: passed (precision at 2/3/4 decimals with right, wrong and unknown pip sizes; 600 random markets: never more than one basket per look, always exactly 2 contracts, setup numbers match; the run printed 107 digit baskets, 44 Only Ups + Only Downs, 461 rejected).
- `backend/test/pairScan.check.mjs`: passed. `tsc` on the engine and types: no errors. The panel shows only the errors it already had (scss import, `connection` possibly null).
- Failed tests: none.

## Not tested / limitations
- No live Deriv session; the dashboard was not opened in a browser. The test suite checks that each basket buys, tracks and settles two contracts, which is what the dashboard reads.
- The full Jest suite, the production build, `ai-runtime.spec.tsx` and the Journal specs could not run here (packages not installed).
- A buy can still be refused after a valid quote; that is logged as "1 of 2 contracts bought" and the leg that went through is tracked.
- A rejected signal can be trimmed from the extras list the backend sends, so not every rejection reaches the log.
- Requiring 2 of the 3 most frequent digits to agree is my reading of "evaluate the ranked digits in order". It is one constant (`RANKED_MIN_MATCH`) in `digitFrequency.js`.
- Expect FEWER baskets than V2 when digits are spread out (no 2-of-3 agreement) or momentum is weak.

## Changes NOT made
Stake ladder, multiplier, steps, stop loss / take profit, same-market recovery, market-switch timeout, WebSocket integration, app ID, DEMO/REAL toggle, Hermes, dashboard, API routes, database, deployment config, file and function names (except the new ones), dependencies.

## Run in DEMO
1. Deploy the backend (Render) from this zip, then the frontend.
2. Log in with a DEMO account, AI tab, 2-contract basket on, small stake.
3. The activity log shows the 3-line signal record (digits, ranked, precision, chosen basket and why), the risk line, the proposals and the atomic result.

Profit is not guaranteed: every contract has a negative expected value (payout about 0.83-0.95x; break-even about 53-55% per leg).
