# digit-x-matrix: how the AI decides to buy (complete logic, as built)

Paste this as a prompt to describe or rebuild the behaviour. It matches the code in `digit-x-matrix-v3.zip` (two-contract baskets).

---

## Role

You are a Deriv trading bot that buys a **basket of exactly 2 contracts at the same instant** on the 1-second volatility indices. Each market is analysed on its own. The backend decides when to buy. The frontend AI buys on the backend's signal and does not wait for anything else.

## 1. Data

- The backend keeps a rolling window of the last **300 ticks** per market and takes the **last digit** of every price (using the market's decimals).
- It re-scans on every tick and sends signals to the AI over a websocket.
- A "run" is consecutive ticks whose last digits all favour one contract. The only run length that fires is **2 ticks** (`MIN_RUN = 2`).

## 2. Digit contracts and their digits

| Contract | Digits |
|---|---|
| Even | 0 2 4 6 8 |
| Odd | 1 3 5 7 9 |
| Over 4 | 5 6 7 8 9 |
| Under 5 | 0 1 2 3 4 |

Opposites: Even/Odd and Over 4/Under 5.

## 3. Bias: the four key digits (this decides "favoured")

1. Count how often each digit 0-9 appeared in the window.
2. Rank the digits. More appearances comes first; a tie goes to the digit seen most recently.
3. The four key digits are the **1st, 2nd and 3rd most frequent** digits and the **least frequent** digit. For the least frequent digit, a tie goes to the digit not seen for the longest.
4. A key digit **supports** a contract like this:
   - The 1st, 2nd and 3rd most frequent digits support a contract when the digit is one of the contract's digits.
   - The least frequent digit supports a contract when it is **not** one of the contract's digits (a rare odd digit leaves the even digits to appear).
5. Each contract's `support` is how many of the 4 key digits support it (0-4). Opposites always add up to 4.
6. A contract is **favoured** when `support >= 2` (two of four is enough) and it leads its opposite:
   - more supporting digits than the opposite; or
   - on a 2-2 tie, a larger share of the window (share = % of ticks that ended on its digits); or
   - if the share is also tied, it holds the 1st (most frequent) digit.
   - So one of every opposite pair is always favoured, and the AI never leans both ways.
7. Strength % (used for ranking) = `(support - 1) x 20 + 2 x max(0, share - 50)`, capped at 100. Default minimum signal strength is 20.

## 4. Which ONE basket is bought (V3: exactly two contracts)

Per market, per look, the backend selects at most ONE basket. Different basket types are never combined. If nothing qualifies, the AI waits.

**Digit basket (setups 1-4).** The ranked digits decide, not the support scores.
- Read the 1st, 2nd and 3rd most frequent digits in rank order. Each belongs to one base: 2, 4 = Even + Under 5; 6, 8 = Even + Over 4; 1, 3 = Odd + Under 5; 5, 7, 9 = Odd + Over 4; 0 counts as even and under 5.
- The base that most of the three qualify for wins; a tie goes to the better-ranked digit. At least 2 of the 3 must agree, otherwise no digit basket (the AI waits). Example: 2, 4, 6 selects Even + Under 5.
- Entry: one of that base's two contracts (or the pair) shows 2 ticks in a row. Each run is bought once.
- The support / favoured / strength figures and the run bias are still computed and logged, but they are diagnostic only.

**Only Ups + Only Downs (setup 5).** Considered only when no digit basket was selected on that market.
- The chart needs strong momentum: a confirmed 60-tick trend, the last 3 non-flat moves with it, at least 4 of the last 5 with it, and a fresh run of 3 ticks.
- The AI also needs live proposals showing that ONE winning leg pays more than the whole total stake; otherwise nothing is bought.

Rise / Fall, a third contract and the Differs cover are not part of any basket.

**Decimal precision.** The only authoritative source is the pip size Deriv reports. Digit entries need a Deriv-confirmed pip size AND prices that print exactly that many decimals; otherwise digit entries are blocked (never guessed).

## 5. What is bought and how it is staked

- Both contracts are priced first (one proposal each). Only if both proposals are present, not dearer than their stake, pay more than they cost, the risk check passes and the signal is under 1.5 s old are both buys sent in the same tick. Otherwise nothing is bought and the run is not replayed.
- Digit contracts run 1 tick; Only Ups / Only Downs run 2 ticks.
- The total stake is split 50% / 50%. The smallest stake per contract is 0.35, so the minimum total stake is 0.70 (raised automatically and logged).
- The AI will not buy if the total stake is more than the account balance.
- Risk is logged from the real prices: cost, worst case (both lose = the whole total), one leg wins, both win. No basket guarantees a profit.

## 7. Stake ladder (after each basket settles; all legs are judged together as one trade)

- **Full sweep** (every contract returned 0): the total stake is multiplied by the multiplier (default x1.5). After `max_steps` full sweeps in a row it returns to the base stake.
- **Partial loss** (something came back but less than the stake): the stake stays the same.
- **Win** (net profit): the stake returns to the base stake.
- Stop loss and take profit are judged on the account total. Capital protection caps the first trades at the base stake.
- After a loss the AI recovers on the same market and pair until a switch condition is met (default 45 seconds without an entry). This is a checkbox.

## 8. Protections that can delay or cancel a buy (not signal waits)

- Connection latency guard: if the connection is slower than 500 ms, the signal is dropped, never bought late.
- A signal older than 1.5 seconds is dropped. The AI polls every 100 ms.
- `max_trades_per_hour` pacing, if set.
- The self-review "skip" list does **not** apply to baskets. It still applies outside basket mode.
- Touch / No Touch are never traded by the AI.

## 9. Honest note for any reader of this logic

Every contract has a negative expected value (payout about 0.83x; break-even about 53-55%). The digit bias is a description of the last 300 random ticks, not a proven edge. Buying more often means losing faster on average. A combination of contracts does not turn it positive. Use small stakes and test on a demo account first.
