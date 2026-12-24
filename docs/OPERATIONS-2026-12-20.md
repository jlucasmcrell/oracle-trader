# Oracle Trader deployment, December 20, 2026

All review dates below use New York time. The three trials begin December 21 at midnight. No paper trial can activate live trading. Kalshi lead-lag remains the sole live arm. Keep existing stops in force.

## Checks and recovery

On BEAST, the previous deployment contained one main process. Both changes were deployed through WMI after verifying the absence of pending orders in the trading state and the order journal. The original bundle was saved under `tmp/pre-research-20261220-0831`. Do not use an old binary against the recovered ledger. It would ignore the new study lock.

The IBKR lab was the only state file manually replaced. The damaged file is beside the ledger as `ibkr-lab.json.bak-20261220-083206-before-recovery`. The staged copy and evidence are in the local Money audit folder under `audit-2026-12-20/ibkr`. Run `python -B scripts/ibkr-recover.py <evidence-folder>` to revalidate the candidate. Never reinstall the snapshot over later scans. The 84 uninterrupted records through the crash support carrying the original 58 positions forward. We added 56 official closes and preserved the other two as unresolved. The recovered simulator began at 284 closed positions. The 08:33:33 backup on D passed verification with the recovered file included.

The simulator requires the marker `ibkr-spot-20261221`, paper mode, one contract, no live strategies and no live records. Gateway came up on port 4001, which Oracle labels live. Market data and account reads are separate from the paper strategy. We observed fresh two-sided quotes and advancing paper scans. Do not infer the broker's read-only setting from the port. The operator controls the Gateway session and should keep API access read-only. The installed standalone launcher on BEAST is `C:\Jts\ibgateway\1050\ibgateway1.exe`. The old shortcut targeted a missing executable.

The US reconciler now limits stalled requests and discards any late results. Its complete archive has 509 fills. The account replay checks cash and inventory independently. A neutral resolution is validated from the cash movement and excluded from binary labels. The resulting verified aggregate is written under the app's user-data folder as `polyus-ledger-summary.json`. See the [profit report](PROFIT-REPORT.md) for amounts, the funding bridge, expense inputs and exclusions.

The PC clock was about 1.38 seconds slow at deployment. The US paper recorder checks two independent time sources and rejects uncertain readings. This only corrects the comparison with US exchange time. No system setting or signature clock was changed. An old Auto-Trader model-key decryption warning persisted across restarts. Kalshi and US account reads both authenticate independently. No key was edited.

## Monitoring and research

The morning research build started at 08:40:24 ET. We confirmed one Oracle main process, unchanged trading configuration, a $149.11 Kalshi account read and fresh lead-lag scans. The US archive refreshed at 08:41:54, the verified cash replay completed at 08:42:24 and the first paired warmup observation was recorded at 08:43:26. A subsequent dry sentinel pass reported Gateway up and the page healthy. Open issues at that point were low OpenRouter credit, the weekly report and 14 overdue reads. All 33 test suites, TypeScript and the production build passed.

The sentinel checks the [status page](http://127.0.0.1:8787), scans, each applicable fill journal, cash replay, backup status, IBKR ledger, weekly CullGate report and overdue reads. The dashboard reflects the last scheduled sentinel probe of Gateway, which can lag by 15 minutes. The page was restarted using its original arguments. Its existing listener accepts all IPv4 interfaces without a key. External reachability was not tested. A sentinel recovery of a missing page uses loopback only. It never replaces a running or protected page.

Use these commands from the repository to check operation without opening the trial results.

~~~powershell
node scripts/sentinel.mjs --dry
node scripts/due-triggers.mjs
node scripts/polyus-k15-execution-gate.mjs --health
node scripts/leadlag-size-gate.mjs --health
npm run leadlag:history
npm run profit:report
~~~

The history command refreshes public outcomes and rewrites the local cache. The profit report reads local files. The three reviews are recorded in [reads.json](reads.json) with exact commands.

| First permitted review | Study | Minimum evidence |
|---|---|---|
| February 19, 2027 | [US BTC paper execution](PREREGISTERED-polyus-k15-execution.md) | 60 complete days, 500 attempts, 100 modeled fills, official US outcomes, costs and coverage checks |
| March 21, 2027 | [Kalshi observed size and paper cap](PREREGISTERED-leadlag-size-comparison.md) | 90 complete days, 1,000 distinct settled orders, reviewed expenses, configuration, coverage and safety records |
| March 21, 2027 | [IBKR spot-first and settlement control](PREREGISTERED-ibkr-spot-recovery.md) | 30 closes, 10 groups and 3 days on each side, 15 observed losses or 250 closes in spot-first, all finals |

## Gemini review and operator tasks

The second deployment started at 09:15:55 ET. The operator approved **Gemini for report-only nightly checks with no paid fallback**. The scheduler retains its existing 06:00 UTC target, hourly check and retry limit of three attempts per UTC day. The successful December 20 report is preserved. The first new scheduled report is due December 21. The app now sends only seven operational status labels to Gemini 3.5 Flash Lite using `GEMINI_FREE_API_KEY`. It never uses the other Gemini key, the saved endpoint, OpenRouter or a second provider for this report. No parameter changes can run from a review. Legacy auto-apply fields are ignored.

Only the states current, stale, unknown and error are sent for the two scan timers, three reconciliations, US cash replay and paper scanner. No raw logs, order or position data, balances, results, settings or credentials are included in the packet. Only the API key for the request goes to Google's authentication header. A one-sentence reply goes to the existing reporting path. Flags come from local checks. The synthetic failure case and the actual seven-label check both succeeded. Usage returned no dollar amount. A key name does not establish its billing tier. [Google's service terms](https://ai.google.dev/gemini-api/terms) describe the data policy for unpaid services.

For a manual provider test, `node scripts/tests/run.cjs scripts/gemini-review-check.ts` sends synthetic labels. Adding `--health` uses current operational labels. This makes one provider request without replacing a scheduled report. Neither test publishes an alert. Existing critic, forecast and hunch integrations are separate. If one of those features uses OpenRouter, the sentinel checks credit and alerts on low credit for the following seven days. The saved legacy DeepSeek credential still fails to decrypt. It is preserved and excluded from the nightly review. Re-enter a credential only if another feature actually needs it.

The old CullGate command skipped the grader once its directory existed. The replacement directly invokes `node scripts/cull-gate.mjs --report` through the headless console. Re-running the operator script is safe when definitions match. It verifies the original task identities, prepares backups, and compares the effective definitions with Windows Task Scheduler to account for omitted defaults. It never launches or stops a process.

~~~powershell
# Read-only preview
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Oracle_Recovery\oracle-trader\scripts\repair-oracle-weekly.ps1" -DisableClosed
# Operator only, as Joe in Administrator PowerShell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Oracle_Recovery\oracle-trader\scripts\repair-oracle-weekly.ps1" -DisableClosed -Apply
Get-ScheduledTaskInfo -TaskName OracleTrader-CullGate | Select-Object LastRunTime, LastTaskResult, NextRunTime
~~~

Joe applied the repair on December 20. At 09:22 ET we verified all four installed definitions against the originals in `data/task-backups/20261220-091931-399`. The second backup in `20261220-092207-794` covers the last two tasks. CullGate retained its enabled Friday trigger with the corrected action. LateGame, NewMarkets and PolyConsensus are disabled. The two existing LateGame and NewMarkets processes were left running. A repeat preview proposed zero changes. Checks rejected simulated privilege and trigger changes. No additional administrative step is needed.

The December 20 unscheduled catch-up graded 71,918 of 117,360 past-close observations before a public HTTP 429. Collection stopped and saved its progress in `data/cull-gate/settled-cache.json`. The [partial report](../data/cull-gate/catchup-20261220.txt) has no December coverage. Use `node scripts/cull-gate.mjs --catchup --offline` to repeat it without new requests. Manual catch-ups never clear the overdue weekly alert. Wait for the next successful Friday report to confirm scheduling.

All 36 suites passed, along with TypeScript and a production build. The later app check found one main process, the same live configuration hash, advancing lead-lag and IBKR paper scans, a healthy status page and Gateway up. Only Kalshi lead-lag was enabled for live orders.

## Disposition of the 14 remaining reminders

- **1.** No active strategy uses the critic. The retained 1,344 decision records contain no lead-lag review. Of 220 older matched orders the actual eligibility rule would have blocked every one. No evidence supports enabling a veto. Revisit only when a critic-eligible strategy is under consideration.
- **202 and 40/75b.** No fill-window warning. The newest 200 fills spanned 260.39 hours and the seven-day rolling minimum was 244.34 hours, well above 12. The current state and 99 retained snapshots across 30 dates showed zero open trades, below the trigger of 60 on three days. Recheck December 27.
- **86b.** Seven days through December 20 at 14:00 UTC. With the Kalshi public data limit in force we used local outcomes and collector records plus public Gamma resolutions. Five series had market-wide records, 31 disagreements among 3,320 comparisons. HYPE had owned-window coverage only, BNB had no coverage. The registered universe covered 95 fills, with 3 fills in disagreeing windows losing $1.47. Four supplemental ZEC fills were analyzed separately. The registered under-three-minutes and within-five-basis-points group had 28 fills across eight UTC dates, +$6.59 after fees, +22.14¢ per contract with 95% interval +10.76¢ to +33.52¢. Spot distance was available for 64 of 95 fills. No filter change. Next Monday use `npm run leadlag:history` then `npm run leadlag:basis` after settlement. The latter generates a read-only input from the archive, uses local Kalshi outcomes and batches the external Gamma lookups.
- **146b and 147b.** The reconstructed October 9 result after the 6¢ rule took effect was +$90.94 across 2,180.10 contracts, with a 95% interval of −0.32¢ to +8.67¢ per contract. The earlier order-book-only subset could not be recovered. The endgame source contained rounding artifacts and did not establish 100 qualifying observations. No exception or lower floor.
- **145b and fade-v3.** Mean reversion had sufficient flow. Its October 9 strategy-specific interval and the comparison of excluded fade opportunities cannot be reconstructed. The September 30 fade ladder stop followed 101 trades losing $1.79 with the 80% interval crossing zero. The lifetime archive cannot supply missing attribution. Neither original test has a verified full verdict.
- **177.** The retained book paths cover 190 mean-reversion trades. All 11 tested exit policies reduced the observed result, by 3.22¢ to 7.27¢ per contract. No exit change.
- **240.** The legacy Polymarket lab is disabled. Surviving post-move longshots lost $3.01 on 122 settlements and favorites lost $5.01 on 120. Improvement orders lost $2.385 on 47 closes. The old join and reversion strategies had already retired. Close the old review without resetting this cohort. Modified padding or passive exits would be separate untested proposals.
- **191, 110, 225 and 242.** [Historical IBKR results](IBKR-FOLLOWUP-2026-12-20.md) do not support live activation. The ForecastEx price history covers 808 days. Among 96 election races inside the 60-day horizon, the accuracy change was inconclusive. This review is separate from the new spot-first study.

## Automated trading and the Paper / Live switch

Operator, December 24: "Oracle should always be live. Both should continue working whether it's live or paper." Until then one setting did both jobs, and a click on Paper on December 22 stopped lead-lag until December 24 at 09:47 UTC.

`config.json` now holds two settings. `executionMode` is **Automated trading** (On is `live`): every strategy reads it and nothing else moves it. The top bar shows it as ON or OFF, with **Turn on** when it is off, and turning it off is in Settings. `manualMode` is the top bar's **View & manual orders** switch: the account shown and where orders you place yourself go. Paper tests keep their own ledgers and run either way. After a restart, check that `executionMode` is `live`.

## Every test shows in the app

Operator, December 22: "Everything should always show in the app." The **Tests and recorders** panel sits under the Account pane on the Kalshi, Polymarket US and IBKR tabs. It lists every paper test and recorder as needing attention, live, running, paused or ended, plus the open dates in `docs/reads.json`. It refreshes every 30 seconds.

`src/main/strategies/testBoard.ts` reads state files, heartbeats and file times only. It never opens the tape of a test before its read date. When you add or close a test, update `RECORDERS` or `CLOSED` there. A log or `data` folder written in the last day that neither list describes appears as "Unlisted recorder".

After a restart the 60-day Bitcoin row can read "No matching Kalshi price" for several minutes while the app detects Kalshi's price convention.

## Bitcoin 15-minute instant-reaction test

Paper only, registered December 22 in `docs/PREREGISTERED-polyus-k15-fast.md`. `src/main/strategies/polyusK15Fast.ts` runs inside the existing K15 recorder and looks for the Kalshi versus Polymarket US gap every 20 ms instead of every 2 seconds. For each gap it writes the attempt, every Polymarket US book update for the next 1.5 seconds, and both venues' prices 10 and 30 seconds later, to `%APPDATA%\oracle-trader\polyus-k15-fast.jsonl`. It has no order interface.

Counting runs December 23 to January 19. `npm run k15:fast` prints health and warm-up counts at any time, and the result on or after December 30, January 6, January 13 and January 20 (the four entries in `docs/reads.json`). The app row is **Bitcoin 15-minute instant reaction, 28 days**. It is switched off with the same `k15ShadowEnabled` setting as the other K15 recorders. The earlier one-off score of the quote history is `npm run k15:markout`.

## One-day Bitcoin paper account

Open **Polymarket US** to see the 24-hour card. **View paper account** or **Paper (simulated)** in the Account pane displays the standalone balance and the cost of open contracts. The card refreshes every five seconds from a saved snapshot, which updates on paper activity and roughly every 30 seconds. The top-bar Paper / Live switch sets this view and where your own orders go. It does not affect automated trading. The separate older accounts are under **Other paper tests**.

The 10:09 ET display update required one app restart. The wallet and previous build were backed up in `tmp/pre-btc-ui-29aa8ab`. We verified that the original start time, cutoff and recorded attempts carried forward. Include any gap during feed initialization in the coverage assessment. No paper trading time was added.

Joe selected the US 15-minute Bitcoin strategy alone. One simulated account began with **$38.79** at 09:47:02.799 ET on December 20. The balance comes from the verified US cash ledger rounded to cents. No deposit, live order or change to the older paper accounts was made. The app was restarted through WMI after checking the order journal and saved trading settings. The pre-deployment bundle is in `tmp/pre-btc-day-318f5e4`.

The opt-in file `%APPDATA%\oracle-trader\polyus-btc-day.json` keeps the balance and exact deadline through restarts. Initialization refuses to overwrite an existing session. The hour and minute of the cutoff are the same on December 21, exactly 24 hours later. Ignore markets ending after the cutoff. The account can receive official outcomes for up to an additional hour without admitting trades. The December 21 report is scheduled on this device at 09:48 ET. Review fresh quotes with `node scripts/polyus-day-report.mjs --health`. This standalone ledger has no connection to the order router or the older paper lab's account cards.

The simulator samples current US and Kalshi books once a second. It requires matching BTC windows, at least 60 seconds left, fresh quotes on both sides, and a 4¢ difference after modeled fees. It takes the first qualifying signal per side per market. One simulated contract must still be available within the original limit after 250 ms. No price improvement or promotional rebate is assumed. The model charges the rounded [API taker fee](https://docs.polymarket.us/fees) using 0.0695. Missing or interrupted observations remain unknown. Available cash is debited only for modeled fills. Wins credit $1 on a confirmed US binary outcome.

After the cutoff use `node scripts/polyus-day-report.mjs --out <report.md>`. If outcomes are missing, `node scripts/polyus-day-finals.mjs` can check public US books. Save its JSON output as UTF-8 and pass the path via `--finals <file.json>` when rerunning the report. Supplementary outcomes do not change the wallet. Missing data or early reads can return exit code 2. The registered 60-day trial uses its own recorder, time window, fees and decision rule. Keep its observations sealed. A single day's paper result cannot qualify live trading.
