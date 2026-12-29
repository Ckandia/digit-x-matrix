# Two-contract baskets (changes on top of V2)

Nothing was rebuilt or replaced: every change is a patch to an existing file. The Martingale / recovery code (`_basketNext`, `_holdMarket`, `_watch`,
stake ladder, stop-loss / take-profit, market switching) is **untouched**, as are the Deriv WebSocket, app id, DEMO/REAL, Hermes, dashboard, API routes, database.

## What the AI does now
* A basket is **exactly two contracts**, stake split 50/50, both bought in the same tick after both proposals are valid (all-or-nothing on the quotes).
* Three kinds are considered, never mixed: **digit** (Even+Under 5, Odd+Over 4, Even+Over 4, Odd+Under 5), **Only Ups + Only Downs**, **Rise + Fall**.
* **Digit combination from the ranked digits** (`rankedCombination`, backend/src/digitFrequency.js): the 1st, 2nd and 3rd most frequent digits are read in rank
  order; each digit belongs to exactly one combination (0,2,4 Even+Under 5; 1,3 Odd+Under 5; 5,7,9 Odd+Over 4; 6,8 Even+Over 4); a combination needs at least 2 of
  the 3. Leading digits 2, 4, 6 -> Even + Under 5. Three different combinations -> no digit basket. The existing frequency analysis is unchanged.
* **The AI picks ONE basket or waits**: every live basket of the market is priced with real proposals; `evaluateBasket` scores it from the actual payouts
  (best case, worst case, expected value from the market odds); it must be able to make a profit, have a positive expected result and fit in the stop loss;
  `chooseBasket` takes the best expected return on cost (ties: digit, Only, Rise+Fall). None qualifies -> nothing is bought.
* Rise + Fall costs both stakes and pays one side, so at normal payouts (about 1.95x) it **cannot** make a profit and is rejected with the reason logged. It is only
  bought if real quotes ever make it profitable. Nothing is assumed.
* **Decimal precision**: one source (`marketFeed.getPrecision`): decimals count as verified only when Deriv reported them (active_symbols or the tick frame), not the
  built-in fallback table. Unverified, conflicting, or quotes printing a different number of decimals -> every digit-based entry is blocked (never guessed).
  The run bias, digit frequency, two-tick table and digit window all read this one precision; the digit window is rebuilt if the precision changes.

## Files changed
backend/src/digitFrequency.js, backend/src/runBias.js, backend/src/marketFeed.js, backend/src/server.js (health marker `basket_api: 3`), backend/package.json (script),
backend/test/runBias.check.mjs (old assertions exclude the new candidates), backend/test/twoBasket.check.mjs (new),
src/pages/bulk-trader/autoPilotEngine.ts, AiAgentPanel.tsx, analysis-types.ts, __tests__/basket.spec.ts.

## Things to know
* **Minimum total stake** follows from two legs of at least 0.35 each: 0.70 (it was 1.75 / 1.17 for the 3-contract baskets). If your base stake is 1.75 or more nothing changes.
* The optional **Differs cover** (a 3rd contract) is removed from the basket UI and ignored by the engine (it contradicts "exactly two"). The setting field still exists.
* The old three-contract builder (`basketSetup`) is kept but marked deprecated and is not used for buying. An OLD backend + this app buys nothing (the AI says so).
* New backend required: deploy `backend/` (check `/health` shows `basket_api: 3`).
* Pre-existing, untouched: 2 failing tests in `ai-runtime.spec.tsx` (stale mock) and 2 type errors in `RunBiasCard.tsx`.

---

# Update: switch market only in overall profit, and Only Ups + Only Downs first

## 1. The AI may switch market only when its current run is in overall profit
* A **run** = every trade made since the AI arrived on its current market (for example Volatility 10 (1s)). Its profit is the sum of the results of all contracts on that market.
* Until the run is **above zero** the AI stays on that market (break-even is not a profit). It may still change pair on the market once the recovery lock lets go, but it never leaves the market.
  Once the run is in overall profit the AI may switch to the best market again, and the next market starts a NEW run at zero.
* Before the first trade there is no run, so the AI picks the best market anywhere. The stop loss and take profit still end the session as before.
* This is a separate layer on top of the existing recovery lock; the lock, the 1.5x Martingale and the stake ladder are untouched.
* It is on by default. Setting `switch_only_in_profit: false` in the AI config restores the old switching rules (the old lock tests run with it off).
* While held, the AI logs (at most every 30 s): "Staying on <market>: this run is <profit>, the AI may switch market only when the run is in overall profit."
* Trade-off to know: if the held market goes quiet, the AI waits on it instead of moving to a market with signals.

## 2. Only Ups + Only Downs is prioritised
* Whenever the Only Ups + Only Downs basket qualifies on the real quotes (it can profit, has a positive expected result, fits the stop loss) it is the basket bought, even if the digit basket has a higher expected return.
* Across markets, a market with an Only Ups + Only Downs candidate is looked at first. If it does not qualify, the AI falls back to the best of the others (digit, then Rise + Fall) or waits.
* "Prioritise" does not lower the bar: Only Ups + Only Downs is still only bought when real prices say it can profit, so it may often not qualify.

Files changed in this update: src/pages/bulk-trader/autoPilotEngine.ts, AiAgentPanel.tsx (note text), __tests__/basket.spec.ts, __tests__/stay-on-market.spec.ts (runs its lock tests with the new rule off).

---

# Update: any basket that ends in a net loss triggers the martingale

* Before: only a **full sweep** (every contract of the basket paid nothing) multiplied the total stake. A **partial loss** (one contract paid but the basket's net was still negative, e.g. Even +0.95 and Under 5 -1 = -0.05) left the total stake flat. With two-contract baskets that partial case is common.
* Now: **any basket whose net result is below zero** multiplies the total stake for the next basket (x1.5 by default, `martingale_multiplier`). A net profit or break-even still goes back to the base stake.
* Unchanged: the multiplier, the step limit (`max_steps`: when the ladder is full the total goes back to the base), the stop-loss cap (a next total above what the stop loss still allows goes back to the base), the recovery lock, stop-loss / take-profit.
* On by default. Setting `martingale_on_any_loss: false` in the AI config restores the old rule (partial loss = flat stake).
* Risk to know: small partial losses now climb the ladder too, so the stake can reach the step limit after a few small losses in a row, even though each of them lost little. The step limit and the stop-loss cap are what bound it.

Files changed in this update: src/pages/bulk-trader/autoPilotEngine.ts (`_basketNext` and one config option), AiAgentPanel.tsx (note text), __tests__/basket.spec.ts.

---

# Update: no entry filters, a smaller backend track, a simpler AI tab

**Why:** the AI took too long to buy. Every gate between "a basket exists" and "buy" was removed; the baskets stay two contracts each.

## What the backend now tracks for baskets (`backend/src/basketStats.js`, new)
* **Over / Under:** the MOST appearing and the LEAST appearing digit of the window. The most appearing digit votes for its side (over 4 = 5-9, under 5 = 0-4), the least appearing digit votes for the other side; a tie goes to the higher share.
* **Even / Odd:** the HIGH % and LOW % (share of ticks ending on an even / odd digit). The HIGH % side is the one bought; a tie goes to the side of the most appearing digit.
* **Only Ups / Only Downs:** the VOLATILITY (spread of the tick-to-tick change as a % of the price, last 30 ticks against the window). Only Ups + Only Downs is available while the recent volatility is at least `ONLY_VOL_RATIO` (1.0) times the window's. That is the one rule left on that basket.
* The digit basket = Even/Odd side + Over/Under side (Even+Under 5, Odd+Over 4, Even+Over 4, Odd+Under 5) and is **available on every tick**. Only Ups + Only Downs (**both sides always bought**) is still prioritised.
* The snapshot carries `basket_stats` for the AI tab. The older run-bias / pair analysis modules still exist in the backend (other endpoints and the MCP use them) but no longer decide entries.

## Entry filters removed
* No fresh-run trigger, no ranked-digit threshold, no run-bias levels, no minimum signal strength (`min_confidence` is ignored for baskets), no ticked/unticked digit bases (`basket_keys` is ignored), no "can it profit / positive expected value" test.
* A basket is bought as soon as both proposals are valid (ask within the stake, payout above the ask). `basket_require_edge: true` brings the profit / expected-value test back.
* Rise + Fall is no longer generated (nothing is tracked for it, and two opposing 1-tick contracts cannot profit at normal payouts). The engine can still price one if a backend sends it.
* Kept on purpose (they protect money or data, they are not entry filters): the valid-quote check, the stop-loss check on the basket's cost, the signal-age limit, precision verification for digit entries, the market-hold rule (switch market only in overall profit), the recovery lock and the martingale.

## AI tab
* New **Basket stats** card (per market: Over/Under most / least digit, Even/Odd high % / low %, volatility, the baskets available). It replaces the Run bias and Two-tick pair frequency cards, which are deleted (`RunBiasCard.tsx`, `PairFrequencyCard.tsx`).
* The four digit-base checkboxes are removed. The basket text describes the new logic. Other settings were left alone.

## Files
backend/src/basketStats.js (new), runBias.js, marketFeed.js, backend/test/twoBasket.check.mjs, runBias.check.mjs, digitFrequency.check.mjs; src/pages/bulk-trader/autoPilotEngine.ts, AiAgentPanel.tsx, analysis-types.ts, BasketStatsCard.tsx (new), RunBiasCard.tsx and PairFrequencyCard.tsx (deleted), __tests__/basket.spec.ts.
**Deploy the new backend** (the AI needs `basket_stats`; an old backend sends no baskets and the AI says so).

---

# Update: AI tab and Bulk Trader restyle (UI only)

Trading logic, signal logic, the engines, the sockets and the backend are unchanged. Each tab keeps its own socket (`DerivClientConnection`); nothing was moved to `api_base`.

## What changed
* **AI tab ("Digit Galaxy")**: a live grid of every 1-second market x 5 contract families (Even/Odd, Over/Under, Matches/Differs, Rise/Fall, Only Ups/Downs) read from the backend snapshots (`gridData.ts`); a trading panel with stake, take profit, stop loss, **one Start/Stop toggle** and the live session. The old settings card is now under **Advanced settings**. The old Start and Stop buttons are gone.
* **Tap a result**: it loads in the trading panel. When the bot is started the AI looks at that market only (`pinSnapshots`); "show all" clears it. The grid and fields lock while the bot runs. Matches/Differs is shown for information only (the AI does not trade it). The duration is shown read-only (set by the AI per contract).
* **Bulk Trader**: market chips, digit contract chips (the full contract list is still in the strategy select), number-of-trades chips (3 / 5 / 10 / 20), take profit and stop loss in the trade box, **Total at risk** (stake x trades, x2 when both sides are bought), **one Start/Stop toggle** and the live session. The three start buttons, the "Stop all" button and the history box are removed (the tray shows the trades).
* **Tray**: unchanged and already mounted on both tabs. On desktop both pages now leave room for it when it is open (`useTrayOpen`), so it does not cover the trading panel. On phones/tablets the trading panel is a bottom sheet above the tray bar.
* The risk disclaimer and "Powered by Deriv" are kept.

## Requirement 3 (contracts to the tray)
Already implemented in both tabs and not changed: each tab sends every contract update to `transactions.onBotContractEvent` and `summary_card.onBotContractEvent` (the AI tab also to `run_panel`), and writes the Journal. The engines follow each bought contract with `proposal_open_contract` (one subscription per contract); the UI adds no second subscription. The account-switch guard exists in the AI tab (wrong-account stop) and in the Bulk run manager (login id recorded at start); there is no variable called `loginIdAtStart`.

## Files
New: gridData.ts, MarketGrid.tsx, AiTradingPanel.tsx, BulkTradeBox.tsx, tradeMath.ts, trayAware.ts, dm-theme.scss, __tests__/dm-ui.spec.tsx.
Changed: AiAgentPanel.tsx, bulk-trader.tsx, analysis-types.ts (run-bias `model` type), ai-trader/ai-trader.tsx and ai-trader.scss.

## Not verified here
Visual layout on real phones/desktop and a DEMO session. The mobile bottom-sheet offset (`--dm-tray-bar`, 7rem) is an estimate of the tray bar's height: check it on a phone and adjust that one variable if the sheet overlaps the bar.

---

# Fix: Bulk Trader trades not reaching the Deriv Transactions tray

**What the AI tab does** (and the Bulk Trader did not): it sends every contract update to `transactions`, `summary_card` AND `run_panel.onBotContractEvent`; it sets its own `run_panel.run_id`; it opens the tray on start; it writes a Journal line. **The Bulk Trader now does the same.**

**Root cause as well.** Every bought contract opened its own `proposal_open_contract` request. A bulk burst (5-20 contracts at once) or a fast AI hit Deriv's rate limit for that call ("You have reached the rate limit for proposal_open_contract"). A rate-limited contract was never tracked, so it never reached the tray, and the bulk engine ignored the error silently (`if (err) return;`).

**Changes**
* `bulk-trader.tsx`: the mirror also calls `run_panel.onBotContractEvent`; a bulk run sets `run_panel.run_id`, opens the tray and writes "Bulk run started" to the Journal.
* `derivClient.ts`: every `subscribe({ proposal_open_contract: 1, contract_id })` now shares ONE stream for all open contracts of the connection; each caller only gets its own contract, data exactly as Deriv sent it. A contract reported before its listener existed is replayed. A rate-limit error on the stream is retried with back-off (1, 2, 4, 8 s); listeners are only told after 6 failures in a row. Safety net: a contract with no update for 4 s is asked for once. The AI tab benefits too (far fewer requests).
* `strategyEngineClient.ts`: a contract-tracking error is written to the log instead of being dropped.
* Tests: `__tests__/deriv-contract-stream.spec.ts` (9 tests).

Not verified here: a live DEMO session. Start a bulk burst on DEMO and watch the Transactions tab.
