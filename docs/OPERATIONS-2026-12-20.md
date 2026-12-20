# Oracle Trader deployment, December 20, 2026

All review dates below use New York time. The three trials begin December 21 at midnight. No paper trial can activate live trading. Kalshi lead-lag remains the sole live arm. Keep existing stops in force.

## Checks and recovery

On BEAST, the previous deployment contained one main process. Both changes were deployed through WMI after verifying the absence of pending orders in the trading state and the order journal. The original bundle was saved under `tmp/pre-research-20261220-0831`. Do not use an old binary against the recovered ledger. It would ignore the new study lock.

The IBKR lab was the only state file manually replaced. The damaged file is beside the ledger as `ibkr-lab.json.bak-20261220-083206-before-recovery`. The staged copy and evidence are in the local Money audit folder under `audit-2026-12-20/ibkr`. Run `python -B scripts/ibkr-recover.py <evidence-folder>` to revalidate the candidate. Never reinstall the snapshot over later scans. The 84 uninterrupted records through the crash support carrying the original 58 positions forward. We added 56 official closes and preserved the other two as unresolved. The recovered simulator began at 284 closed positions. The 08:33:33 backup on D passed verification with the recovered file included.

The simulator requires the marker `ibkr-spot-20261221`, paper mode, one contract, no live strategies and no live records. Gateway came up on port 4001, which Oracle labels live. Market data and account reads are separate from the paper strategy. We observed fresh two-sided quotes and advancing paper scans. Do not infer the broker's read-only setting from the port. The operator controls the Gateway session and should keep API access read-only. The installed standalone launcher on BEAST is `C:\Jts\ibgateway\1050\ibgateway1.exe`. The old shortcut targeted a missing executable.

The US reconciler now limits stalled requests and discards any late results. Its complete archive has 509 fills. The account replay checks cash and inventory independently. A neutral resolution is validated from the cash movement and excluded from binary labels. The resulting verified aggregate is written under the app's user-data folder as `polyus-ledger-summary.json`. See the [profit report](PROFIT-REPORT.md) for amounts, the funding bridge, expense inputs and exclusions.

The PC clock was about 1.38 seconds slow at deployment. The US paper recorder checks two independent time sources and rejects uncertain readings. This only corrects the comparison with US exchange time. No system setting or signature clock was changed. An old Auto-Trader model-key decryption warning persisted across restarts. Kalshi and US account reads both authenticate independently. No key was edited.

## Monitoring and research

The final build started at 08:40:24 ET. We confirmed one Oracle main process, unchanged trading configuration, a $149.11 Kalshi account read and fresh lead-lag scans. The US archive refreshed at 08:41:54, the verified cash replay completed at 08:42:24 and the first paired warmup observation was recorded at 08:43:26. A subsequent dry sentinel pass reported Gateway up and the page healthy. Open issues were low OpenRouter credit, the weekly report and 14 overdue reads. All 33 test suites, TypeScript and the production build passed.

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

## Outstanding work

The last weekly CullGate report found on deployment was October 30. Task details are admin-owned. These commands are for the operator in administrative PowerShell. The first two inspect the job. The last command disables future launches of the three closed experiments identified in the handoff. It does not stop already running processes.

~~~powershell
Get-ScheduledTask -TaskName OracleTrader-CullGate | Select-Object TaskName, State, Actions, Triggers
Get-ScheduledTaskInfo -TaskName OracleTrader-CullGate | Select-Object LastRunTime, LastTaskResult, NextRunTime
'OracleTrader-LateGame','OracleTrader-NewMarkets','OracleTrader-PolyConsensus' | ForEach-Object { Disable-ScheduledTask -TaskName $_ }
~~~

Seven of the 21 older reminders were closed with evidence in reads.json. Two had in-app decisions, one was reported, one expired, two were retired and one was superseded by the operator. Item 268 is also complete. Keep the remaining 14 visible.

- 1, 202, 86b and 40/75b are recurring or conditional oversight. The critic cannot grade the sole lead-lag arm.
- 146b, 147b and 177 have prior reads with missing follow-ups or a frozen source. The current entry floor is unchanged.
- 240, fade-v3 and 145b involve retired or changed strategies. Disabling one does not establish its original verdict.
- 191, 110, 225 and 242 are older IBKR work. Neither their dates nor their old actions authorize a real order. Do not mix the new sample into the older reads.
