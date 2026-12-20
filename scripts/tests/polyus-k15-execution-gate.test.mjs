import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { reportRow } from '../lib/polyus-k15-reports.mjs'

const root = mkdtempSync(join(tmpdir(), 'oracle-k15-gate-'))
const base = join(root, 'oracle-trader'), gate = join(root, 'scripts', 'polyus-k15-execution-gate.mjs')
const tape = join(base, 'polyus-k15-execution.jsonl')
const start = Date.parse('2026-12-21T05:00Z'), end = Date.parse('2027-02-19T05:00Z')
const slug = ts => 'cpc-btc-updown-15m-' + new Date(ts).toISOString().slice(0, 16).replace('T', '-').replace(':', '') + 'z'
const rows = []
function reconcile(ok) {
  writeFileSync(join(base, 'fill-reconciler-polymarket-us.json'), JSON.stringify({
    venue: 'polymarket-us', lastRunAt: end, completeness: ok ? 'ok' : 'partial'
  }))
}
function run(clock, ...args) {
  const preload = join(root, 'preload.mjs')
  writeFileSync(preload, 'Date.now = () => ' + clock + '\nglobalThis.fetch = () => { throw Error("network disabled") }\n')
  return spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, gate, ...args],
    { env: { ...process.env, APPDATA: root }, encoding: 'utf8' })
}
function read(data, ...args) {
  writeFileSync(tape, data.map(r => JSON.stringify(r)).join('\n') + '\n')
  const res = run(end, ...args)
  assert.ok([0, 2].includes(res.status), res.stderr)
  return JSON.parse(res.stdout)
}

try {
  mkdirSync(base)
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
  for (const file of ['polyus-k15-execution-gate.mjs', 'lib/polyus-k15-reports.mjs', 'lib/repo-root.mjs']) {
    copyFileSync(new URL('../' + file, import.meta.url), join(root, 'scripts', file))
  }
  const date = '2026-12-21'
  const row = ['7', date, slug(start), date, '00:15:13-05:00', '0', '"BTC, 15 min"', ...Array(13).fill('0'), '0E-10']
  assert.equal(reportRow(row.join(','), date).result, 0)
  assert.equal(reportRow(row.join(','), date).settled, start + 913000)
  row[20] = '0.010000'
  assert.equal(reportRow(row.join(','), date), undefined)
  row[20] = ''
  assert.equal(reportRow(row.join(','), date), undefined)
  writeFileSync(tape, 'invalid data must not be read')
  const early = run(end - 1, '--collect')
  assert.equal(early.status, 2)
  assert.match(early.stderr, /SEALED/)
  assert.equal(early.stdout, '')
  assert.equal(run(end - 1, '--health').status, 0)
  for (let i = 0; i < 60 * 96; i++) {
    const ms = start + i * 900000
    const common = { at: ms + 100, slug: slug(ms) }
    const clock = { offsetMs: 1379, uncertaintyMs: 30, checkedAt: ms }
    rows.push({ ...common, event: 'health', paired: true })
    if (i % 96 >= 10) continue
    const a = {
      ...common, event: 'attempt', side: 'YES', limit: .48, fee: 2,
      k: { at: ms, end: ms + 900000, ticker: 'KXBTC15M-SYNTHETIC', bid: .6, ask: .61 },
      us: { at: ms, exchange: ms + 1350, clock, bid: .45, ask: .48 }
    }
    rows.push(a)
    for (const delay of [100, 250, 500]) {
      const fill = i % 2 === 0
      rows.push({ ...common, event: 'sample', side: 'YES', delay, recorded: a.at + delay + 1,
        exchange: a.at + 1400, clock, timerMs: delay + 1, ageMs: delay - 50, received: a.at + 50, bid: .45, ask: fill ? .48 : .6, size: fill ? 1.25 : 0 })
    }
    rows.push({ ...common, event: 'outcome', at: ms + 915000, clock: { ...clock, checkedAt: ms + 910000 }, settled: ms + 910000, result: 1 })
  }
  const cost = ['--cost-cents', '600']
  reconcile(true)
  const success = read(rows, ...cost)
  assert.equal(success.verdict, 'PASS')
  assert.equal(success.primary.fill, 300)
  assert.equal(success.primary.miss, 300)
  assert.equal(success.primary.lowerCase.mean, 24)
  assert.equal(success.primary.lowerCase.lo, 24)
  assert.equal(read(rows).verdict, 'PENDING')
  assert.equal(read(rows.map(r => r.event === 'outcome' ? { ...r, result: 0 } : r), ...cost).verdict, 'FAIL')
  assert.equal(read(rows.filter(r => r.event !== 'outcome'), ...cost).verdict, 'PENDING')
  assert.equal(read(rows.filter(r => r.delay !== 250), ...cost).verdict, 'INCONCLUSIVE')
  assert.equal(read(rows.filter(r => r.event !== 'health'), ...cost).verdict, 'INCONCLUSIVE')
  const partial = read(rows.map(r => r.delay === 250 && r.at === start + 100 ? { ...r, size: .5 } : r), ...cost)
  assert.equal(partial.primary.unknown, 1)
  assert.equal(partial.primary.lowerCase.netCents, 14300)
  const repeat = read([...rows, { ...rows[1], at: start + 150 }], ...cost)
  assert.equal(repeat.attempts, 600)
  reconcile(false)
  assert.equal(read(rows, ...cost).verdict, 'PENDING')
  console.log('K15 gate passed. Early seal, US maturity reports, 60 days, misses, unknowns, costs, coverage, reconciliation and verdicts checked.')
} finally {
  rmSync(root, { recursive: true, force: true })
}
