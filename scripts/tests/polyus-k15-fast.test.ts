import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FAST_END, FAST_START, K15Fast } from '../../src/main/strategies/polyusK15Fast'
import { k15Slug } from '../../src/main/strategies/polyusK15'

const root = mkdtempSync(join(tmpdir(), 'k15fast-'))
const levels = (...pairs: [number, number][]) => pairs.map(([price, qty]) => ({ px: { value: String(price) }, qty: String(qty) }))
const point = { offsetMs: 0, uncertaintyMs: 1, checkedAt: 0 }

/** A recorder on a fake clock: `go(ms)` moves time, `us(bid, ask)` delivers a book, `poll()` is one 20 ms look. */
function rig(name: string, start = FAST_START + 60_000) {
  const path = join(mkdtempSync(join(root, name + '-')), 'polyus-k15-fast.jsonl')
  let now = start, clockOk = true
  let timers: { at: number; fn: () => void }[] = []
  const fast = new K15Fast(path, () => {}, { estimate: () => clockOk ? point : undefined }, () => now - start,
    (fn, ms) => { timers.push({ at: now + ms, fn }) }, () => now)
  const win = () => now - now % 900_000
  let kalshi: { ticker: string; bid: number; ask: number; end: number; at?: number } | null = null
  fast.poll(now, k15Slug(win()), () => null) // in the app a look happens every 20 ms, so the market is always known
  return {
    fast, path,
    get now() { return now },
    go(ms: number) {
      const target = now + ms
      for (const t of timers.filter((x) => x.at <= target).sort((x, y) => x.at - y.at)) { now = t.at; t.fn() }
      timers = timers.filter((x) => x.at > target)
      now = target
    },
    k(bid: number, ask: number) { kalshi = { ticker: 'KXBTC15M-X', bid, ask, end: win() + 900_000, at: now } },
    us(bid: number, ask: number, extra: Record<string, unknown> = {}, qty = 5) {
      fast.frame({ marketSlug: k15Slug(win()), state: 'MARKET_STATE_OPEN', transactTime: new Date(now).toISOString(),
        bids: levels([bid, qty]), offers: levels([ask, qty]), ...extra }, now)
    },
    poll() { fast.poll(now, k15Slug(win()), () => kalshi) },
    clock(ok: boolean) { clockOk = ok },
    async rows() { await fast.flush(); try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  }
}

async function main() {
  // A gap opens: one attempt, then every book update, then both marks.
  let r = rig('basic')
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  r.go(20); r.poll()                                   // still open: no second attempt
  r.go(20); r.us(0.50, 0.52, {}, 2)                    // 40 ms: 2 left
  r.go(30); r.us(0.58, 0.60)                           // 70 ms: price gone
  r.go(20); r.k(0.60, 0.62); r.poll()                  // gap closed
  r.go(2000); r.us(0.59, 0.61)                         // first update after the watch closes it
  r.go(100); r.us(0.59, 0.61)                          // not recorded
  r.go(7_800); r.k(0.64, 0.66); r.us(0.63, 0.65)       // 9.99 s: the +10 s mark sees these
  r.go(25_000)                                         // +30 s: both quotes are old by then
  let rows = await r.rows()
  const attempts = rows.filter((x) => x.event === 'attempt')
  assert.equal(attempts.length, 1)
  const a = attempts[0]
  assert.deepEqual([a.side, a.limit, a.fee, a.n, a.sinceClosed, a.us.size], ['YES', 0.52, 2, 1, null, 5])
  assert.ok(Math.abs(a.net - 7) < 1e-9)
  const frames = rows.filter((x) => x.event === 'frame')
  assert.deepEqual(frames.map((f) => [f.dt, f.size]), [[40, 2], [70, 0], [2090, 0]])
  assert.equal(frames[0].received, a.at + 40)
  const marks = rows.filter((x) => x.event === 'mark')
  assert.deepEqual(marks.map((m) => m.h), [10_000, 30_000])
  assert.deepEqual([marks[0].us.bid, marks[0].us.ask, marks[0].k.bid, marks[0].recorded - a.at], [0.63, 0.65, 0.64, 10_000])
  assert.equal(marks[1].us, null, 'a quote 20 s old is not a mark')
  assert.equal(marks[1].k, null)

  // NO side.
  r = rig('no')
  r.k(0.30, 0.32); r.us(0.46, 0.48); r.poll()
  rows = await r.rows()
  assert.deepEqual(rows.filter((x) => x.event === 'attempt').map((x) => [x.side, x.limit]), [['NO', 0.54]])

  // Reopening: used up inside 10 s, a new attempt after it, capped per market and side.
  r = rig('rearm')
  const open = () => { r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll() }
  const close = () => { r.k(0.60, 0.62); r.us(0.59, 0.61); r.poll() }
  open(); r.go(1000); close(); r.go(1000); open()      // reopens 2 s after the first: inside the pause, used up
  r.go(5000); close(); r.go(4000); open()              // reopens 11 s after the first: a new attempt
  rows = await r.rows()
  let n = rows.filter((x) => x.event === 'attempt')
  assert.deepEqual(n.map((x) => x.n), [1, 2])
  assert.equal(n[1].at - n[0].at, 11_000)
  assert.equal(n[1].sinceClosed, 4000)
  for (let i = 0; i < 20; i++) { r.go(500); close(); r.go(10_500); open() }
  n = (await r.rows()).filter((x) => x.event === 'attempt')
  assert.equal(n.length, 12, 'at most 12 per market and side')
  // A gap that stays open through the pause is not a new attempt.
  r = rig('held')
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  for (let i = 0; i < 30; i++) { r.go(400); r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll() }
  assert.equal((await r.rows()).filter((x) => x.event === 'attempt').length, 1)

  // No attempt: stale Kalshi, stale US book, under 4c, extreme price, last minute, no clock, after the window.
  r = rig('gates')
  r.k(0.60, 0.62); r.go(501); r.us(0.50, 0.52); r.poll()            // Kalshi 501 ms old
  r.k(0.60, 0.62); r.go(501); r.poll()                             // US book 501 ms old
  r.k(0.56, 0.58); r.us(0.50, 0.52); r.poll()                      // 5c gap less 2c fee
  r.k(0.99, 0.999); r.us(0.90, 0.985); r.poll()                    // limit at 0.985
  assert.equal((await r.rows()).filter((x) => x.event === 'attempt').length, 0)
  r = rig('late', FAST_START + 900_000 - 59_000)
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  assert.equal((await r.rows()).length, 0, 'under a minute left')
  r = rig('noclock')
  r.clock(false); r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  assert.equal((await r.rows()).filter((x) => x.event === 'attempt').length, 0)
  r = rig('ended', FAST_END + 60_000)
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  assert.equal((await r.rows()).length, 0, 'nothing after the window')

  // A dropped feed or unusable update during a watch is written once as invalid; the next good update follows.
  r = rig('invalid')
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  r.go(30); r.fast.reset()
  r.go(10); r.us(0.50, 0.52, { state: 'MARKET_STATE_HALTED' })
  r.go(10); r.us(0.50, 0.52, { bids: [] })
  r.go(10); r.us(0.50, 0.52)
  rows = (await r.rows()).filter((x) => x.event === 'frame')
  assert.deepEqual(rows.map((f) => [f.dt, f.invalid ?? false, f.size]), [[30, true, undefined], [60, false, 5]])
  // An exchange timestamp that goes backwards is unusable.
  r = rig('backwards')
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  r.go(30); r.us(0.50, 0.52, { transactTime: new Date(r.now - 40).toISOString() })
  rows = (await r.rows()).filter((x) => x.event === 'frame')
  assert.deepEqual(rows.map((f) => f.invalid), [true])
  // The clock estimate lapsing mid-watch is a break too.
  r = rig('lapse')
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  r.go(20); r.clock(false); r.poll()
  rows = (await r.rows()).filter((x) => x.event === 'frame')
  assert.deepEqual(rows.map((f) => [f.dt, f.invalid]), [[20, true]])

  // A new market starts clean, and an official result is written once.
  r = rig('roll', FAST_START + 900_000 - 120_000)
  const old = k15Slug(FAST_START)
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll()
  r.go(180_000); r.k(0.60, 0.62); r.poll()                         // next window, no US book yet
  for (const value of ['0.5', '1', '1', '0']) r.fast.frame({ marketSlug: old, state: 'MARKET_STATE_EXPIRED', stats: { settlementPx: { value } } }, r.now)
  r.us(0.50, 0.52); r.poll()
  rows = await r.rows()
  assert.deepEqual(rows.filter((x) => x.event === 'outcome').map((x) => [x.slug, x.result]), [[old, 1]])
  assert.deepEqual(rows.filter((x) => x.event === 'attempt').map((x) => [x.slug, x.n]), [[old, 1], [k15Slug(FAST_START + 900_000), 1]])

  // Health: one row per minute saying whether the books were paired in the minute that ended, and a heartbeat file.
  r = rig('health')
  r.poll()
  r.k(0.56, 0.58); r.us(0.55, 0.57); r.poll()
  r.go(60_000); r.poll()
  r.go(60_000); r.poll()
  rows = (await r.rows()).filter((x) => x.event === 'health')
  assert.deepEqual(rows.map((x) => x.paired), [true, false])
  const beat = JSON.parse(readFileSync(join(r.path, '..', 'polyus-k15-fast-health.json'), 'utf8'))
  assert.equal(beat.at, r.now)
  assert.equal(beat.lastAttemptAt, null)
  assert.equal(beat.lastPairedAt, r.now - 120_000)

  // Warm-up: attempts are recorded (the grader never counts them), health rows are not.
  r = rig('warm', FAST_START - 3_600_000)
  r.k(0.60, 0.62); r.us(0.50, 0.52); r.poll(); r.go(60_000); r.poll()
  rows = await r.rows()
  assert.deepEqual(rows.map((x) => x.event), ['attempt', 'mark', 'mark'])
}

main().then(() => { rmSync(root, { recursive: true, force: true }); console.log('polyus-k15-fast: all checks passed') })
  .catch((e) => { console.error(e); process.exit(1) })
