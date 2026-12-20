import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../polyus-day-report.mjs', import.meta.url))
const started = Date.parse('2026-01-01T00:00Z'), stopAt = started + 86_400_000
const slug = 'cpc-btc-updown-15m-2026-01-01-0000z'
const second = 'cpc-btc-updown-15m-2026-01-01-0015z'
const end = started + 900_000
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'btc-paper-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const app = join(dir, 'oracle-trader')
  mkdirSync(app)
  const ledger = join(app, 'polyus-btc-day.json')
  const out = join(dir, 'report.md')
  const finals = join(dir, 'finals.json')
  const quote = { kalshiBid: .49, kalshiAsk: .51, kalshiAt: started + 990, quoteAt: started + 960 }
  const order = { ...quote, at: started + 1000, slug, end, limit: .4, fee: .02, status: 'fill',
    sampledAt: started + 1250, available: 1, side: 'YES' }
  const state = {
    version: 1, started, stopAt, startingCash: 38.79, cash: 38.95, ticks: 86350, paired: 100,
    lastTick: stopAt - 1000, lastDepth: stopAt - 2000, lastPair: stopAt - 3000,
    windows: [slug, second],
    attempts: [
      { ...order, result: 1, settledAt: end + 1000, creditedAt: end + 1200 },
      { ...order, slug: second, side: 'NO', at: end + 1000, sampledAt: end + 1250,
        kalshiAt: end + 990, quoteAt: end + 960,
        end: end + 900_000, result: 1, settledAt: end + 901_000, creditedAt: stopAt + 1000 }
    ]
  }
  const run = (now, ...args) => {
    writeFileSync(ledger, JSON.stringify(state))
    const before = readFileSync(ledger, 'utf8')
    const preload = 'data:text/javascript,' + encodeURIComponent('Date.now=()=>' + now + ';globalThis.fetch=()=>{throw Error("no network")}')
    const result = spawnSync(process.execPath, ['--import', preload, cli, ...args],
      { encoding: 'utf8', env: { ...process.env, APPDATA: dir } })
    assert.equal(readFileSync(ledger, 'utf8'), before)
    return result
  }
  return { state, ledger, run, out, finals }
}

test('sealed until the exact deadline, health never displays attempts or current cash', t => {
  const { state, run, out } = setup(t)
  state.attempts[0].fee = 12345
  const locked = run(stopAt - 1, '--out', out)
  assert.equal(locked.status, 2)
  assert.match(locked.stderr, /SEALED/)
  assert.equal(locked.stdout, '')
  assert.equal(existsSync(out), false)
  const health = run(stopAt - 1, '--health')
  assert.equal(health.status, 0)
  assert.equal(JSON.parse(health.stdout).phase, 'RUNNING')
  assert.doesNotMatch(health.stdout, /attempts|38\.95|12345|result|creditedAt|fill|realized/i)
})

test('replays both directions, separates late credits, charges misses and unknowns nothing', t => {
  const { run, state, out } = setup(t)
  state.attempts[0].creditedAt = stopAt + 2000
  state.attempts[1].creditedAt = end + 902000
  const quote = { kalshiBid: .49, kalshiAsk: .51, limit: .3, fee: .01 }
  state.attempts.push({ ...quote, slug, side: 'NO', at: started + 7000, kalshiAt: started + 6999,
    quoteAt: started + 6998, end, status: 'unknown' },
    { ...quote, slug: second, side: 'YES', at: end + 7000, end: end + 900000,
      kalshiAt: end + 6999, quoteAt: end + 6998, status: 'miss' })
  const r = run(stopAt + 3000, '--out', out)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /deadline \| \$37\.950000/)
  assert.match(r.stdout, /Latest cash.*\$38\.950000/)
  assert.match(r.stdout, /Realized P&L.*\$0\.160000/)
  assert.match(r.stdout, /Win \(late\)/)
  assert.match(r.stdout, /1 missed, 1 had unknown/)
  assert.ok(readFileSync(out, 'utf8').includes(r.stdout.trim()))
})

test('unsettled debits are distinct from realized losses and a pending report can refresh', t => {
  const { run, state, out } = setup(t)
  const settled = state.attempts[1]
  const { result, settledAt, creditedAt, ...pending } = settled
  state.attempts[1] = pending
  const r = run(stopAt, '--out', out)
  assert.equal(r.status, 2)
  assert.match(r.stdout, /PENDING/)
  assert.match(r.stdout, /unsettled fills including fees.*\$0\.420000/)
  assert.match(r.stdout, /Realized P&L.*\$0\.580000/)
  state.attempts[1] = settled
  assert.equal(run(stopAt + 2000, '--out', out).status, 0)
  assert.match(readFileSync(out, 'utf8'), /\*\*COMPLETE\*\*/)
})

test('invalid cash, fees, repeated entries, off-window orders and bad credits are refused', t => {
  const { run, state, out } = setup(t)
  const fresh = structuredClone(state)
  for (const change of [
    s => { s.cash += .01 }, s => { s.attempts[0].fee = 0 },
    s => { s.attempts.push(s.attempts[0]) }, s => { s.attempts[0].at = stopAt },
    s => { s.attempts[0].creditedAt = end - 4000 }, s => { s.attempts[1].available = .25 },
    s => { s.attempts[0].kalshiAt -= 1000 }, s => { s.attempts[0].sampledAt -= 100 },
    s => { s.attempts[0].result = '1' }, s => { s.attempts[0].status = 'miss' }
  ]) {
    Object.assign(state, structuredClone(fresh))
    change(state)
    const r = run(stopAt + 2000, '--out', out)
    assert.equal(r.status, 2)
    assert.equal(r.stdout, '')
    assert.equal(existsSync(out), false)
  }
})

test('separate finals resolve a NO win while preserving wallet cash, avoiding double credit', t => {
  const { run, state, finals } = setup(t)
  const a = state.attempts[1]
  const receipt = { slug: second, end: a.end, result: 0, settled: a.end + 500, close: null, source: 'book' }
  const file = { version: 1, started, stopAt, checkedAt: stopAt, results: [receipt], pending: [] }
  writeFileSync(finals, JSON.stringify(file))
  delete a.result
  delete a.settledAt
  delete a.creditedAt
  const runFinal = () => run(stopAt + 1000, '--finals', finals)
  const r = runFinal()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Latest cash.*\$38\.950000/)
  assert.match(r.stdout, /Paper cash including separate confirmations.*\$39\.950000/)
  assert.match(r.stdout, /Realized P&L.*\$1\.160000/)
  assert.match(r.stdout, /Win \(book\)/)
  Object.assign(a, { result: 0, settledAt: receipt.settled, creditedAt: stopAt + 1 })
  state.cash = 39.95
  const credited = runFinal()
  assert.equal(credited.status, 0, credited.stderr)
  assert.match(credited.stdout, /Realized P&L.*\$1\.160000/)
  assert.doesNotMatch(credited.stdout, /separate confirmations/)
  for (const override of [
    { started: started - 1 }, { checkedAt: stopAt - 1 }, { checkedAt: stopAt + 10000 },
    { results: [receipt, receipt] }, { results: [{ ...receipt, result: 1 }] },
    { results: [{ ...receipt, settled: a.end - 1 }] }, { results: [{ ...receipt, close: a.end - 6000 }] },
    { results: [{ ...receipt, source: 'trade' }] }, { pending: [second] }
  ]) {
    writeFileSync(finals, JSON.stringify({ ...file, ...override }))
    const invalid = runFinal()
    assert.equal(invalid.status, 2)
    assert.equal(invalid.stdout, '')
  }
})

test('zero activity and missing telemetry yield an incomplete report, preserving unrelated files', t => {
  const { run, state, ledger, out } = setup(t)
  Object.assign(state, { attempts: [], windows: [], ticks: 0, paired: 0, lastTick: null,
    lastDepth: null, lastPair: null, cash: state.startingCash })
  const r = run(stopAt, '--out', out)
  assert.equal(r.status, 2)
  assert.match(readFileSync(out, 'utf8'), /INCOMPLETE/)
  writeFileSync(out, 'existing')
  assert.equal(run(stopAt, '--out', out).status, 2)
  assert.equal(readFileSync(out, 'utf8'), 'existing')
  assert.equal(run(stopAt, '--out', ledger).status, 2)
})
