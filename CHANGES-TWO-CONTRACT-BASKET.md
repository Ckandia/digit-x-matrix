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
