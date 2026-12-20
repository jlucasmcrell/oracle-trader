# Offline trading profit and expenses

Run `npm run profit:report` from the checkout with Node 24. Both this report and the [sizing grader](PREREGISTERED-leadlag-size-comparison.md) read local files only and emit JSON to stdout. Use `--dir PATH` for an alternative app-data folder, `--settlements PATH` for a Kalshi cache, or `--ledger PATH` for a local adjustments file. Pass options after `--` under npm. No credentials or external requests are required.

## Reading the totals

- **Kalshi** uses the execution archive and `data/leadlag-history/settlements.json`. The existing `npm run leadlag:history` workflow refreshes outcomes via public market requests separately. Unsettled stakes are reported separately and carry no assumed gain or loss. The settled result already includes fees. Lead-lag uses the same 15-minute market attribution as the history script. Duplicate IDs, unknown fill conventions or invalid payouts block the report.
- **Polymarket US** prefers the app's `polyus-ledger-summary.json` when the full cash replay is less than eight hours old, covers all 509 or more archived fills through the latest trade and agrees with fees, cash, funding and open-cost basis to half a cent. The replay must have certified the inventory and external cash flows. Neither a simple balance nor a previous paper or provisional result qualifies.
- Both automatic sources require the reconciler's archive count and retained IDs to match, healthy page overlap and a successful run in the past 15 minutes for inclusion in combined results. The optional complete flat statement below can supply Polymarket US instead. Conflicting totals stop the report. Check each source's date. Reported combined profit covers settled Kalshi and realized Polymarket US only. A null subtotal means a source could not be established. IBKR's local ingested count is shown separately. Its paper results and any unverified live activity are excluded.
- **Expenses** cover the first archived live trade through the current New York date. Model costs use the same request IDs and reported USD charges as `npm run costs:report`. That script groups by UTC. This one uses New York dates. Exact duplicate requests count once. The known-expense figure is provisional. Unknown charges stay visible, including failed or direct-provider requests, missing history, power and subscriptions. No credit balance is interpreted as a charge. Taxes and unrelated sunk costs are outside this measure.

The report provides routine accounting for live trades. It does not compute interim paper-sizing results or expose the prospective cohort separately.

## Local adjustments

Only if needed, create `data/profit/adjustments.json` in the ignored data directory. Preserve a copy and use local reference labels. Avoid account numbers, API keys and raw statements. A minimal empty ledger is valid.

```json
{
  "version": 1,
  "expenses": []
}
```

A sample with review fields follows. Replace the example expense with documented costs. Divide recurring bills by their service days and use unique line IDs. Charge only incremental USD per New York day. Categories are `electricity`, `data`, `hardware`, `other` and `model-unpriced`. The last category covers only invoice amounts missing from automatic model logs. Never add execution fees, deposits, credit purchases or an invoice total that includes charges already logged. The validator checks IDs, but cannot recognize two different labels for the same expense.

```json
{
  "version": 1,
  "expenses": [
    { "id": "example-2026-12-21", "date": "2026-12-21", "category": "electricity", "usd": 0.04 }
  ],
  "expenseReview": { "from": "2026-12-21", "through": "2027-03-20", "complete": false },
  "sizeReview": {
    "from": "2026-12-21", "through": "2027-03-20",
    "rulesUnchanged": false, "coverageComplete": false, "safetyStopsRespected": false
  }
}
```

Set expense completeness only after checking bills, failed requests, coverage gaps and any verified zero charges over the stated dates. An empty expenses array is enough for verified zero additional expenses. Lifetime completeness requires the entire live period. The size comparison uses only its fixed 90 dates. Review its three flags against actual deployment, configuration, downtime and safety records after March 20. Never attest to an unverified fact. The grader additionally checks all dated signals, execution coverage and reconciler data.

### Alternative Polymarket US statement

When the automatic replay is unavailable, add this optional top-level object using a complete USD statement from inception with no open positions. These figures are **illustrative only**. Include every funding row with its unique label. Deposits and bonuses are positive, withdrawals negative and transfers signed. Trading commissions, netting, rebates and liquidity rewards belong in the independently calculated realized result. Cash minus outside funding must agree with the after-fee result. Use the true lifetime fill count and include any subsequent trades. Remove obsolete statements when the ledger advances.

```json
{
  "polyUsStatement": {
    "currency": "USD", "complete": true, "through": "2026-12-20",
    "fills": 509, "openPositions": 0, "closingCash": 40, "realizedAfterFees": -10,
    "funding": [
      { "id": "example-deposit", "kind": "deposit", "usd": 50 }
    ]
  }
}
```

## September discrepancy

The [September 15 viability review](reports/ORACLE-TRADER-VIABILITY-REVIEW-2026-09-15.md) reconciled a flat account to −$20.86065 against $60.71 in deposits and credits. The single September 22 buy later earned $1.3404 after its 4¢ fee, checked against [the September 23 resolution](reports/2026-09-23.md). The [closed fade test](BACKLOG.md) recorded about −$5.52 over 70 subsequent markets. The local archive has 76 buys on those markets and zero commission on those rows.

Together these are an estimated **−$25.04025**. Observed December 20 rounded cash of $38.79 less the earlier $60.71 implied **−$21.92**. Neither September estimate enters the combined result.

The December 20 read-only account replay resolved the difference. The venue recorded $25 in deposits, $20 in referral credit and $18.83 in transfers, for $63.83 in outside funding. That is $3.12 more than the earlier record. The 509 trades, including $6.73 in fees, and 253 resolutions left no inventory and **$38.78965** cash. The trading result was **−$25.04035**. The difference from the September estimate was one hundredth of a cent.

One resolution was neutral. Its position cost $0.93 and the venue's realized amount fell by $0.43, confirming a $0.50 payout. The replay requires the venue's position change to verify that amount, checks total cash and inventory independently, and excludes neutral events from the binary outcome feed. Other unsupported settlement amounts block the replay.
