# V2: market-aware basket selection + directional contract fix

## No entry filters: the baskets track three things (latest change)
Files changed: `backend/src/runBias.js`, `backend/src/marketFeed.js`, `src/stores/journal-store.ts` (one option), `autoPilotEngine.ts`, `AiAgentPanel.tsx`, `analysis-types.ts`, new `BasketTrackingCard.tsx`, and the tests (`basket.spec.ts`, `digitFrequency.check.mjs`, `runBias.check.mjs`).
- **What the backend tracks for the baskets, and nothing else** (`basketTrack`, `simpleBasketSignals`): Over 4 / Under 5 = the MOST appearing and the LEAST appearing digit (the most appearing digit is 2 points for its own side, the least appearing digit 1 point for the opposite side); Even / Odd = the HIGH % and the LOW % (the higher share wins; a tie follows the most appearing digit); Only Ups + Only Downs = the VOLATILITY (share of 2-tick windows where the price moved the same way twice: up-up plus down-down). The two digit answers make the digit basket (Even + Under 5, Odd + Over 4, Even + Over 4, Odd + Under 5, setups 1-4). Every market sends one digit basket (an entry) and one Only Ups + Only Downs candidate (both sides, 2 ticks, setup 5) on every tick. The snapshot carries `basket_track` for the AI tab.
- **Entry filters removed:** no run of ticks to wait for, no minimum bias or strength (preset `min_confidence` is 0), no replay veto, no expected-result floor, no sweep limit. The floors still exist as OPTIONAL settings (`basket_min_ev`, `basket_min_ev_only_ups_downs`, `basket_max_sweep`), off unless set. What remains is sanity, not a market filter: each price must be a real proposal with a payout above its cost; a win on Only Ups + Only Downs must pay more than both contracts cost; the combined cost must fit inside the stop loss still available; a signal older than 1.5 s is not bought; digit baskets are blocked when the market precision is unknown or inconsistent; the connection guard is unchanged.
- **Rise + Fall is no longer tracked** (not sent, not offered in the tick-list). The pairs-only mode and the other non-basket modes keep their own signals untouched (pair signals carry no basket fields now).
- **Speed:** nothing is logged between a signal and its buy any more (proposals are requested first, the buys go out, then the journal lines are written; one short line per candidate, the full record only for the basket that was bought). The journal saved its whole history (up to 5000 messages, compressed) after EVERY line, about a second per line on a long session: it now saves at most once per second (`journal-store.ts`, `{ delay: 1000 }`).
- **AI tab:** new card "What the baskets track" (most / least appearing digit, Over / Under, Even %, Odd %, volatility, the digit basket) replaces the Run bias and Pair frequency tables (their files are untouched, only no longer shown); the disabled cover-contract control is gone; Rise + Fall is not in the basket tick-list; the basket explanation is rewritten.
- **Martingale / recovery:** unchanged. Switch-only-in-profit and the Only Ups + Only Downs priority from the previous change are unchanged.
- **Risk, in one line:** every contract pays less than 2x, so with no filters the baskets lose a little on average on every trade and the Martingale multiplies that.


## Switch market only in profit + Only Ups + Only Downs priority (latest change)
Files changed: `src/pages/bulk-trader/autoPilotEngine.ts`, `AiAgentPanel.tsx`, `__tests__/basket.spec.ts` (17 tests added). Nothing else.
- **Switch only in profit** (`switch_only_in_profit`, on in the presets, checkbox in the AI tab). The AI leaves the market it is trading only when the runs it has made ON THAT MARKET since it started there are in overall profit (net result above 0). Until then it takes only that market's entries, however long that takes. Neither the recovery wait (`switch_wait_seconds`) nor `switch_after_losses` can move it, and it applies to every mode, not just baskets. When the runs are in profit it may switch to the best entry on any market; the new market starts its own count (baseline = what the session had made when the first contract was bought there). A net of exactly 0 is not yet "in profit". The waiting message names the market and its result. Stop loss and take profit still end the session as before. First purchase of a session can be on any market.
- **Only Ups + Only Downs priority** (`prioritise_only_ups_downs`, on in the presets, checkbox in the AI tab, basket mode). Its candidate is looked at first across markets and, among the baskets that qualify, it is bought first, then the digit basket, then Rise + Fall. It still has to qualify (real proposals: a win must pay more than both contracts cost; expected result at the real payouts not below `basket_min_ev`; sweep risk; loss limit). Priority is not a relaxation of those checks.
- **Martingale / recovery:** `_basketNext`, `_holdMarket` and the settlement code are unchanged. The only line added near them is one call at the top of `_watch` that records which market a bought contract belongs to.
- Both settings are off when undefined, so older saved configurations behave as before.


## Two-contract baskets (latest change)
Targeted edits to the existing project; nothing was rebuilt. Files changed: `backend/src/digitFrequency.js`, `backend/src/runBias.js`, `backend/src/marketFeed.js`, `src/pages/bulk-trader/autoPilotEngine.ts`, `AiAgentPanel.tsx`, `backend/package.json` (one script added), and the tests (`basket.spec.ts`, `digitFrequency.check.mjs`, `runBias.check.mjs`, new `marketFeedPrecision.check.mjs`).
- **Exactly two contracts per basket.** The directional third contract, its momentum / drift choice, the NO DIRECTION rejection and the Differs cover contract are gone from basket execution. Stake split is 50/50 of the total stake. The `basket_cover` setting still loads but is ignored (its checkbox is shown disabled).
- **Digit baskets: Even + Under 5, Odd + Over 4, Even + Over 4, Odd + Under 5 (setups 1-4)**, chosen by the RANKED digits (`preferredBase`): the 1st, 2nd and 3rd most frequent digits are evaluated in order; each digit belongs to exactly one basket (0,2,4 / 5,7,9 / 6,8 / 1,3) and the basket holding most of them wins (leading 2, 4, 6 -> Even + Under 5). If all three point to different baskets the highest-ranked digit decides. The independent support scores and the least frequent digit are still computed and reported, they no longer pick the basket. A basket opens when 2 ticks in a row favour EITHER of its two contracts.
- **Directional baskets: Only Ups + Only Downs (setup 5, 2 ticks each) and Rise + Fall (setup 6, 1 tick each)** are sent by the backend as CANDIDATES only (`entry` stays false, `basket_candidate` true), so pairs-only and single-contract modes can never buy them.
- **ONE basket, or none.** The AI prices both legs of every candidate on the chosen market with Deriv's real proposals (`evaluateBasket`) and buys the best qualifying one. A candidate qualifies when: (1) for the directional baskets, a single win pays more than BOTH contracts cost (Rise + Fall about 1.95 back on a 2.00 cost never passes); (2) the expected result, from outcome frequencies MEASURED on that market and the real payouts, is at least `basket_min_ev` (default 0); (3) both contracts did not lose together more often than `basket_max_sweep` (default 60%); (4) the combined cost fits inside the stop loss still available. None qualifies = it waits. Rejected directional baskets are not priced again for 10 s (30 s for the cover rule).
- **Decimal precision, one source:** Deriv's pip size (active_symbols / tick frame), recorded with where it came from (`pip_source`). The decimals the prices print are only a cross-check. Digit-based signals (digit family, digit contracts, every pair and basket with a digit leg) are blocked, not guessed, when the pip size is unknown, only the built-in fallback, or disagrees with the prices. The last digit is read after padding back to the pip size (trailing zeros restored). If Deriv changes a pip size, the digit window is rebuilt from the stored prices. The snapshot carries `precision`. The snapshot cache key now includes the precision.
- **Martingale / recovery / stop-loss / take-profit / market switching: not modified.** `_basketNext`, `_holdMarket`, `_watch`, the settlement code and everything after `_enterBasket` are byte-identical to the original. The ladder still works on the TOTAL stake.
- **Consequence to know about:** with two legs the smallest total that gives each contract Deriv's 0.35 minimum is 0.70 (it was 1.17 / 1.75 with a 15-30% third leg). A base stake between 0.70 and those old floors is no longer raised.
- **Not run:** the full jest suite, the TypeScript build, a demo-account session. See the final report.


Built on the previous zip (`digit-x-matrix-single.zip`). Nothing was rebuilt; only the logic below changed.

## 1. Weaknesses found in the code before changing it
1. **The third contract was invented.** With no confirmed trend the backend used the last tick's move, and with no move at all "bullish". Strong momentum only needed a trend plus 3 ticks, not 4 of the last 5.
2. **The basket was not all-or-nothing.** The AI sent its buys directly and in parallel with no pricing step, so a refusal on one leg after the others went through left a partial basket. The old pair path had a pricing step, the basket did not.
3. **The frontend could reinterpret the signal.** It fell back to the `trend` field when `basket_direction` was missing and accepted a signal with no `basket_setup`.
4. **No per-signal explanation.** Nothing recorded digits, key digits, support, direction class, last 5 moves or the setup for a bought or rejected signal.
5. Verified, not a bug: the digit calculation (ranking, recency tie-break, least-digit tie-break, support, favoured, share tie-break, 300-tick window, strength) was already correct. It now has tests against your snapshot.

## 2. Files changed
- `backend/src/runBias.js`: `classifyDirection`, `buildAudit`, direction used by the pair and single-contract paths; `basketDirection` (last-tick fallback) removed.
- `backend/src/digitFrequency.js`: `ranked` in the result; new `preferredBase()`. The calculation itself is untouched.
- `src/pages/bulk-trader/autoPilotEngine.ts`: backend-only direction and setup, proposals-first purchase, audit logging, rejected-signal logging.
- `src/pages/bulk-trader/AiAgentPanel.tsx`: explanation text.
- Tests: `backend/test/digitFrequency.check.mjs`, `backend/test/runBias.check.mjs`, `src/pages/bulk-trader/__tests__/basket.spec.ts`.
- Docs: this file, `docs/BUY-LOGIC-PROMPT.md`, `FIXES-AND-SETUP.md`, `PROJECT-MEMORY.md`.

## 3. Logic changed
**Direction of the third contract** (`classifyDirection`, backend only). Inputs: the existing trend detector (swings over the last 60 ticks) and the last 5 NON-FLAT price moves (flat ticks ignored).

| Class | Conditions | Contract |
|---|---|---|
| strong bullish | trend bullish AND last 3 moves up AND at least 4 of last 5 up | Only Ups (2 ticks), momentum |
| strong bearish | trend bearish AND last 3 down AND at least 4 of last 5 down | Only Downs (2 ticks), momentum |
| moderate bullish | trend bullish AND at least 3 of last 5 up AND not strong AND the last 2 moves are not both down | Rise, drift |
| moderate bearish | trend bearish AND at least 3 of last 5 down AND not strong AND the last 2 moves are not both up | Fall, drift |
| none | no confirmed trend, trend conflicts with the moves, or fewer than 5 non-flat moves | NO DIRECTION: no basket |

- Strong beats moderate. One trend decides the side, so a bullish reading can never pick a bearish contract and the reverse.
- "Recent moves do not contradict the trend" is implemented as: the last two moves are not both against the trend. Your spec did not define it further, so this is my reading; change it in one place (`classifyDirection`).
- Rise / Fall keep their existing durations. Only Ups / Downs keep 2 ticks.

**Base selection.** `preferredBase()` = the favoured one of Even/Odd + the favoured one of Over 4/Under 5, recalculated live per market. The single-contract path now requires the trigger contract to belong to that base. The full-pair path is unchanged (both digit legs have a 2-tick run and both are favoured), and it still takes priority over the single path. Nothing is hard-coded per market.

**Purchase is all-or-nothing.** Every contract in the basket is priced first (all proposals at once). All buys are sent in the same tick only if every proposal is present, its ask price is no higher than its stake (+0.01), it pays more than it costs, and the signal is still younger than 1.5 s. Otherwise nothing is bought, the rejection is logged and the run is not replayed. Residual risk: after valid quotes, a buy can still be refused. That is reported as "Atomic purchase result: n of m" and the legs that did go through are tracked as before.

**Frontend never reinterprets.** It buys only when the backend sends `basket_entry`, a `basket_direction` and an integer `basket_setup`; the AI builds the same setup or buys nothing. A market mismatch with the audit record also stops the buy.

**Logging.** For every basket signal the AI logs (3 lines): market, sample size, digit counts and shares, ranking, key digits; support, favoured contracts, strengths, current runs, run bias; trigger, path (single/full pair), base and the reason, trend, last 5 non-flat moves, direction class, third contract, regime, setup number, stake shares. Then the proposals and prices, validation result and the atomic purchase result. Rejected signals (including NO DIRECTION and its reason) are logged once per run.

## 4. Logic preserved (verified)
- The stake ladder, multiplier, max steps, reset, partial-loss and win behaviour: `_basketNext` and `_holdMarket` are byte-identical to the previous version; the loss-martingale, stay-on-market, market-switch and safe-plan specs pass unchanged.
- Base stake, minimum 0.35 per leg and automatic total-stake adjustment, stake shares 40/40/20 and 35/35/30, balance checks, capital protection, stop loss, take profit, DEMO/REAL, trade history and settlement.
- Optional cover (off by default, unchanged), latency guard 500 ms, signal age 1.5 s, polling 100 ms, max trades per hour, duplicate-run prevention, basket-mode bypass of the self-review skip list, Touch / No Touch untraded.
- MIN_RUN = 2, no 3-tick requirement, no virtual hook, no entry-run wait, no replayed hit-rate requirement.
- Only Ups and Only Downs remain enabled and supported (setups 1, 2, 5, 6, 9, 10, 13, 14).

## 5. Run bias and two-tick table: what they are (confirmed in the code)
- **Run bias** (`backend/src/runBias.js`): for a contract, the ticks that sit inside runs of at least 2 ticks that favour it, divided by (those + the same for its opposite), x 100, over the last 300 ticks of that market. The number next to a contract in a report that is not a percentage is the current run length (`current`). It is secondary information only: it does not trigger or select anything in the fast rule.
- **Two-tick table** (`backend/src/pairScan.js`): % of three-price windows (entry, then 2 ticks) that show each pattern, over the market feed's 500-tick buffer = 498 windows. It is a different, larger sample than the 300-tick digit window and overlaps it. The two are never combined. Touch / No Touch appear there for information only.

## 6. The 16 setups (the same table in backend `basketFor` and frontend `basketSetup`, compared by a test)
| # | Base | Third contract |
|---|---|---|
| 1 / 2 | Even + Under 5 | Only Ups / Only Downs (momentum) |
| 3 / 4 | Even + Under 5 | Rise / Fall (drift) |
| 5 / 6 | Odd + Over 4 | Only Ups / Only Downs |
| 7 / 8 | Odd + Over 4 | Rise / Fall |
| 9 / 10 | Even + Over 4 | Only Ups / Only Downs |
| 11 / 12 | Even + Over 4 | Rise / Fall |
| 13 / 14 | Odd + Under 5 | Only Ups / Only Downs |
| 15 / 16 | Odd + Under 5 | Rise / Fall |

Number = base index x 4 + 1 + (drift ? 2 : 0) + (bearish ? 1 : 0).

## 7. Tests run (with a small Jest stand-in and Node; the full Jest, `tsc` and build were not available here)
- `basket.spec.ts`: 45 passed, 0 failed. New: all-or-nothing (each of 3 proposals missing or invalid, price too high, payout too low, expired signal, market mismatch, balance), NO DIRECTION rejected once and not replayed, old backend buys nothing, audit logged, 16 setups identical to the backend.
- `digitFrequency.check.mjs`: passed. Your 5-market snapshot rebuilt as 300-tick windows reproduces every support, share and strength figure and selects V10 Even+Over 4, V25 Odd+Under 5, V50 Odd+Under 5, V75 Even+Over 4, V100 Even+Under 5; direction classes (strong, moderate, none, conflicts, flat ticks, insufficient data); random check over 3000 windows.
- `runBias.check.mjs`, `pairScan.check.mjs`: passed. All other specs in `__tests__` pass (17 files).
- Failed tests: none. Not run: the Journal specs and `ai-runtime.spec.tsx` (they need packages that are not installed here), the production build, a live Deriv session.

## 8. Remaining limitations and what was NOT changed
- With the strict direction rule a basket needs a confirmed trend, so baskets fire far less often than in the previous version. That is the intended effect of your spec.
- The signal age is measured from when the AI first sees a signal; the backend's audit timestamp is logged but not compared, to avoid clock-skew false rejections.
- Not changed: stake ladder, stake shares, minimum stake, cover, atomic flow for the old pair paths, latency guard, WebSocket protocol, Bulk Trades tab, Journal, DEMO/REAL, the digit calculation, MIN_RUN.
- No performance claim is made. Every contract has a negative expected value.

## 9. Run in DEMO
1. Deploy the backend (Render) from this zip, then the frontend.
2. Log in with a DEMO account; AI tab; 3-contract basket on; keep the stake small.
3. Start. The activity log shows the 3-line signal record, the proposals and the atomic result; NO DIRECTION lines show why a signal was rejected.
