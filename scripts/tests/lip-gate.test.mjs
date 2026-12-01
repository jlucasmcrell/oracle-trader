// End-to-end test of scripts/lip-gate.mjs on made-up rows, so the verdict path is known to work before its read date.
// A preload moves the clock to just after the first read and replaces fetch; nothing touches the network or the real
// recorder data. Files go to a fixed folder under the temp directory and are overwritten by the next run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CFG } from '../lib/lip-model.mjs'

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'lip-gate.mjs')
const BASE = join(tmpdir(), 'oracle-lip-gate-test')
const DAY = 864e5, N = 40, STEP = 9000
let passed = 0
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`) }
const lines = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

mkdirSync(BASE, { recursive: true })
const PRELOAD = join(BASE, 'preload.mjs')
// Odd-numbered markets settle YES and even ones NO, all an hour before the first read.
writeFileSync(PRELOAD, `const at = ${CFG.READ1 + CFG.READ_DELAY_MS + 60_000}, t0 = Date.now(), real = Date.now
Date.now = () => at + (real() - t0)
globalThis.setTimeout = ((f) => (fn, ms, ...a) => f(fn, Math.min(ms ?? 0, 1), ...a))(globalThis.setTimeout)
globalThis.fetch = async (url) => {
  const i = Number(String(url).match(/KXT(\\d+)-/)?.[1])
  if (!Number.isFinite(i)) throw new Error('unexpected request ' + url)
  return { ok: true, json: async () => ({ market: { status: 'finalized', result: i % 2 ? 'yes' : 'no', close_time: ${JSON.stringify(new Date(CFG.READ1 - 3600_000).toISOString())} } }) }
}
`)

/** 40 units for seven days. Everyone's book is 975 + 100 a side, so a 25-lot earns 2.5% of each side it quotes. */
function dataset(name, pool) {
  const root = join(BASE, name), dir = join(root, 'run')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'results.json'), '{}')
  const units = [], tape = [], trades = []
  for (let i = 0; i < N; i++) {
    const t = `KXT${i}-X`
    units.push({ k: 'admit', id: `p${i}`, slot: i + 1, t, ev: `E${i}`, series: `S${i % 20}`, n: 25, target: 1000, df: 0.5, pool, cap: 0, start: CFG.START, pend: CFG.READ1, end: CFG.READ1, feeType: 'quadratic', feeMult: 1, admitted: CFG.START + 1000 })
    tape.push({ k: 'thru', id: `p${i}`, ts: CFG.READ1 + 60_000 })
    // A day in, someone sells 1,000 YES at our 50c bid: 975 were ahead of us, so both models fill all 25. Written
    // twice, as a restart can: the grader must count it once.
    const x = { t, id: `x${i}`, ts: CFG.START + DAY + 1234, y: 0.5, q: 1000, s: 'no' }
    trades.push(x, x)
  }
  writeFileSync(join(dir, 'units.jsonl'), lines(units))
  writeFileSync(join(dir, 'tape.jsonl'), lines(tape))
  writeFileSync(join(dir, 'trades-2026-12-03.jsonl'), lines(trades))
  const byDay = new Map()
  const push = (ts, r) => { const d = new Date(ts).toISOString().slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(r) }
  for (const u of units) push(CFG.START, { k: 'b', ts: CFG.START, t: u.t, y: [[0.5, 975], [0.49, 100]], n: [[0.48, 975], [0.47, 100]] })
  for (let ts = CFG.START + 2000; ts < CFG.READ1; ts += STEP) push(ts, { k: 'p', ts })
  for (const [d, rows] of byDay) writeFileSync(join(dir, `books-${d}.jsonl`), lines(rows))
  return root
}
const run = (root, args = [], clock = true) => spawnSync(process.execPath, [...(clock ? ['--import', pathToFileURL(PRELOAD).href] : []), GATE, ...args], { encoding: 'utf8', env: { ...process.env, LIP_DIR: root }, timeout: 300_000 })
const money = (text, re) => Number(text.match(re)?.[1])

const good = dataset('good', 1400)
test('a paying panel reaches PASS, with the numbers worked out by hand', () => {
  const r = run(good)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /40 units, 20 series, 280\.0 unit-days; coverage 100\.0%, incomplete tapes 0\.0%, stale exits 0\.0%, unknown results 0/)
  assert.match(r.stdout, /VERDICT: PASS/)
  // 2.5% of $1,400 is $35 a week while both sides quote; once the YES side is filled only NO earns, half of that.
  // Day one at the full rate and six days at half: 5 + 15 = about $20 a unit, $800 in all, less a little rounding.
  for (const m of [...r.stdout.matchAll(/rewards \$(-?[\d.]+), trading after fees \$(-?[\d.]+) \(fees \$([\d.]+)\), (\d+) contracts filled on (\d+) units/g)]) {
    assert.ok(Number(m[1]) > 795 && Number(m[1]) <= 801, `rewards ${m[1]}`)
    // 25 contracts bought at 50c: half the markets pay $1 and half pay nothing, so trading nets to zero.
    assert.ok(Math.abs(Number(m[2])) < 1e-6, `trading ${m[2]}`)
    assert.equal(Number(m[3]), 0, 'no maker fee on this series')
    assert.equal(Number(m[4]), 1000, 'each repeated print counted once')
    assert.equal(Number(m[5]), 40)
  }
  const mean = money(r.stdout, /back\s+net per unit-day \$([\d.]+)/)
  assert.ok(mean > 2.8 && mean < 2.9, `mean ${mean}`)
})

test('rewards under $1 pay nothing, and the same trades then FAIL', () => {
  const r = run(dataset('poor', 10))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /rewards \$0\.000/)
  assert.match(r.stdout, /VERDICT: FAIL/)
})

test('the verdict refuses before the read date, and prints no results', () => {
  if (Date.now() >= CFG.READ1 + CFG.READ_DELAY_MS) return
  const r = run(good, [], false)
  assert.equal(r.status, 2)
  assert.match(r.stdout, /REFUSING/)
  assert.ok(!r.stdout.includes('$'))
})

test('--health shows coverage and counts, never money', () => {
  const r = run(good, ['--health'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /run: 40 units in 20 series/)
  assert.ok(!/\$|net|fill|reward|trading/i.test(r.stdout), r.stdout)
})

console.log(`\n${passed} passed`)
