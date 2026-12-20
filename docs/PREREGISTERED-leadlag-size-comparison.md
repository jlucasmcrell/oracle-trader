# Kalshi lead-lag sizing comparison

Registered December 20, 2026 before the first eligible order. This is a prospective paper comparison. No code in the grader submits orders, changes sizes or writes app state.

## Question and prior observations

Does the existing lead-lag strategy earn a positive daily profit after venue fees and incremental expenses? On the same orders, how much profit and risk would a smaller cap have changed?

The December 20 audit had already examined all prior live fills. Since the November 26 correction, the observed strategy earned $15.36 on 593.72 contracts. Prorating those orders to at most one weekday or two weekend contracts produced $14.87 on 441.72. The apparent cost of cutting size was highly uncertain. This motivated the caps. Those data never enter this test.

## Window and safety

Use all **90 New York dates from December 21, 2026 through March 20, 2027**, including zero-trade dates. The window opens 2026-12-21 05:00 UTC and ends immediately before 2027-03-21 04:00 UTC, accounting for daylight saving. The only read is on or after **March 21, 2027 at midnight New York time**. No early P&L, size comparison, interim decisions, sample extension or threshold changes. Ordinary account monitoring remains available.

Keep the November 26 streak rule and entry filters in `docs/PREREGISTERED-leadlag-entry-filters.md` and `src/main/strategies/leadLagStreak.ts`. Count eligible gaps only, three winning or losing windows to double or halve the level from 1 to 4. Weekdays trade half the level with a minimum of 1 and maximum of 2 on BTC, SOL, HYPE and ZEC. Weekends trade the level up to 4 and add ETH. Require a fee-clearing gap of at least 6¢ and below 12¢, quote age no more than five seconds and submission within two seconds. Keep the single entry rule, price limit, window and direction limits, ladder, loss controls and existing kill switch.

**Safety takes priority over collection.** A live stop also stops new paper attempts. Never override a stop, restart an arm or add trades to reach the sample minimum. Preserve all pre-stop losses and charge expenses through the end. A properly observed short pause is allowed. Any rules change, unaccounted outage, missing date of dislocation records, override or unresolved reconciliation makes this test inconclusive.

## Matched execution

- Use the existing Kalshi order journal, executed dislocations and venue fill archive. The journal request timestamp assigns the date. Resolve the last state of each client order. Rejections and acknowledged IOC misses contribute zero. Require an exact join of each filled order with the recorded strategy, client ID, order ID, market, outcome, executed signal and total quantity. No additional entries from freed capital.
- Both arms use the same actual fills subject to the live safeguards. The paper cap per order is **one contract on weekdays and two on weekends**. Keep at most that amount from recorded fills in time order, best price first within one millisecond. Allow fractions and never assume additional depth. Missed orders stay missed. A market may have only one filled order.
- Settle at the cached binary Kalshi outcome. Unchanged quantities use the actual sum of venue fees. For reduced orders apply the canonical taker model to each retained price and quantity, sum raw fees, then round upward once to $0.0001 per order. This tests trimming under observed liquidity. It cannot infer changes in exchange priority, subsequent fills or future eligibility under a different live policy.
- For each scenario subtract the same daily operating charges once. Conservatively allocate all app-reported model costs and all incremental expenses in the local ledger. Assign costs by New York date, amortizing multi-day services over the covered dates. Exclude personal overhead and sunk costs. The expense review must cover every day and explicitly account for unknown charges, including verified no-charge cases. Absence of prices alone cannot establish zero expense.

## Locked decision

Require all 90 dates, at least **1,000 distinct filled and settled orders**, current complete Kalshi reconciliation after the window, no missing or non-binary outcomes, and the full expense, coverage and rules review. Incomplete inputs return INCONCLUSIVE without showing performance. Restore missing evidence only from contemporaneous records. Never grow the window.

Measure each arm's net dollars per calendar day. Resample 20,000 series of 90 days using seven consecutive dates at a time, wrapping at the end and trimming the last block. All series use identical blocks, starting from seed 20261220 in `scripts/lib/leadlag-size.mjs`. Use the sorted values at floor(19,999 × 0.025) and floor(19,999 × 0.975) for the two-sided interval.

- **Primary** is the observed strategy. PASS requires positive total net after fees and expenses and a strictly positive lower 95% bound for mean daily profit. FAIL requires an upper bound below zero. Otherwise INCONCLUSIVE.
- **Secondary** reports the capped arm under the same absolute rule. Estimate paired daily capped minus actual profit. A positive lower bound favors the cap, a negative upper bound favors the observed size and any overlap with zero is inconclusive. This comparison cannot rescue a failed primary test. Report affected orders, quantity, total spend including fees and largest day-end dollar drawdown for each scenario.
- These are research findings. They neither authorize a live change nor guarantee profitability. The design is sensitive to regime changes and the choice of block length.

## Procedure

Any time, `node scripts/leadlag-size-gate.mjs --health` prints only the phase, dates and file modification times. No extra recorder is needed. Preserve the existing archives and the deployment and safety records.

At the read, refresh the public settlement cache through the existing `npm run leadlag:history` workflow. Wait for a successful post-window fill reconciliation. Review changes to code and settings, scanner coverage, any outage or stop and complete the checks in [PROFIT-REPORT.md](PROFIT-REPORT.md). Run `node scripts/leadlag-size-gate.mjs` and record the result once. A locked or incomplete read exits 2. No clock override is supported.
