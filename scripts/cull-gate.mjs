/**
 * Grades what the anti-flood per-series cap threw away.
 *
 * `src/main/venues/cullRecorder.ts` records every market the cap discarded that still had a two-sided book.
 * This settles those markets against Kalshi and prices the counterfactual: if we had taken the entry each
 * strategy's own rule implies, at the recorded quote, paying the real taker fee, what would it have earned?
 *
 * The recorder deliberately stores raw quotes rather than verdicts, so the entry rules live HERE and can be
 * changed without re-recording - and so this never has to duplicate a threshold that drifts in the trader.
 *
 * GET-only, paced, and it trades nothing.
 *
 *   node scripts/cull-gate.mjs                 # every recorded day
 *   node scripts/cull-gate.mjs 2026-09-12      # one day
 *   node scripts/cull-gate.mjs --report        # atomic weekly data/cull-gate/report-YYYYMMDD.txt
 *   node scripts/cull-gate.mjs --catchup       # separate manual report, --offline for saved results only
 *
 * READ THE SIGN CONVENTION BEFORE QUOTING A NUMBER: a positive mean means the cap COST us money by
 * discarding these markets. A negative mean means the cap protected us and should stay exactly as it is.
 */
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from './lib/repo-root.mjs'
import { atomicWrite, loadCullCache, settleCulls } from './lib/cull-settlements.mjs'

const DIR = process.env.CULL_DIR ?? join(process.env.APPDATA ?? '', 'oracle-trader', 'universe-culled')
const OUT = process.env.CULL_OUT ?? join(REPO, 'data', 'cull-gate')
const CACHE = join(OUT, 'settled-cache.json')
const args = process.argv.slice(2)
const offline = args.includes('--offline'), scheduled = args.includes('--report'), catchup = args.includes('--catchup')
const day = args.find(s => /^\d{4}-\d{2}-\d{2}$/.test(s))
if (args.length !== Number(offline) + Number(scheduled) + Number(catchup) + Number(!!day) ||
    (scheduled && (catchup || offline || day)) || (catchup && day)) {
  throw Error('Usage: cull-gate.mjs [YYYY-MM-DD] [--offline] | --report | --catchup [--offline]')
}
const lines = []
function print(line) {
  console.log(line)
  lines.push(line)
}
const tick = s => process.stderr.isTTY && process.stderr.write(s)

/**
 * Entry rules, copied from the strategies' own configured bounds. Each returns the side it would buy, or
 * null. Kept intentionally simple: this measures whether the DISCARDED POPULATION contained winners, not
 * whether a full signal would have fired - a full signal needs candles and book depth the recorder does not
 * keep. Treat a positive result as "worth wiring the real signal at this band", never as a P&L forecast.
 */
// A verdict needs a real sample. Culled markets from one series settle together, so day-clusters matter
// more than raw n; both are required.
// A quote with no bid behind it is not a price - see the note at the lambda fit below.
const MAX_SPREAD_FOR_LAMBDA = 0.1

const MIN_N_FOR_VERDICT = 100
const MIN_DAYS_FOR_VERDICT = 5

const RULES = {
  // meanReversionMinEntryPrice 0.35, with the global 0.05-0.95 tail guard.
  'mean-reversion': (mid) => (mid >= 0.35 && mid <= 0.95 ? 'YES' : null),
  // momentum has no price filter of its own; only the global band applies.
  momentum: (mid) => (mid > 0.05 && mid < 0.95 ? 'YES' : null),
  // The band the fade rescue does NOT cover - the whole point of the audit finding.
  'mid-zone': (mid) => (mid >= 0.12 && mid <= 0.88 ? 'YES' : null)
}

// ---- normal CDF / inverse, for the Wang-Transform fit below ----
/** Abramowitz-Stegun 7.1.26 erf; accurate to ~1.5e-7, far finer than the 1c tick this is applied to. */
function erf(x) {
  const s = x < 0 ? -1 : 1
  x = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * x)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return s * y
}
const Phi = (x) => 0.5 * (1 + erf(x / Math.SQRT2))
/** Acklam's inverse normal CDF. */
function probit(p) {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [-3.969683028665376e2, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pl = 0.02425
  let q, r
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p > 1 - pl) {
    q = Math.sqrt(-2 * Math.log(1 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  q = p - 0.5
  r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

/**
 * MLE of the Wang-Transform risk premium: p_mkt = Phi(Phi^-1(p*) + lambda), so p* = Phi(Phi^-1(p_mkt) - lambda).
 * `obs` are {p: mid yes price at record time, y: 1 if it settled YES}.
 *
 * This is a CALIBRATION estimate, not an edge estimate — see the header note. A positive lambda says listed
 * YES prices sit above realised frequencies in this population; it does NOT license buying NO on everything,
 * because the same number is produced by a venue that mostly lists questions whose answer is no.
 */
function fitLambda(obs) {
  const z = obs.map((o) => ({ z: probit(o.p), y: o.y }))
  const ll = (lam) => {
    let s = 0
    for (const o of z) {
      const pStar = Math.min(1 - 1e-12, Math.max(1e-12, Phi(o.z - lam)))
      s += o.y ? Math.log(pStar) : Math.log(1 - pStar)
    }
    return s
  }
  let best = 0
  let bestLl = -Infinity
  for (let lam = -1.5; lam <= 1.5; lam += 0.001) {
    const v = ll(lam)
    if (v > bestLl) {
      bestLl = v
      best = lam
    }
  }
  // SE from the observed information: -1 / (d2 loglik / dlam2), by central difference.
  const h = 0.01
  const d2 = (ll(best + h) - 2 * bestLl + ll(best - h)) / (h * h)
  const se = d2 < 0 ? Math.sqrt(-1 / d2) : NaN
  // A maximum on the edge of the search grid is not a maximum, and the curvature there is not an SE.
  const atBoundary = Math.abs(best) >= 1.49
  return { lambda: best, se: atBoundary ? NaN : se, atBoundary, n: obs.length, ll: bestLl, llZero: ll(0) }
}

const files = existsSync(DIR)
  ? readdirSync(DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && (!day || f === day + '.jsonl')).sort()
  : []
if (!files.length) throw Error('No culled-market files in ' + DIR)

// Retain the first quote per UTC day and ticker, including across app restarts.
const rows = new Map()
for (const f of files) {
  for (const line of readFileSync(join(DIR, f), 'utf8').split('\n')) {
    if (!line.trim()) continue
    const r = JSON.parse(line)
    if (!r.ticker || !Number.isFinite(r.yb) || !Number.isFinite(r.ya)) throw Error('Invalid quote in ' + f)
    const k = f.slice(0, 10) + '|' + r.ticker
    if (!rows.has(k)) rows.set(k, { ...r, recordedDay: f.slice(0, 10) })
  }
}
const now = Date.now()
const due = [...rows.values()].filter(r => r.close && Date.parse(r.close) < now)
const cache = loadCullCache(join(DIR, 'settled-cache.json'), CACHE)
print('Run ' + new Date(now).toISOString() + ' | ' + (scheduled ? 'weekly' : catchup ? 'manual catch-up' : 'interactive') + (offline ? ' | offline' : ''))
print('Recorded dates: ' + files[0].slice(0, 10) + ' to ' + files.at(-1).slice(0, 10))
print('culled markets recorded: ' + rows.size + ' (from ' + files.length + ' day file(s))')
print('past close and gradeable: ' + due.length)
if (!offline) {
  mkdirSync(OUT, { recursive: true })
  const lookups = await settleCulls(due.map(r => r.ticker), cache, CACHE, {
    onProgress: ({ requests, missing }) => tick('  requests ' + requests + ', tickers remaining ' + missing + '\r')
  })
  print('Public lookups: ' + lookups.requestedTickers + ' distinct tickers, ' + lookups.requests + ' requests, ' + lookups.absent + ' absent')
}
const results = {}
let settled = 0
const coverage = new Map()
let lastCovered
for (const r of due) {
  const res = cache[r.ticker]
  const month = r.recordedDay.slice(0, 7)
  if (!coverage.has(month)) coverage.set(month, { rows: 0, graded: 0 })
  coverage.get(month).rows++
  if (res !== 'yes' && res !== 'no') continue
  coverage.get(month).graded++
  lastCovered = r.recordedDay
  settled++
  const mid = (r.yb + r.ya) / 2
  for (const [name, rule] of Object.entries(RULES)) {
    const side = rule(mid)
    if (!side) continue
    // Taker cost of the side the rule wants, then Kalshi's exact taker fee on it.
    const cost = side === 'YES' ? r.ya : 1 - r.yb
    if (!(cost > 0 && cost < 1)) continue
    const won = side === 'YES' ? res === 'yes' : res === 'no'
    const fee = 0.07 * cost * (1 - cost)
    const net = ((won ? 1 - cost : -cost) - fee) * 100
    const g = (results[name] = results[name] ?? { n: 0, wins: 0, net: 0, sq: 0, byDay: new Map() })
    g.n++
    if (won) g.wins++
    g.net += net
    g.sq += net * net
    // Day buckets: markets culled from one series settle together (a whole NCAAF slate resolves on one
    // afternoon), so counting them as independent overstates confidence the same way day-correlated fills
    // did before clusteredMean existed.
    const dk = (r.close ?? '').slice(0, 10) || 'unknown'
    const b = g.byDay.get(dk) ?? { n: 0, sum: 0 }
    b.n++
    b.sum += net
    g.byDay.set(dk, b)
  }
}
print('settled with a result: ' + settled)
print('Past close without a binary result: ' + (due.length - settled) + ' (excluded)\n')
if (!settled) throw Error('No graded observations. Report not published.')
if (offline && settled < due.length) {
  print('PARTIAL OFFLINE REPORT. Results below describe only the cached subset. Missing dates can bias every estimate.')
}
print('Last recording date with a result: ' + lastCovered)
for (const [month, c] of coverage) print('  ' + month + '  ' + c.graded + '/' + c.rows + ' past-close observations graded')
// ---- Wang-Transform calibration check (Yang, SSRN 6468338: lambda_hat = 0.187 for Kalshi) ----
// Our calibratedYesRate() returns IDENTITY above 10c, i.e. asserts zero bias across 90% of the price range.
// These rows already carry a quote and a settled outcome, so testing that assertion is free.
const obs = []
for (const r of due) {
  const res = cache[r.ticker]
  if (res !== 'yes' && res !== 'no') continue
  // A MID IS NOT A PRICE WITHOUT A BID. Fitting lambda on the hunch ledger gave 1.124 - six times the
  // published Kalshi figure - because 94% of that sample was multi-outcome events (one winner among 15-25
  // listed options) on EMPTY books: 25/25 options with no bid, a one-sided ask at 85-97c, median spread
  // 90c. `(0 + 0.97)/2 = 0.485` reads as an at-the-money market and is nothing of the kind. Requiring a
  // two-sided book cut lambda to 0.792; also requiring a tradeable spread cut the sample to 13, and the
  // honest answer to "we cannot test this yet".
  if (!(r.yb > 0 && r.ya > 0)) continue
  if (r.ya - r.yb > MAX_SPREAD_FOR_LAMBDA) continue
  const p = (r.yb + r.ya) / 2
  if (!(p > 0.01 && p < 0.99)) continue
  obs.push({ p, y: res === 'yes' ? 1 : 0, day: (r.close ?? '').slice(0, 10) })
}
if (obs.length >= 200) {
  const fit = fitLambda(obs)
  const lo = fit.lambda - 1.96 * fit.se
  const hi = fit.lambda + 1.96 * fit.se
  print('\n--- WANG-TRANSFORM CALIBRATION (descriptive; gates nothing) ---')
  if (fit.atBoundary || !Number.isFinite(fit.se)) {
    print(`  n=${fit.n}  lambda_hat ${fit.lambda.toFixed(3)}  - ${fit.atBoundary ? 'AT THE GRID BOUNDARY: not a valid MLE, no interval' : 'flat likelihood: SE unavailable, no interval'}`)
  } else {
    print(`  n=${fit.n}  lambda_hat ${fit.lambda.toFixed(3)}  95% [${lo.toFixed(3)}, ${hi.toFixed(3)}]`)
  }
  print(`  published Kalshi estimate: 0.187 (Yang, SSRN 6468338, n=271,699)`)
  print(`  our calibratedYesRate() implies lambda = 0 above 10c`)
  // The SE above is from the observed information and treats every market as independent. Markets that
  // settle on the same afternoon (one NCAAF slate) are not. The first real sample was n=333 on ONE day and
  // read "excludes 0: YES" - which is the one-cluster band that killed momentum, wearing a different hat.
  // Same rule as every other verdict in this file: nothing is "excluded" under MIN_DAYS_FOR_VERDICT days.
  const lambdaDays = new Set(obs.map((o) => o.day)).size
  const excludesZero = lo > 0 || hi < 0
  const excludesPaper = lo > 0.187 || hi < 0.187
  if (lambdaDays < MIN_DAYS_FOR_VERDICT) {
    print(`  settlement days in this sample: ${lambdaDays} - under ${MIN_DAYS_FOR_VERDICT}, so the interval above is UNCLUSTERED and`)
    print('  overconfident; no "excludes" verdict is read from it. The by-price table below is the honest part.')
  } else {
    print(`  settlement days: ${lambdaDays} (interval is still unclustered - read it as indicative)`)
    print(`  excludes 0?     ${excludesZero ? 'YES - our identity assumption above 10c is WRONG in this population' : 'no - identity is not refuted here'}`)
    print(`  excludes 0.187? ${excludesPaper ? "YES - our sample disagrees with the paper's magnitude" : "no - consistent with the paper"}`)
  }
  // Realised frequency by price band: the assumption-free version of the same question.
  print('\n  realised YES frequency by quoted price (no model):')
  for (const [blo, bhi] of [[0.01, 0.1], [0.1, 0.25], [0.25, 0.45], [0.45, 0.55], [0.55, 0.75], [0.75, 0.9], [0.9, 0.99]]) {
    const sub = obs.filter((o) => o.p >= blo && o.p < bhi)
    if (sub.length < 20) {
      print(`    ${blo.toFixed(2)}-${bhi.toFixed(2)}  n=${String(sub.length).padStart(5)}  (too thin to report)`)
      continue
    }
    const mp = sub.reduce((a, o) => a + o.p, 0) / sub.length
    const fr = sub.reduce((a, o) => a + o.y, 0) / sub.length
    const se = Math.sqrt((fr * (1 - fr)) / sub.length)
    print(
      `    ${blo.toFixed(2)}-${bhi.toFixed(2)}  n=${String(sub.length).padStart(5)}  mean price ${mp.toFixed(3)}  settled YES ${fr.toFixed(3)} +/- ${(1.96 * se).toFixed(3)}  gap ${((fr - mp) * 100).toFixed(1)}c`
    )
  }
  print(`\n  (fitted only on two-sided books with spread <= ${(MAX_SPREAD_FOR_LAMBDA * 100).toFixed(0)}c - a mid with no bid behind it`)
  print('  is not a price, and ignoring that produced a spurious lambda of 1.124 once already)')
  print('\n  SAMPLE BIAS, stated rather than buried: these are markets the per-series anti-flood cap')
  print('  DISCARDED - by construction not the top-3 by 24h volume in their series, so they skew')
  print('  low-volume and wide-spread. Fine for asking whether a bias exists; NOT representative of')
  print('  what we trade. And a positive lambda here is not an edge: the same number is produced by a')
  print('  venue that mostly lists questions whose answer turns out to be no.')
} else {
  print(`\nWang-Transform calibration: ${obs.length} settled quotes so far, need 200+`)
}


print(['rule'.padEnd(16), 'n'.padStart(6), 'win%'.padStart(7), 'mean c'.padStart(10), '95% lo'.padStart(10), '95% hi'.padStart(10)].join(' '))
for (const [name, g] of Object.entries(results)) {
  if (g.n < 2) {
    print([name.padEnd(16), String(g.n).padStart(6), '-'.padStart(7), '-'.padStart(10), '-'.padStart(10), '-'.padStart(10)].join(' '))
    continue
  }
  const mean = g.net / g.n
  // Day-clustered SE with the G/(G-1) finite-cluster correction, floored at the plain SE under three
  // clusters - the same estimator the ladder uses, and for the same reason.
  const groups = [...g.byDay.values()]
  const G = groups.length
  const plain = Math.sqrt(Math.max(0, (g.sq - g.n * mean * mean) / (g.n - 1)) / g.n)
  const clustered = (Math.sqrt(groups.reduce((a, x) => a + (x.sum - x.n * mean) ** 2, 0)) / g.n) * (G > 1 ? Math.sqrt(G / (G - 1)) : 1)
  const se = G < 3 ? Math.max(clustered, plain) : clustered
  const lo = mean - 1.96 * se
  const hi = mean + 1.96 * se
  // No verdict on a thin sample. `lo > 0` fired on n=2 with a 100% win rate before this guard existed -
  // the same shape as the one-cluster band that killed momentum on 2026-09-07.
  const enough = g.n >= MIN_N_FOR_VERDICT && G >= MIN_DAYS_FOR_VERDICT && se > 0
  const verdict = !enough
    ? `  (n=${g.n}, ${G} day(s) - too thin for a verdict)`
    : lo > 0
      ? '  <-- the cap is COSTING us'
      : hi < 0
        ? '  <-- the cap is PROTECTING us'
        : ''
  const showBand = g.n >= 2 && se > 0
  print(
    [
      name.padEnd(16),
      String(g.n).padStart(6),
      ((g.wins / g.n) * 100).toFixed(1).padStart(7),
      mean.toFixed(2).padStart(10),
      (showBand ? lo.toFixed(2) : '-').padStart(10),
      (showBand ? hi.toFixed(2) : '-').padStart(10)
    ].join(' ') + verdict
  )
}
print('\nPositive mean = the cap discarded winners. Negative = it protected the account.')
print('These are POPULATION results on the discarded set, not a signal backtest: a positive band says')
print('"wire the real signal at this band and measure properly", not "this is what we would have made".')

// Keep ad hoc catch-ups distinct so they cannot clear a stale weekly-job warning.
if (scheduled || catchup) {
  const stamp = new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replaceAll('-', '')
  mkdirSync(OUT, { recursive: true })
  atomicWrite(join(OUT, (scheduled ? 'report-' : 'catchup-') + stamp + '.txt'), lines.join('\n') + '\n')
}
