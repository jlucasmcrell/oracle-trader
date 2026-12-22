// Read for docs/PREREGISTERED-polyus-k15-fast.md. READ-ONLY, no network.
//
//   node scripts/polyus-k15-fast-gate.mjs [--dir <userData>] [--now 2026-12-30T05:00:00Z]
//
// Health and warm-up counts print at any time. The registered window's results print from the first look
// (December 30) and decide at the 99% band until the last look on January 20, which uses 95%.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from './lib/repo-root.mjs'
import { DELAYS, FAST_END, FAST_START, PRIMARY_DELAY, PRIMARY_HORIZON, finalScore, firstGaps, grade, lookAt, parseTape, scoreAt, verdict } from './lib/k15-fast.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const DIR = arg('--dir', join(process.env.APPDATA ?? '', 'oracle-trader'))
const NOW = arg('--now') ? Date.parse(arg('--now')) : Date.now()
const nyDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const tape = join(DIR, 'polyus-k15-fast.jsonl')
const { attempts, outcomes, health, bad } = parseTape(existsSync(tape) ? readFileSync(tape, 'utf8').split('\n') : [])
const heartbeat = (() => { try { return JSON.parse(readFileSync(join(DIR, 'polyus-k15-fast-health.json'), 'utf8')) } catch { return null } })()

const warm = attempts.filter((a) => a.at < FAST_START)
const all = attempts.filter((a) => a.at >= FAST_START && a.at < FAST_END && a.at <= NOW)
const first = firstGaps(all)
const { look, z } = lookAt(NOW)
const f = (b) => b.mean === null ? 'n/a' : `${b.mean >= 0 ? '+' : ''}${b.mean.toFixed(2)}c` + (b.lo === null ? '' : ` [${b.lo.toFixed(2)}, ${b.hi.toFixed(2)}]`) + ` n=${b.n}/${b.days}d`
const counts = (list) => Object.fromEntries(DELAYS.map((d) => { const g = grade(list, d, () => 0, nyDay); return [d, [g.fill, g.miss, g.unknown]] }))
const minutes = health.filter((h) => h.at >= FAST_START && h.at <= NOW)

console.log(`Instant-reaction test: ${attempts.length} attempts on tape, ${bad} unreadable lines. Heartbeat ${heartbeat ? Math.round((Date.now() - heartbeat.at) / 1000) + ' s ago' : 'missing'}, last paired ${heartbeat?.lastPairedAt ? Math.round((Date.now() - heartbeat.lastPairedAt) / 1000) + ' s ago' : 'never'}.`)
console.log(`Warm-up (before Dec 23, never counted): ${warm.length} attempts, ${firstGaps(warm).length} first gaps. [fill, miss, unknown] by delay: ${JSON.stringify(counts(warm))}`)
console.log(`Registered window: ${all.length} attempts, ${first.length} first gaps, on ${new Set(all.map((a) => nyDay(a.at))).size} days. Paired in ${minutes.filter((h) => h.paired).length} of ${minutes.length} recorded minutes.`)

const result = { at: new Date().toISOString(), look, z, attempts: all.length, firstGaps: first.length, warmup: warm.length, verdict: 'WAIT', primary: null, table: {} }
if (look < 1) {
  console.log(`[fill, miss, unknown] by delay, first gaps: ${JSON.stringify(counts(first))}`)
  console.log('First look is on December 30. Results of the registered window are not printed before it.')
} else {
  for (const [name, list] of [['first gaps (primary population)', first], ['all gaps (decides nothing)', all]]) {
    console.log(`\n${name}, band z=${z}:`)
    for (const d of DELAYS) {
      const cell = { us10: grade(list, d, (a) => scoreAt(a, 10), nyDay, z), us30: grade(list, d, (a) => scoreAt(a, 30), nyDay, z),
        k10: grade(list, d, (a) => scoreAt(a, 10, 'k'), nyDay, z), final: grade(list, d, (a) => finalScore(a, outcomes), nyDay, z) }
      if (list === first) result.table[d] = cell
      const c = cell.us10
      console.log(`  ${String(d).padStart(3)} ms: ${c.fill} fills, ${c.miss} misses, ${c.unknown} unknown | per attempt at 10 s ${f(c.perAttempt)} | per fill ${f(c.perFill)} | 30 s ${f(cell.us30.perAttempt)} | Kalshi mid ${f(cell.k10.perAttempt)} | final ${f(cell.final.perAttempt)}`)
    }
  }
  const primary = result.table[PRIMARY_DELAY]['us' + PRIMARY_HORIZON]
  result.primary = primary
  result.verdict = verdict(primary, look)
  console.log(`\nPRIMARY (first gaps, ${PRIMARY_DELAY} ms, Polymarket US mid ${PRIMARY_HORIZON} s later), look ${look} of 4: ${f(primary.perAttempt)} -> ${result.verdict}`)
}
const out = join(REPO, 'data', 'polyus-k15-fast')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'results.json'), JSON.stringify(result, null, 1))
