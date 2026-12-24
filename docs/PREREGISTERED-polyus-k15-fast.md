# Polymarket US 15-minute BTC: instant-reaction paper test

Registered December 22, 2026, before the recorder wrote a row. Operator, shown the fast score and asked "Build a paper test that reacts instantly to each price change?": "Yes, build it". Paper only. No orders, no account changes, no ladder entry, no automatic promotion. The recorder has no order interface.

## Why

The [fast score](PREREGISTERED-polyus-k15-execution.md#december-22-operator-decision-opened-early) found the gap is real (+5.90¢ per attempt 30 seconds later if every order filled, 600 attempts on 40 days) but short: 496 of 620 prices were gone at the next 2-second record, and the prices that lasted earned −0.18¢. Every recorder so far looked for a gap once every 1 or 2 seconds, so most gaps were already old when seen. This test looks every 20 ms and asks the one open question: **does an order sent the moment the gap appears get filled, and do those fills pay?**

This is an open test, not a sealed one. The operator chose fast answers over blind ones. Looking early is allowed only on the schedule below, and the stricter band on early looks is the price of looking.

## What is recorded

`src/main/strategies/polyusK15Fast.ts`, inside the existing K15 recorder, on the same feeds. Every 20 ms it applies the 60-day test's entry rule unchanged: Kalshi's KXBTC15M mid against the Polymarket US ask (YES) or one minus the bid (NO), a gap of 4¢ or more after a fee of 9.5 × p × (1 − p) cents rounded to the cent, a price strictly between $0.02 and $0.98, 60 seconds or more to go, both books updated within 500 ms, US exchange timestamps validated against the measured clock offset.

- **Attempt**: the first poll that shows the gap. After the gap closes, a later gap on the same market and side is recorded again once 10 seconds have passed, at most 12 per market and side. Each attempt carries its number and how long before it the gap was last seen closed.
- **Frames**: every Polymarket US book update for the next 1.5 seconds, and the first one after that (within 30 seconds), with the size available at the original limit or better, the local receive time and the exchange timestamp. An unusable update, or a dropped feed, is recorded as invalid.
- **Marks**: both venues' top of book 10 and 30 seconds later.
- **Outcome**: the official US binary result per market, when the feed delivers it.

File: `%APPDATA%\oracle-trader\polyus-k15-fast.jsonl`, heartbeat `polyus-k15-fast-health.json`.

## Window

28 New York days: from 00:00 December 23, 2026 to immediately before 00:00 January 20, 2027 (05:00 UTC at both ends). Rows before the start are warm-up: reported separately, never counted.

## Fill model

An order is modeled as arriving a fixed delay after the poll that saw the gap. The book at that moment is the last update received at or before it. One contract fills at the original limit if one contract or more is displayed there; it misses if nothing is. The feed sends a full book on every change, so the next update after that moment must exist and be valid: it is the proof that the feed was alive and the book had not changed in between. A partial size below one contract, an invalid update on either side of that moment, or no later update is **unknown**. No price improvement, no rebate, no claim about queue position.

- **Primary delay: 100 ms** on our own feed's clock. The feed runs about 35 ms behind the exchange (median of 96 observations, December 21 and 22), so this corresponds to an order reaching the exchange roughly 65 ms after we see the gap. A TCP connection to the venue's API measured 17 to 25 ms on December 22. Real order latency is not known until a real order is timed.
- Reported beside it: 50 ms (best case), 250 ms and 500 ms (slow cases).

## Score

- **Primary: the Polymarket US mid 10 seconds later**, minus the limit and the fee, in cents per attempt. A miss scores zero. In the quote history the move was complete by 10 seconds (+7.56¢ at 10 s against +7.59¢ at 30 s for the prices that vanished) and the 10-second figure is about half as noisy.
- Reported beside it: 30 seconds, Kalshi's mid, and the official result.
- **Primary population: the first gap per market and side**, the rule every earlier K15 test used. All recorded gaps are reported as a second table and decide nothing.
- Band: mean per attempt with a standard error clustered by New York day, as in the 60-day test.

## Looks and decision

`npm run k15:fast` at any time prints health and warm-up counts. Results of the registered window are read on or after **December 30, January 6, January 13 and January 20**.

- A decision needs **150 attempts, 30 modeled fills, and unknown attempts at 10% or less**.
- **PASS** when the lower bound of the band is above zero. **FAIL** when the upper bound is below zero.
- The first three looks use a **99% band** (z = 2.576). The January 20 look uses 95% (z = 1.96).
- Stop at the first PASS or FAIL. Otherwise continue; after January 20 the result is **INCONCLUSIVE** and the test is closed. No extension, no change of delay, score, threshold or population.

A PASS supports one thing only: proposing a timed live trial of one contract, with its own registration and the operator's explicit approval, whose first job is to measure real order latency. A FAIL or INCONCLUSIVE closes the 15-minute Polymarket US idea, and the recorder is switched off.

## December 23 note: fill counts seen before the first look

The first version of the grader printed fill and miss counts for the registered window before a look. On December 23, about three hours into the window, it showed 13 first gaps: 6 fills at 50 ms, 2 at 100 ms, none at 250 or 500 ms. No score was computed or seen. The grader now prints health and warm-up counts only until December 30. No rule changed; the early looks already use the 99% band.
