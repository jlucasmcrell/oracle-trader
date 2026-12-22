# Polymarket US 15-minute BTC execution test

Registered December 20, 2026 before collection. Paper only. No orders, account changes, ladder entry or automatic promotion. This is a new trial of the Polymarket US leg of [the closed K15 study](PREREGISTERED-polyus-k15.md). Its historical +8.08¢ assumed an immediate purchase at a displayed price. The retrospective next-change estimate was +0.28¢. Neither result counts toward this decision.

## Window and observation

The 60 full New York days start at 00:00 December 21, 2026 and end immediately before 00:00 February 19, 2027 (05:00 UTC at both boundaries). December 20 is health-only warmup. Do not inspect the trial tape, attempt counts, prices, fills or results before the read. Run only `node scripts/polyus-k15-execution-gate.mjs --health` for monitoring. The separate heartbeat `%APPDATA%\oracle-trader\polyus-k15-execution-health.json` gives the latest check, depth and paired timestamps in milliseconds.

The existing in-app K15 recorder retains its original lite series. Once per two-second recorder tick, compare the current KXBTC15M book with the US market named by the window's UTC start. The Kalshi book must be live with conventions determined, its last applied snapshot or delta at most 500 ms old and the same window end. The [US retail markets WebSocket](https://docs.polymarket.us/api-reference/websocket/markets) supplies full replacement depth snapshots with debouncing off. Require a fresh, positive, uncrossed two-sided open book, at most 500 ms since local receipt. Reject US exchange timestamps over 1,000 ms behind or more than 100 ms ahead of receipt. No trade path or new account request is involved.

### December 20 pre-window correction to clock measurement

Only warmup heartbeat timestamps and system clock health were inspected. No trial data existed. The host lagged Windows and Google time references by about 1.38 seconds, so a current US timestamp could appear impossibly far ahead of receipt. The 500 ms, 1,000 ms and 100 ms thresholds remain unchanged.

The paper recorder checks the UTC offset against time.windows.com and time.google.com every two minutes, one read-only NTP query per source. Reject unsynchronized, mismatched, implausible or over-100 ms replies. Require the offset intervals from both sources to overlap. Use the midpoint of the full span and include both sources' uncertainty, with two milliseconds for measurement precision. Reject a half-span over 60 ms. Allow 50 parts per million of drift and the measured difference between elapsed wall and monotonic time. Fail closed if the resulting uncertainty exceeds 80 ms, the wall clock steps by more than 20 ms or no estimate is available within five minutes.

Apply the offset only when comparing the US exchange timestamps with local receipt. Require the entire estimated interval to meet the existing freshness limits. Save the estimate with the heartbeat and each observation for independent validation. Use local monotonic time for observation deadlines and depth age. The test never changes the Windows clock, credentials, venue request timestamps or live strategy.

## Attempt and fill model

- One paper contract on the first qualifying tick per market and side, at least 60 seconds remaining. YES costs the US ask. NO costs one minus the US bid. Only prices strictly between $0.02 and $0.98 qualify. The matching Kalshi probability is its midpoint for YES and the complement for NO. Require a difference of at least 4¢ after the simulated fee. No threshold tuning.
- The primary fee for one contract at price p is 9.5 × p × (1 − p) cents, rounded to the nearest cent with ties to even. This retains the earlier model's coefficient as a conservative assumption for API trading. Do not credit a promotional rebate. Reprice the same attempts at the [published API coefficient](https://docs.polymarket.us/fees) of 0.0695, also rounded, as a diagnostic only. Aggregated displayed quantity cannot identify individual counterparties. Use the rounded total fee at the original limit without assuming any per-fill reductions. Actual account fees or tariff changes still require verification before a live proposal.
- The recorder writes the attempt first, then samples the book available **250 ms after detection**. Repeat at 100 and 500 ms for sensitivity only. Use the most recent full snapshot received on or before each deadline. Later updates cannot enter earlier observations. A timer delayed by over 100 ms, a disconnect or invalid replacement, an absent or stale snapshot, or missing samples leave an unknown observation.
- Aggregate displayed quantities across eligible levels at the original price or better. Require at least one available contract for a full modeled fill. Charge the entire original limit and fee, without price improvement. A fresh quote entirely outside the limit is a miss worth zero. Partial quantities below one contract, unreliable depth and interruptions are unknown. No claim is made about queue priority, actual receipt by the exchange or a guaranteed fill.
- Store the records in `%APPDATA%\oracle-trader\polyus-k15-execution.jsonl`. A restart cannot replace the first recorded attempt per slug and side. A missing delayed sample stays unknown even if a later duplicate was complete. Conflicting or invalid records block grading.

## Settlement and decision

The first read is on or after February 19, 2027 at midnight ET. Wait for a successful complete post-window US fill reconciliation. Confirm incremental operating expenses in whole cents for the full experiment before the read. Supply zero only when there were no additional expenses. Run `node scripts/polyus-k15-execution-gate.mjs --collect --cost-cents N`, replacing N with the documented total. Reuse that total if additional official results need time to arrive. Omitting `--collect` uses only saved sources.

Use the official US expired or terminated book with a binary settlement and exchange settlement time between expiry and one hour later. For missing windows, `--collect` checks [exchange reports](https://www.polymarketexchange.com/daily-market-report.html) from the local close date through the following four dates, allowing for business-day boundaries. The [report format](https://docs.polymarket.us/faqs/eod-reporting) must identify the exact US symbol with a binary settlement and maturity within two minutes of expiry. Reuse validated extracts under `data/polyus-k15-execution/reports/`. Throttle downloads and stop on errors such as HTTP 429. No Kalshi settlement substitution. Conflicting outcomes block grading.

Each winning purchase pays $1. The primary measure is net cents per **attempt**, including misses. Deduct operating expenses equally across attempts. To bound missing observations, charge their full limit and fee as a loss in the pessimistic case and give them the winning payoff less price and fee in the optimistic case. Report both bounds and the number unknown. For each case use the mean across attempts and a 95% interval clustered by New York signal day. For n attempts on G active dates, sum the residuals from that mean on each date, square those daily sums, add them, multiply by G/(G−1), take the square root and divide by n. Use 1.96 times that standard error.

- **PENDING** while expenses, complete post-window venue reconciliation or any primary modeled fill's independent US settlement remain unverified. Unresolved positions never count as misses.
- **INCONCLUSIVE** for insufficient coverage. Require 500 attempts, 100 full primary fills, at least 30 distinct attempt dates, at most 5% unknown primary attempts and at least one fresh pair in 90% of the 5,760 possible windows, with every one of the 60 dates represented. No extension to chase a pass.
- **PASS** only when the pessimistic lower 95% bound exceeds zero. **FAIL** when the optimistic upper bound is below zero. All other valid results are **INCONCLUSIVE**. No sensitivity changes the decision.

A pass can support a separate proposal at one contract with its own registration, verified live reconciliation and explicit operator approval. This recorder cannot send an order.

## December 22 operator decision: opened early

Operator, December 22: "It hasn't been running for long enough that voiding it is a waste. Try the faster score against the price." The tape was read on December 22 at about 22:00 UTC, two days into the window. From that moment this is not a blind trial, and the rule above cannot produce a registered PASS. The recorder keeps running unchanged, as data.

The fast score values each buy at the Polymarket US mid 30 seconds later, minus price and fee, in place of the final $1 or $0. Its method was fixed in the header of `scripts/polyus-k15-markout.mjs` before any number was computed: this trial's entry rule, 10 and 60 seconds and Kalshi's mid as side checks, both fee coefficients, 95% bands clustered by New York day. Run it with `npm run k15:markout`. It reads local files only and writes `data/polyus-k15-markout/results.json`, which the app's Tests panel shows.

First run, fee 9.5, quote history from November 12 to December 22 (621 attempts on 40 days):

| Measure, 30 seconds later | Cents | 95% band | n |
|---|---:|---|---:|
| Per attempt if every order filled at the displayed price | +5.90 | +4.04 to +7.76 | 600 |
| Per attempt counting only prices still there 2 seconds later | -0.18 | -1.09 to +0.72 | 600 |
| Per buy among those lasting prices | -0.92 | -5.46 to +3.62 | 119 |
| Per attempt among prices gone within 2 seconds, had they filled | +7.59 | +5.75 to +9.42 | 481 |

The price was still there at the next 2-second record for 124 attempts and gone for 496. The old hold-to-settlement method on the same code gives +8.05 on 573, matching the closed study's +8.08. Valuing the 21 quiet-feed cases at their last quote moves the lasting-price figure to -0.39 (-1.23 to +0.46).

Exact timing, this tape plus the 24-hour account (54 attempts, December 20 to 22): 13 buys, 36 misses, 5 unclear at 250 ms. On this tape alone the buy counts were 10 of 24 at 100 ms, 7 of 24 at 250 ms and 4 of 23 at 500 ms. The 13 buys averaged -5.81 per buy 30 seconds later (-15.36 to +3.74). Thirteen buys on three days decide nothing.

Reading: the gap is real but short. Nearly all of its value sits in prices that are gone within 2 seconds, and the prices that last earn nothing after the fee. No live proposal follows from this.
