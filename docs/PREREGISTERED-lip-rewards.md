# Pre-registered: Kalshi liquidity rewards at a $25 size (paper)

Registered 2026-12-01, before the recorder wrote a row. Operator, shown the feasibility scan and asked "Build a
paper-only reward simulator?": "Yes, build it". It trades nothing, reads no key and cannot place an order.

## Why this is open again

BACKLOG 78 closed this on 2026-09-14 because it read Target Size (300-1,000 contracts) as what WE must rest on each
side. Kalshi's rules (help.kalshi.com/en/articles/13823851, read 2026-12-01) describe it as the total depth resting on
each side of the book. No per-participant minimum is stated. A $25 order may therefore earn a pro-rata share. On
2026-12-01 there were 7,186 active programmes, all with a 1,000-contract target, paying about $119,000 a day in total.

The prior is negative: Oracle's live weather quoter lost 2.6c a contract on 653 maker fills, and the shadow quoter's
markout is -2.69c. The question is whether rewards pay for that, on fills we would really get.

The scan that prompted this (two minutes of books, 100 markets picked by reward) chose the idea, not the rule's
result. None of its rows are graded.

## Amendment, 2026-12-01 (before the counted window; no paper P&L had been computed)

The first burn-in panel showed a hole in the design. Ranking by score alone chose markets that hardly trade: 29 of 40
had no volume in 24 hours, and the panel's tape (checked against Kalshi's) had no prints in its first ten minutes.
Rewards would pile up with almost no fills, so the test would neither measure the losses it exists to measure nor
reach its 15 units with a fill. What was looked at: admission volumes, print counts and how many candidates pass at
each volume. No paper fill, reward or P&L. Changes, all of which make a PASS harder:

- Slots **1-20** go to the best score, as before. Slots **21-40** go to candidates that pass the **same screen** and
  traded in the last 24 hours, **busiest first**.
- A new gate: at least 15 units in slots 21-40.
- A PASS also needs slots 21-40 to be net positive in both models.

Also settled before the window: each tape is fetched about every five minutes (it is complete either way). The first
burn-in panel is kept in `burnin-1`, and a new one tests the changed selection.

## Amendment, 2026-12-05 (recording only; no rule changed)

Coverage of the counted window ran at about 93.7% a day against the 90% gate. Most of the shortfall was the
recorder's own back-off: one paced queue served every request, and each rate limit on the trade endpoint (569 of the
first 607) paused the book polls too, for 30 s. Trades now have their own queue, so only the tape waits (it is fetched
from where it left off, so it loses nothing), and a rate limit on the book side pauses it for 15 s instead of 30.
Restarted at 10:18:47Z on 2026-12-05. What was looked at: request, rate-limit and coverage counts from the
heartbeat and the poll rows. No paper fill, reward or P&L. The fill, reward and decision rules are unchanged.

## Timeline (fixed)

- Before **2026-12-02T00:00Z**: burn-in, in its own folder, for plumbing only. Never graded; its P&L is not printed.
- Counted window: from 2026-12-02T00:00Z, with an empty panel and a fresh start.
- First read: window ending **2026-12-09T00:00Z**, read from 00:30Z that day.
- If that read does not decide: final read on the whole window ending **2026-12-16T00:00Z**. The first decisive read
  stands. The recorder stops itself after that. Kalshi's programme is due to end 2027-01-01.

## The recorder (fixed)

`scripts/lip-shadow.mjs`, public data only.

- **Panel:** up to 40 paper units of **$25** each. One unit per event and at most three per series at a time.
- **Choosing a unit** (hourly, only to fill empty slots): among running liquidity programmes with a market open, at
  least six hours left, a bid on both sides and total depth at or above target on both sides, score by
  *estimated reward per day minus 5c per expected filled contract* and keep those above zero that would earn at
  least $1 in the time left. Slots 1-20 take the best scores, then slots 21-40 the busiest of the rest (amendment). Expected fills are our pro-rata share of each best level times half of the last
  24 hours' volume. Each takes the lowest free slot in its group. The 5c is a fixed screening prior, not a result.
- **A unit stays** until its programme ends, its market closes (seen at the hourly check; a pause is not a close) or
  the window ends. It is never dropped for losing.
- **Data:** each unit's book, down to the level where the target is reached, every 4-6 s (random), written when it
  changes, with a row for every poll so missing time is known. Its whole public trade tape. Block trades do not count.

## The paper trader (fixed, replayed offline by `scripts/lip-gate.mjs` from `scripts/lib/lip-model.mjs`)

- **Size:** n = floor($25 / (best YES bid + best NO bid)) at admission, at most 250 contracts a side.
- **Quotes:** post-only, joining the best bid on each side, never improving it. If the best bid moves either way, the
  quote follows at the next poll and goes to the back of the queue. Every change takes **one second** to take effect,
  and the old quote can still be filled in that second. A partly filled quote is not topped up until it is empty or its
  price moves; cutting its size keeps its place. No quote when either side is empty or the book is crossed.
- **Inventory:** net position at most n each way. Matched YES and NO pairs pay $1 at once. Inventory plus resting
  orders never use more than the unit's $25, less its realised losses; gains are not reinvested.
- **Fills, two models:** a print through our price fills the whole order. A print at our price:
  - **back**: first uses up the size displayed ahead when we joined. That size can only shrink: by prints, and when
    the displayed size at our price falls below it (cancels are credited to us).
  - **front**: fills us first.
  The two models are both graded because fills COST money here: undercounting them would flatter the result.
- **Fees:** the series' maker fee where it has one, and the taker fee on exits. Each is rounded up to $0.0001 a fill
  (an exit is one order per price level).
- **At the end of a unit:** if the market had closed by then, held inventory takes the settlement result. Otherwise
  it is sold into the last recorded bids, after the taker fee. Contracts the recorded bids cannot absorb count as zero.
- **Recorder gaps:** quotes stay resting, so they can still be filled from the backfilled tape, but earn nothing.

## Rewards (fixed)

Per poll, for each side, from the recorded book:

- The snapshot counts only if **other people's** depth reaches the target on both sides, without our order.
- Reference price: the first level where cumulative size (with our order) reaches a fifth of the target. At or above
  it an order scores its size; below it, its size x discount^(ticks below). Levels count from the best bid down to
  the one where the target is reached.
- **Strict (decides):** our order scores only if the size ahead of it, including the queue at its own price, is below
  the target. Everyone else's size at the last counted level is still in the denominator. Kalshi's page says an order
  scores when it "helps reach the Target Size", and does not say whether the back of a deep level qualifies, so the
  stricter reading decides. **Loose** (every order at a counted level) is printed and decides nothing.
- A unit earns pool x the sum over polls of ((YES share + NO share) / 2 x seconds since the last poll, at most 10)
  / the programme's full length. Time before we joined earns nothing.
- Any per-account cap in the programme applies. The total is rounded down to the cent, and **under $1 pays nothing**,
  also for a unit cut off by the end of the window.

## Metric and gates (fixed)

**Net per unit-day**: (payouts + trading cash + exit value - fees) / days admitted, per $25 unit, as a ratio of
totals. 90% band: bootstrap over **series** (4,000 draws, fixed seed). Judged on the **worse** of the back and front
models: the lower mean, and the lower bottom of the band.

A read can decide only if all of these hold (otherwise it continues):

- at least 25 units, in at least 15 series; at least 15 units in slots 21-40; and at least 15 units with a fill in
  the back model;
- polls cover at least 90% of the window;
- at most 5% of units have an incomplete tape, and at most 5% have an exit priced on a book over 10 minutes old;
- every result the grade needs is known. It waits up to three days after the read; then unknown results count as zero.

## Decision (fixed, read by hand)

- **PASS:** worse band wholly above zero, worse mean at least **$0.25 per unit-day** (1% a day), and the **deploy
  cohort** (slots 1-4, the $100 we could really commit) and the **busy slots** (21-40) are each net positive in both
  models. A small live test may then be
  **proposed**, under its own registration and only with the operator's approval. It authorises no order.
- **FAIL:** worse mean under $0.25 per unit-day. Closed.
- **Otherwise:** continue to the final read, then INCONCLUSIVE and closed.

Printed and deciding nothing: rewards and trading P&L separately, the loose scoring, and fill counts. Before the first
read the grader prints **health only**: `--health` never loads a price, size or result, and the verdict refuses to run.

## Known limits

- Kalshi scores one random moment each second; this samples every 4-6 s.
- Our paper orders do not change anyone else's behaviour: real makers may improve on us or leave.
- A print's order within the same poll interval is known, but the book between polls is not. The `back` queue
  position is an upper bound after cancels, because new arrivals behind us can hide them; `front` bounds it below.
- $25 per unit times 40 units is a panel for learning, not a portfolio we could fund. Only slots 1-4 resemble one.
- Seven or fourteen days see few rare, large moves, so the bootstrap band cannot show them all.
- Two looks raise the chance of a false pass slightly; the bar and the worse-of-two rule are meant to absorb that.
- Kalshi can change or end the programme at any time.
