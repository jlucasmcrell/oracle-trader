import assert from 'node:assert/strict'
import { PolyUsDay, startDay } from '../../src/main/strategies/polyusDay'
import { k15Slug } from '../../src/main/strategies/polyusK15'
const first = Date.parse('2026-12-20T15:00:00Z'), end = first + 900_000, slug = k15Slug(first)
let now = first
const schedule = globalThis.setTimeout, original = Date.now
const scheduled: (() => void)[] = []
Date.now = () => now
globalThis.setTimeout = ((fn: () => void) => { scheduled.push(fn); return { unref() {} } }) as any
const clock = { estimate: () => ({ offsetMs: 0, uncertaintyMs: 2, checkedAt: first }) }
const top = (mid: number) => ({ bid: mid - .01, ask: mid + .01, at: now, ticker: 'KXBTC15M-T', end })
const book = (ask = .51, qty = 2) => ({
  marketSlug: slug, state: 'MARKET_STATE_OPEN', transactTime: new Date(now).toISOString(),
  offers: [{ px: { value: String(ask) }, qty: String(qty) }], bids: [{ px: { value: '.49' }, qty: '1' }]
})
const outcome = (px: string) => ({ marketSlug: slug, state: 'MARKET_STATE_EXPIRED',
  stats: { settlementPx: { value: px }, settlementSetTime: new Date(end + 10).toISOString() } })
function create(cash = 38.79) {
  now = first
  const s = startDay(first, cash)
  const day = new PolyUsDay(s, clock, () => {}, () => {}, () => now)
  day.tick(now, slug, null)
  day.frame(book(), now)
  day.tick(now, slug, top(.58))
  return { s, day }
}
function sample(ms = 251) { now += ms; scheduled.shift()!() }
try {
  const { s, day } = create()
  assert.equal(s.attempts[0].status, 'pending')
  assert.equal(s.cash, 38.79)
  assert.equal(s.stopAt - s.started, 86_400_000)
  const interrupted = structuredClone(s)
  const resumed = new PolyUsDay(interrupted, clock, () => {}, () => {}, () => now)
  resumed.tick(now, slug, null)
  resumed.frame(book(), now)
  resumed.tick(now, slug, top(.58))
  assert.equal(interrupted.attempts.length, 1)
  assert.equal(interrupted.attempts[0].status, 'unknown')
  sample()
  assert.equal(s.attempts[0].status, 'fill')
  assert.equal(s.cash, 38.26)
  day.tick(now, slug, top(.58))
  assert.equal(s.attempts.length, 1)
  day.tick(now, slug, top(.38))
  sample()
  assert.equal(s.attempts[1].status, 'unknown') // depth was already 251ms old when detected
  now = end + 20
  assert.deepEqual([...day.awaiting(now)], [slug])
  day.frame(outcome('0.8'), now)
  day.frame({ ...outcome('1'), marketSlug: 'different' }, now)
  assert.equal(s.cash, 38.26)
  day.frame(outcome('1'), now)
  day.frame(outcome('1'), now)
  assert.equal(s.cash, 39.26)
  assert.equal(day.awaiting(now).size, 0)
  const clone = structuredClone(s)
  new PolyUsDay(clone, clock, () => {}, () => {}, () => now)
  assert.throws(() => new PolyUsDay({ ...s, cash: 0 }, clock, () => {}, () => {}))
  const savedTicks = s.ticks
  day.tick(s.stopAt, slug, top(.6))
  assert.equal(s.ticks, savedTicks)
  const miss = create()
  now += 100
  miss.day.frame(book(.56), now)
  now += 151
  miss.day.frame(book(), now) // too late for this fill
  sample(1)
  assert.equal(miss.s.attempts[0].status, 'miss')
  const partial = create()
  partial.day.frame(book(.51, .2), now)
  sample()
  assert.equal(partial.s.attempts[0].status, 'unknown')
  const gap = create()
  gap.day.reset()
  sample()
  assert.equal(gap.s.attempts[0].status, 'unknown')
  const late = create()
  sample(351)
  assert.equal(late.s.attempts[0].status, 'unknown')
  const empty = create(.52)
  assert.equal(empty.s.attempts[0].status, 'unfunded')
  assert.equal(empty.s.cash, .52)
  const last = startDay(first - 86_400_000 + 2000, 38.79)
  const cutoff = new PolyUsDay(last, clock, () => {}, () => {}, () => now)
  cutoff.tick(first, slug, null)
  cutoff.frame(book(), first)
  cutoff.tick(first, slug, top(.9))
  assert.equal(last.attempts.length, 0)
  assert.equal(scheduled.length, 0)
  console.log('BTC day account passed cash, settlement, reconnect, deadline, duplicate and fill tests.')
} finally { Date.now = original; globalThis.setTimeout = schedule }
