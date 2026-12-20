# IBKR spot-first paper confirmation

Registered 2026-12-20. Only the local paper simulator participates. The experiment has no brokerage execution, automatic promotion, or effect on Kalshi sizing.

## Evidence available at registration

The October 30 archive had 228 closes and 58 open paper positions. All 84 logged scans from 25,720 through 25,803 agreed on those counts and showed no pending orders. No new fills are inferred from the missing 41 minutes. The recovery adds 56 verified final settlements and preserves two unresolved positions. Spot-first ended with 21 wins and three losses on 24 contracts and earned a simulated $2.80 after modeled costs. This was selected after comparing arms. All of that evidence is exploratory and excluded from confirmation. The old data remain in the ledger.

## Frozen sample

Use every new one-contract paper fill opened from December 21, 2026 at 00:00 EST inclusive through March 20, 2027 inclusive. Stop admissions and pending fills on March 21 at 00:00 EDT. Those 90 New York dates contain 2,159 hours because of daylight saving time. Membership is determined by entry time. A later settlement still counts. The first read is March 21, 2027 at 00:00 EDT. Before then, monitor connectivity, scan activity and data availability only. No interim returns, arm selection or rule changes. If study positions remain unsettled, read the unresolved count only and wait for all official finals. Missing Gateway periods produce no fills and no extensions.

The new recovered ledger carries the permanent paper lock `ibkr-spot-20261221`. The archive scorecard suppresses the confirmation sample. The prior experiments keep their own history. No new simulated entries for other strategies are admitted under this lock. The original settlement control is restricted to the same qualifying contracts as the candidate for this study.

## Entry, execution and control

- Use Oracle's existing spot-first fair value for CFBTC, CFETH, CFSOL and CFXRP. Coinbase spot and five-minute historical volatility estimate the chance of a ForecastEx strike outcome. Coinbase and the settlement benchmark can differ. Use the matched IBKR YES and NO instruments only, with two fresh executable offers and the original strike direction. Time to close must be 6 minutes through 24 hours. Require a modeled advantage of at least 5¢ over the ask plus 1¢ fee and 1¢ slippage.
- At a spot-first opportunity, require the existing deterministic settlement control to have a valid signal on the same market, then admit both signals independently. The control chooses YES for an odd sum of market ID character codes and NO otherwise. Both use their own slot, deduplication, cash and fill checks. Include all fills, including one-sided fills. Never condition the comparison on both sides filling. The comparison measures performance per filled contract, not a guaranteed hedge.
- Apply the existing simulator's two-minute limit, at most 1¢ over the signal ask. Fill only on a later live-data ask more than one second after order creation, no older than 30 seconds, with displayed size at least one. The simulated paid price is that ask plus 1¢ slippage, within the limit. Charge 1¢ at entry. Keep the 12 held-position/order slots, per-market outcome and UTC day deduplication, opposite-side exclusion and $10 daily realized loss stop for each arm. No side can be held against itself. Do not reset historical cash or positions. Retain the original day caps in reporting.
- Hold to the exchange's paired 0/1 final values after expiry. Net equals payout less simulated entry and fee. No coupons or inferred exits. Unresolved old positions never enter the gate.

## Decision

Run from the repository with `node scripts/tests/run.cjs scripts/ibkr-spot-gate.ts`. The clock is checked before loading data. Evaluate the study once, after every included position settles, including those opened on the final day. The newer ledger's paper-only status continues regardless of verdict.

Use the original minimum of 30 closes, 10 market event groups (ID without final strike) and three UTC closing days on each side. Require 15 sampled losses or 250 closes in spot-first. For one-contract fills, compute the mean net cents and daily influence equal to the sum of centered returns on each UTC closing day divided by total count. Compute a second estimate for candidate minus control, subtracting each day's influences over the union of days and treating an absent contribution as zero. The clustered standard error is the square root of the sum of squared influences multiplied by G/(G−1) inside the square root, for G distinct days. Use Oracle's existing two-sided 95% critical values for up to 2, 3, 5, 10, 30 and more days respectively (12.706, 4.303, 3.182, 2.776, 2.262 and 1.96). Report to four decimal places in cents.

Insufficient sample or unusable dispersion on either primary comparison gives INCONCLUSIVE. PASS requires strictly positive lower bounds for both spot-first net and its advantage over control. A negative upper bound on either gives FAIL. All other results are INCONCLUSIVE. Neither a favorable result nor reaching the sample minimum authorizes live trading.
