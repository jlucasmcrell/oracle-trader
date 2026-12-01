// The liquidity-reward paper model (scripts/lib/lip-model.mjs, docs/PREREGISTERED-lip-rewards.md). No network.
import assert from 'node:assert/strict'
import {
  CFG, decide, feeDollars, makerRate, parseSide, payout, plan, ratioBand, screen, sellInto, sideShare, snapshotShare,
  takerRate, trimSide, unitSize, UnitSim
} from '../lib/lip-model.mjs'

let passed = 0
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`) }
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} vs ${b}`)

const T = CFG.START
const DAY = 864e5
const unit = (over = {}) => ({ n: 25, target: 1000, df: 0.5, pool: 100, start: T, end: T + DAY, feeType: 'quadratic', feeMult: 1, ...over })
const book = (yb = 0.5, nb = 0.48, ys = 1000, ns = 1000) => ({ yes: [[yb, ys]], no: [[nb, ns]] })
/** A unit with both quotes live: first sample places them, the second is after the one-second delay. */
function live(over, model = 'back', b = book()) {
  const s = new UnitSim(unit(over), model)
  s.onSample(T, b, 0)
  s.apply(T + 1000)
  return s
}

test('books parse best bid first, and trimming keeps the level that reaches the target', () => {
  const y = parseSide([['0.0100', '500.00'], ['0.5000', '300.00'], ['0.4900', '800.00'], ['0.0000', '5'], ['0.4000', '0']])
  assert.deepEqual(y, [[0.5, 300], [0.49, 800], [0.01, 500]])
  assert.deepEqual(trimSide(y, 1000), [[0.5, 300], [0.49, 800]])
  assert.deepEqual(trimSide(y, 5000), y)
})

test('target is everyone else\'s depth: short of it the snapshot is excluded, and ours does not help', () => {
  assert.equal(sideShare([[0.5, 990]], { price: 0.5, size: 25, ahead: 990 }, 1000, 0.5, 0.01), null)
  assert.equal(snapshotShare({ yes: [[0.5, 1000]], no: [[0.4, 999]] }, { yes: null, no: null }, 1000, 0.5), null)
})

test('a small order earns its pro-rata share', () => {
  // 600 at 50c (ref: 200 reached there), 400 at 49c one tick below at 0.5x. Ours joins 50c.
  near(sideShare([[0.5, 600], [0.49, 400]], { price: 0.5, size: 100, ahead: 600 }, 1000, 0.5, 0.01), 100 / (700 + 200))
})

test('the reference price is where a fifth of the target is reached, and below it is discounted per tick', () => {
  // 100 at 50c is under 200, so the reference is 48c (cumulative 600): 50c and 48c both score 1.0x, 46c scores 0.25x.
  const lv = [[0.5, 100], [0.48, 500], [0.46, 600]]
  near(sideShare(lv, { price: 0.5, size: 50, ahead: 100 }, 1000, 0.5, 0.01), 50 / (50 + 100 + 500 + 150))
  near(sideShare(lv, { price: 0.46, size: 50, ahead: 0 }, 1000, 0.5, 0.01), 12.5 / (100 + 500 + 150 + 12.5))
})

test('strict: the back of a level that already reaches the target scores nothing; loose counts it', () => {
  const lv = [[0.5, 5000]]
  assert.equal(sideShare(lv, { price: 0.5, size: 25, ahead: 5000 }, 1000, 0.5, 0.01, true), 0)
  near(sideShare(lv, { price: 0.5, size: 25, ahead: 5000 }, 1000, 0.5, 0.01, false), 25 / 5025)
  near(sideShare(lv, { price: 0.5, size: 25, ahead: 900 }, 1000, 0.5, 0.01, true), 25 / 5025, 'near the front it counts, and the whole level stays in the denominator')
})

test('an order below the level that reaches the target scores nothing', () => {
  assert.equal(sideShare([[0.5, 1200], [0.4, 10]], { price: 0.4, size: 25, ahead: 10 }, 1000, 0.5, 0.01, false), 0)
})

test('one quoted side earns only half a snapshot', () => {
  const b = { yes: [[0.5, 975], [0.49, 100]], no: [[0.4, 975], [0.39, 100]] }
  const o = { price: 0.5, size: 25, ahead: 975 }
  near(snapshotShare(b, { yes: o, no: null }, 1000, 0.5), 25 / 1000 / 2)
})

test('fees round up to $0.0001, and makers pay only where the series says so', () => {
  near(feeDollars(0.07, 0.5, 1), 0.0175)
  near(feeDollars(0.0175, 0.5, 3), 0.0132)
  assert.equal(makerRate('quadratic', 1), 0)
  near(makerRate('quadratic_with_maker_fees', 2), 0.035)
  near(takerRate('quadratic', 0.5), 0.035)
  assert.equal(takerRate('fee_free', 1), 0)
})

test('payout: floored to the cent, capped, nothing under $1', () => {
  assert.equal(payout(0.9999), 0)
  assert.equal(payout(1), 1)
  assert.equal(payout(2.349), 2.34)
  assert.equal(payout(5, 3), 3)
})

test('unit size spends $25 across both sides, capped', () => {
  assert.equal(unitSize(0.5, 0.48), 25)
  assert.equal(unitSize(0.02, 0.02), CFG.MAX_N)
})

test('quotes take one second to go live and join the back of the best bid', () => {
  const s = new UnitSim(unit(), 'back')
  s.onSample(T, book(), 0)
  assert.equal(s.orders.yes, null)
  s.onTrade(T + 500, 0.5, 5000, 'no')
  assert.equal(s.fills, 0, 'not live yet')
  s.apply(T + 1000)
  assert.deepEqual(s.orders.yes, { price: 0.5, size: 25, ahead: 1000 })
  assert.deepEqual(s.orders.no, { price: 0.48, size: 25, ahead: 1000 })
})

test('back of the queue waits for the size ahead; front does not', () => {
  const b = live(), f = live({}, 'front')
  for (const s of [b, f]) s.onTrade(T + 2000, 0.5, 990, 'no')
  assert.equal(b.filled, 0)
  assert.equal(f.filled, 25)
  b.onTrade(T + 3000, 0.5, 30, 'no')
  near(b.filled, 20, '10 were still ahead')
})

test('cancels ahead are credited, never additions', () => {
  const s = live()
  s.onSample(T + 5000, book(0.5, 0.48, 40), 5)
  assert.equal(s.orders.yes.ahead, 40)
  s.onSample(T + 10000, book(0.5, 0.48, 900), 5)
  assert.equal(s.orders.yes.ahead, 40)
})

test('a print through our price fills everything; a better print or our own side does nothing', () => {
  const s = live()
  s.onTrade(T + 2000, 0.51, 5000, 'no')
  s.onTrade(T + 2000, 0.4, 5000, 'yes') // this lifts NO bids at 60c: better than ours
  assert.equal(s.fills, 0)
  s.onTrade(T + 3000, 0.49, 1, 'no')
  assert.equal(s.pos.yes, 25)
  near(s.cash, -12.5)
})

test('a taker buying YES fills our NO bid at one minus the YES price', () => {
  const s = live({}, 'front')
  s.onTrade(T + 2000, 0.52, 10, 'yes')
  assert.equal(s.pos.no, 10)
  near(s.cash, -4.8)
})

test('matched pairs pay $1 at once and free the room', () => {
  const s = live({}, 'front')
  s.onTrade(T + 2000, 0.5, 25, 'no')
  s.onTrade(T + 3000, 0.52, 25, 'yes')
  assert.deepEqual(s.pos, { yes: 0, no: 0 })
  near(s.cash, 25 * (1 - 0.98))
  near(s.held(), 0)
})

test('a filled side stops quoting until it is flat, and the unit never uses more than its money', () => {
  const s = live({}, 'front')
  s.onTrade(T + 2000, 0.5, 25, 'no')
  s.onSample(T + 5000, book(0.5, 0.48), 5)
  s.apply(T + 6000)
  assert.equal(s.orders.yes, null)
  assert.equal(s.orders.no.size, 25)
  // The NO bid rises: the remaining $12.50 buys fewer.
  s.onSample(T + 10000, book(0.2, 0.75), 5)
  s.apply(T + 11000)
  assert.equal(s.orders.no.size, 16)
  assert.ok(s.held() + 16 * 0.75 <= CFG.BUDGET)
})

test('an old quote can still be filled during the second it takes to move', () => {
  const s = live()
  s.onSample(T + 5000, book(0.45, 0.48), 5)
  s.onTrade(T + 5500, 0.45, 1, 'no')
  assert.equal(s.pos.yes, 25)
  near(s.cash, -12.5, 'filled at the old 50c')
  s.apply(T + 6000)
  assert.equal(s.orders.yes, null, 'the replacement has no room left')
})

test('a moved quote goes to the back of its new queue; a crossed or one-sided book pulls both', () => {
  const s = live()
  s.onTrade(T + 2000, 0.5, 900, 'no')
  s.onSample(T + 5000, book(0.51, 0.48, 700), 5)
  s.apply(T + 6000)
  assert.deepEqual([s.orders.yes.price, s.orders.yes.ahead], [0.51, 700])
  s.onSample(T + 10000, book(0.6, 0.48), 5)
  s.apply(T + 11000)
  assert.deepEqual(s.orders, { yes: null, no: null })
})

test('reward accrues as share x pool x time over the whole programme, with long gaps capped', () => {
  const b = { yes: [[0.5, 975], [0.49, 100]], no: [[0.48, 975], [0.47, 100]] }
  const s = live({}, 'back', b)
  s.onSample(T + 5000, b, 5)
  near(s.accrued.strict, 0.025 * 100 * 5 / 86400)
  s.onSample(T + 600000, b, 595)
  near(s.accrued.strict, 0.025 * 100 * (5 + CFG.DT_MAX_S) / 86400)
})

test('the exit walks the bids after the taker fee, and unsold contracts are worth nothing', () => {
  const r = sellInto([[0.4, 10], [0.3, 5]], 20, 0.07)
  near(r.cash, 5.5)
  near(r.fees, feeDollars(0.07, 0.4, 10) + feeDollars(0.07, 0.3, 5))
  assert.equal(r.unsold, 5)
})

test('finish: a settled market pays its result, an open one sells at the bid', () => {
  const a = live({}, 'front')
  a.onTrade(T + 2000, 0.5, 25, 'no')
  near(a.finish(T + 5000, 0).trading, -12.5)
  const w = live({}, 'front')
  w.onTrade(T + 2000, 0.5, 25, 'no')
  near(w.finish(T + 5000, 1).trading, 12.5)
  const b = live({}, 'front')
  b.onTrade(T + 2000, 0.5, 25, 'no')
  b.onSample(T + 5000, book(0.3, 0.6), 5)
  near(b.finish(T + 6000).trading, -12.5 + 7.5 - feeDollars(0.07, 0.3, 25))
})

test('maker fees are charged on fills where the series has them', () => {
  const s = live({ feeType: 'quadratic_with_maker_fees' }, 'front')
  s.onTrade(T + 2000, 0.5, 25, 'no')
  near(s.fees, feeDollars(0.0175, 0.5, 25))
  near(s.cash, -12.5 - feeDollars(0.0175, 0.5, 25))
})

test('random tapes never break the money, position or share limits', () => {
  let x = 7
  const rand = () => { x = (x * 48271) % 2147483647; return x / 2147483647 }
  for (const model of ['back', 'front']) for (let k = 0; k < 40; k++) {
    const s = new UnitSim(unit({ n: unitSize(0.5, 0.48) }), model)
    let mid = 50
    for (let i = 0; i < 400; i++) {
      mid = Math.max(5, Math.min(95, mid + Math.round((rand() - 0.5) * 6)))
      const t = T + i * 5000
      s.onSample(t, book(mid / 100, (99 - mid) / 100, 500 + Math.floor(rand() * 900), 1000), 5)
      for (let j = 0; j < 3; j++) s.onTrade(t + 1 + j * 1500, (mid + Math.round((rand() - 0.5) * 4)) / 100, Math.ceil(rand() * 800), rand() < 0.5 ? 'yes' : 'no')
      assert.ok(Math.abs(s.net()) <= s.u.n + 1e-6, `net ${s.net()}`)
      assert.ok(s.pos.yes < 1e-6 || s.pos.no < 1e-6, 'pairs always net')
      assert.ok(s.held() <= CFG.BUDGET + 1e-6, `held ${s.held()}`)
      assert.ok(s.accrued.strict <= s.accrued.loose + 1e-9, 'strict never beats loose')
    }
    assert.ok(Number.isFinite(s.finish(T + 400 * 5000).trading))
  }
})

test('the screen needs time, depth, a $1 reward and a positive score', () => {
  const p = { pool: 1000, start: T, end: T + 2 * DAY, target: 1000, df: 0.5 }
  const b = { yes: [[0.5, 400], [0.49, 700]], no: [[0.48, 400], [0.47, 700]] }
  const ok = screen(p, b, 0, T, CFG.LAST)
  assert.ok(ok && ok.n === 25 && ok.remaining >= 1)
  assert.equal(screen(p, b, 0, p.end - CFG.MIN_LEFT_MS + 1, CFG.LAST), null, 'too little time left')
  assert.equal(screen(p, b, 0, T, T + 3600_000), null, 'or the window is about to end')
  assert.equal(screen({ ...p, pool: 1 }, b, 0, T, CFG.LAST), null, 'under $1')
  assert.equal(screen(p, b, 1e6, T, CFG.LAST), null, 'expected fills outweigh the reward')
  assert.equal(screen(p, { yes: [[0.5, 400]], no: b.no }, 0, T, CFG.LAST), null, 'depth below target')
  assert.equal(screen(p, { yes: [[0.55, 1200]], no: [[0.45, 1200]] }, 0, T, CFG.LAST), null, 'crossed')
})

test('slots 1-20 go by score, 21-40 to the busiest that traded, one per event and three per series', () => {
  const none = { slots: new Set(), ev: new Set(), series: new Map() }
  const c = (i, vol24 = 0, over = {}) => ({ id: `p${i}`, ev: `E${i}`, series: `S${i}`, score: 1000 - i, vol24, ...over })
  const quiet = Array.from({ length: 60 }, (_, i) => c(i))
  assert.deepEqual(plan(quiet, none).map((x) => x.slot), Array.from({ length: 20 }, (_, i) => i + 1), 'a market that never trades cannot take a busy slot')
  const mixed = [...quiet, c(60, 5), c(61, 500), c(62, 50)]
  assert.deepEqual(plan(mixed, none).filter((x) => x.slot > 20).map((x) => [x.slot, x.c.id]), [[21, 'p61'], [22, 'p62'], [23, 'p60']])
  const used = { slots: new Set([1, 3, 21]), ev: new Set(['E0']), series: new Map([['S1', 3]]) }
  const r = plan(mixed, used)
  assert.deepEqual(r.slice(0, 2).map((x) => [x.slot, x.c.id]), [[2, 'p2'], [4, 'p3']], 'used event and full series skipped, lowest free slots first')
  assert.equal(r.find((x) => x.slot > 20).slot, 22)
  assert.equal(used.slots.size, 3, 'the caller keeps its own sets')
  const same = Array.from({ length: 10 }, (_, i) => c(i, 10, { series: 'X' }))
  assert.equal(plan(same, none).length, CFG.PER_SERIES)
  assert.equal(plan([c(1, 10), c(2, 10, { ev: 'E1' })], none).length, 1)
})

test('the band is a ratio of totals, clustered and reproducible', () => {
  const rows = [{ cluster: 'a', net: 1, days: 1 }, { cluster: 'a', net: 1, days: 1 }, { cluster: 'b', net: -1, days: 2 }, { cluster: 'c', net: 3, days: 1 }]
  const r = ratioBand(rows)
  near(r.mean, 4 / 5)
  assert.equal(r.clusters, 3)
  assert.deepEqual(r, ratioBand(rows))
  assert.ok(r.lo <= r.mean && r.mean <= r.hi)
  assert.equal(ratioBand(rows.slice(0, 2)).lo, null)
})

test('the decision follows the registration', () => {
  const base = { units: 30, series: 20, busyUnits: 15, busy: { back: 1, front: 1 }, filledUnits: 20, coverage: 0.95, badTape: 0, staleExit: 0, unresolved: 0, graceOver: false, back: { mean: 0.5, lo: 0.1 }, front: { mean: 0.4, lo: 0.05 }, deploy: { back: 3, front: 2 } }
  assert.equal(decide(base, false).verdict, 'PASS')
  assert.equal(decide({ ...base, front: { mean: 0.2, lo: 0.1 } }, false).verdict, 'FAIL', 'the worse model decides')
  assert.equal(decide({ ...base, front: { mean: 0.4, lo: -0.01 } }, false).verdict, 'CONTINUE')
  assert.equal(decide({ ...base, front: { mean: 0.4, lo: -0.01 } }, true).verdict, 'INCONCLUSIVE')
  assert.equal(decide({ ...base, deploy: { back: 3, front: -1 } }, false).verdict, 'CONTINUE', 'the deploy cohort can only hold back a pass')
  assert.equal(decide({ ...base, busy: { back: -0.01, front: 1 } }, false).verdict, 'CONTINUE', 'nor can quiet markets carry the busy ones')
  for (const bad of [{ busyUnits: 14 }, { units: 24 }, { series: 14 }, { filledUnits: 14 }, { coverage: 0.89 }, { badTape: 0.06 }, { staleExit: 0.06 }]) {
    assert.equal(decide({ ...base, ...bad }, false).verdict, 'CONTINUE', JSON.stringify(bad))
    assert.equal(decide({ ...base, ...bad, back: { mean: -1, lo: -2 } }, true).verdict, 'INCONCLUSIVE', 'no gate, no FAIL either')
  }
  assert.equal(decide({ ...base, unresolved: 1 }, false).verdict, 'WAIT')
  assert.equal(decide({ ...base, unresolved: 1, graceOver: true }, false).verdict, 'PASS')
})

console.log(`\n${passed} passed`)
