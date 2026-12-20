# IBKR historical follow-up · December 20, 2026

The first three reviews cover recovered **paper** entries from October 14–30, 2026. They cannot reconstruct what the screen showed on October 8 or 12. The fourth uses only public price history through November 17. The new [spot-first study](PREREGISTERED-ibkr-spot-recovery.md) starts December 21 and contributes no observations.

| Read | Due | December 20 disposition |
|---|---|---|
| 191 · Longshot fade | Oct 8 | Gate unmet. Only 3 losses in 61 resolved trades. The lower bound is negative. |
| 110 · First live order | Oct 8 | No qualifying strategy. Close this historical eligibility check without activation. |
| 225 · Recalibration entry | Oct 12 | Yes. Recovered entries include the named MLAXG race on October 14. Close the entry check. |
| 242 · ForecastEx political slope | Nov 17 | Historical fit completed. The improvement in the 60-day sample is inconclusive. No promotion. |

## Evidence and limitations

The October 30 16:25 ET archive contains 228 closed trades and 58 open positions. Every logged scan from 25,720 through 25,803 shows the same counts and zero pending orders. [Recovery](../scripts/ibkr-recover.py) added 56 complementary 0/1 settlements from [ForecastEx daily prices](https://data.forecastex.com/prices/). It preserved one unresolved fade and one unresolved benchmark position. The frozen recovery file has SHA-256 `9369456fc3b51b8d0080c6e87c10b580eacc1305331c6a6809aff1cb0c610a92`. It contains 284 closes. No new trades were simulated for this review.

The [original eligibility check](../scripts/ibkr-lab-gate.ts) on the unmodified archive found zero eligible arms. The table applies the same sample thresholds and contract-weighted daily clustering to the frozen recovery, excluding unresolved positions. Recovered closes use economic expiry as the UTC closing timestamp. Those bounds are a sensitivity check because the actual time of posting is unknown.

| Paper strategy | Closed | Losses | Events | UTC closing days | Net | Mean ¢/contract | 95% lower bound ¢ |
|---|---:|---:|---:|---:|---:|---:|---:|
| Longshot fade | 61 | 3 | 42 | 14 | −$0.52 | −0.85 | −5.37 |
| Spot-first | 24 | 3 | 19 | 8 | +$2.80 | +11.67 | +2.75 |
| Convergence | 4 | 0 | 4 | 2 | +$0.76 | +19.00 | −44.53 |
| Recalibration | 9 | 2 | 5 | 4 | −$0.02 | −0.22 | −41.87 |
| Weather | 76 | 61 | 21 | 10 | −$6.33 | −8.33 | −17.61 |
| Benchmark control | 16 | 13 | 8 | 7 | −$1.61 | −10.06 | −18.93 |
| Settlement control | 94 | 57 | 43 | 10 | −$9.80 | −10.43 | −22.46 |

**191.** Fade earned −$1.01 on the archive's first 50 closes. Its 11 additional settled winners added $0.49. Even a full dollar payout on the unresolved $0.97 position would leave a $0.49 loss. The original benchmark has fewer than the 30 closes required by [lab review](../scripts/lab-review.py), so it cannot support a comparative verdict. Fade exceeded the settlement control's mean by 9.57¢ per contract, a descriptive difference across different mixes of markets. Its absolute result and loss sampling both fail the promotion test. No new fade entries are scheduled under the recovered study.

**110.** The [lab](../src/main/strategies/ibkrLab.ts) requires 30 closes, 10 event groups, three closing days, usable dispersion and a positive lower bound. Settlement strategies also need 15 sampled losses or 250 closes. Spot-first falls short on both the close count and loss sampling. No other candidate has a positive lower bound. Controls cannot qualify. There is no basis for a first live order.

**225.** The earliest recoverable calibration fill was G16FL_110326_REP on October 14 at 13:25 UTC. MLAXG_110326_SP followed at 16:31 UTC, with one NO contract at 98¢ plus 1¢ fee. Its [December 11 final](https://data.forecastex.com/prices/daily_prices_20261211.csv) yielded 1¢. The nine entries cover five event groups, with seven wins and two losses. The 60-day hold limit remains unchanged. A separate marked-to-market experiment would need its own preregistration and cohort. This check resolves only whether an entry fired.

## 242 · ForecastEx election calibration

**No live qualification.** The 1.15 adjustment modestly improved forecast accuracy on this sample. Restricting the analysis to prices within 60 days of expiration leaves a plausible range that includes worse forecasts. The [original Kalshi estimate](../scripts/backtests/calibration_slopes.py) was a linear slope with an intercept. [Oracle](../src/main/strategies/ibkrSignals.ts) multiplies the log odds by 1.15. A linear estimate near 1.15 cannot validate this different transformation.

We downloaded all 808 [ForecastEx daily price files](https://data.forecastex.com/prices/) from September 1, 2024 through the registered cutoff of November 17, 2026. We verified dates, hashes and the 1,121,681,258-byte total against the [public listing](https://forecastex-public-data.s3.amazonaws.com/?delimiter=/&prefix=prices/). We used dated US election products with matched, complementary binary settlements on or after expiry. The sample includes the 2024 presidential, House control and Senate contracts. Government policy questions and races still awaiting certification are outside this estimate.

The following choices were made retrospectively. Take each contract's last positive-volume day 7–13 days before the vote. Use the midpoint of the YES closing price and one minus the NO closing price. Give each race equal weight, dividing it across its available contracts. Group the two national presidential claims together. Of 782 supported labels with trading activity and verified outcomes, 196 had usable prices in this window. The 60-day restriction uses calendar days to contractual expiry. All 2024 observations were outside that limit.

| Sample | Labels / races / voting dates | Linear slope | Fitted log-odds multiplier | Brier score, unchanged → 1.15 | 95% interval for change |
|---|---:|---:|---:|---:|---:|
| All years | 196 / 119 / 21 | 1.230 | 1.819 | 0.09056 → 0.08659 | −0.00640 to −0.00005 |
| Within 60 days | 170 / 96 / 20 | 1.182 | 1.605 | 0.08663 → 0.08382 | −0.00541 to +0.00114 |
| 2026 only | 157 / 89 / 15 | 1.177 | 1.597 | 0.08228 → 0.07951 | −0.00539 to +0.00136 |

Lower scores are better. The intervals resample whole voting dates 10,000 times. With few dates, correlated races and nonrandom exclusions, they are descriptive. At 1–7 days before the vote the 60-day subset improves by just 0.00043, with an interval from −0.00306 to +0.00434. Weighting the main sample by the chosen day's volume instead produces a linear slope of 1.948, showing sensitivity to concentration. An independent paired VWAP check found only 18 of 84 active general-election labels from October 27, 2026 had confirmed finals by November 17. Do not infer trading profit from these scores. Daily closes cannot establish simultaneous executable offers, size, slippage or net returns after fees.

The local [reproduction notes and results](C:/Users/Joe/Documents/ChatGPT/Money/audit-2026-12-20/forecastex-242/README.md) describe the sample, exclusions and files. The fit is retrospective. It does not alter the calibration setting or the new paper trial.
