import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { K15Execution, K15_START, K15_END, k15Depth, k15Size, k15PaperSignal } from '../../src/main/strategies/polyusK15Execution'
import { k15Slug } from '../../src/main/strategies/polyusK15'
import { k15Combine, k15Interval } from '../../src/main/strategies/polyusK15Clock'

const t = K15_START + 1000, slug = k15Slug(K15_START)
const k = { at: t, ticker: 'KXBTC15M-26DEC210015-15', bid: .59, ask: .61, end: K15_START + 900_000 }
const levels = (...pairs: [number, number][]) => pairs.map(([price, qty]) => ({ px: { value: String(price) }, qty: String(qty) }))
const frame = (at: number, extra = {}) => ({
  marketSlug: slug, state: 'MARKET_STATE_OPEN', transactTime: new Date(at).toISOString(),
  bids: levels([.46, .2], [.45, .8]), offers: levels([.48, .25], [.49, .75]), ...extra
})
const point = { offsetMs: 0, uncertaintyMs: 1, checkedAt: t }
const book = k15Depth(frame(t), t, t, point)!
assert.equal(k15Size(book, 'YES', .48), .25)
assert.equal(k15Size(book, 'YES', .49), 1)
assert.equal(k15Size(book, 'NO', .55), 1)
assert.equal(k15Size(book, 'NO', .53), 0)
assert.equal(k15Size({ ...book, bids: levels([.46, .2], [.46, 1]) }, 'NO', .65), null)
assert.equal(k15PaperSignal(t, k, book, 'YES')?.limit, .48)
assert.equal(k15PaperSignal(t, k, book, 'YES')?.fee, 2)
assert.equal(k15PaperSignal(t, { ...k, bid: .3, ask: .32 }, book, 'NO')?.limit, .54)
assert.equal(k15PaperSignal(t, { ...k, at: t - 501 }, book, 'YES'), undefined)
assert.equal(k15PaperSignal(t, { ...k, at: undefined }, book, 'YES'), undefined)
assert.equal(k15PaperSignal(t, { ...k, end: k.end + 900_000 }, book, 'YES'), undefined)
assert.equal(k15PaperSignal(t, k, { ...book, at: t - 501 }, 'YES'), undefined)
assert.equal(k15Depth(frame(t, { bids: [] }), t, t, point), undefined)
assert.equal(k15Depth(frame(t, { state: 'MARKET_STATE_HALTED' }), t, t, point), undefined)
assert.equal(k15Depth(frame(t, { bids: levels([.6, 2]) }), t, t, point), undefined)
assert.equal(k15Depth(frame(t - 1001), t, t, point), undefined)
assert.equal(k15Depth(frame(t + 101), t, t, point), undefined)
assert.equal(k15Depth(frame(t), t, t), undefined)
const skew = k15Combine({ low: 1360, high: 1400 }, { low: 1350, high: 1410 }, t)!
assert.equal(skew.offsetMs, 1380)
assert.ok(k15Depth(frame(t + 1350), t, t, skew))
assert.equal(k15Depth(frame(t + 1451), t, t, skew), undefined)
assert.equal(k15Depth(frame(t + 409), t, t, skew), undefined)
assert.equal(k15Combine({ low: 0, high: 10 }, { low: 500, high: 600 }, t), undefined)
const q = Buffer.alloc(48), answer = Buffer.alloc(48)
q[40] = 14
answer[0] = 0x24
answer[1] = 3
answer[24] = 14
answer.writeUInt32BE(2208988800 + t / 1000 + 1, 32)
answer.writeUInt32BE(2208988800 + t / 1000 + 1, 40)
assert.deepEqual(k15Interval(answer, q, t, t + 50), { low: 948, high: 1002 })
assert.equal(k15Interval(answer, q, t, t + 200), undefined)
answer[24] = 15
assert.equal(k15Interval(answer, q, t, t + 50), undefined)

async function run() {
  const root = mkdtempSync(join(tmpdir(), 'oracle-k15-execution-'))
  const path = join(root, 'polyus-k15-execution.jsonl')
  const errors: string[] = []
  let mono = t
  const recorder = new K15Execution(path, e => errors.push(e), { tick() {}, estimate: () => point }, () => mono)
  const clock = Date.now, schedule = globalThis.setTimeout
  const timers: (() => void)[] = []
  try {
    recorder.frame(frame(t - 900_000), t - 900_000)
    recorder.tick(t - 900_000, slug, { ...k, end: k.end - 900_000, at: t - 900_000 })
    await recorder['writes']
    assert.equal(existsSync(path), false)
    const health = JSON.parse(readFileSync(join(root, 'polyus-k15-execution-health.json'), 'utf8'))
    assert.equal(health.phase, 'warmup')
    assert.equal(health.lastPairedAt, t - 900_000)
    globalThis.setTimeout = ((fn: () => void) => { timers.push(fn); return { unref() {} } }) as any
    recorder.frame(frame(t), t)
    recorder.tick(t, slug, k)
    recorder.tick(t + 2, slug, k)
    assert.equal(timers.length, 3)
    mono = t + 75
    recorder.frame(frame(t + 75, { offers: levels([.48, 1.5]) }), t + 75)
    mono = t + 102
    recorder.frame(frame(t + 102, { offers: levels([.52, 3]) }), t + 102)
    mono = t + 105
    Date.now = () => t + 105
    timers[0]() // late timer cannot see the 102 ms frame
    mono = t + 251
    Date.now = () => t + 251
    timers[1]() // at 250 the book is worse
    recorder.reset()
    mono = t + 400
    recorder.frame(frame(t + 400, { offers: levels([.48, 2]) }), t + 400)
    mono = t + 501
    Date.now = () => t + 501
    timers[2]() // interrupted by disconnect
    recorder.tick(K15_END, slug, k)
    await recorder['writes']
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(rows.filter(r => r.event === 'sample').map(r => [r.delay, r.size]), [[100, 1.5], [250, 0], [500, null]])
    assert.equal(rows.filter(r => r.event === 'attempt').length, 1)
    assert.ok(rows.every(r => r.at >= K15_START && r.at < K15_END))
    assert.deepEqual(errors, [])
    console.log('K15 execution recorder passed. Full snapshots, sizes, stale data, warmup, deadlines, deduplication and disconnects checked.')
  } finally {
    Date.now = clock
    globalThis.setTimeout = schedule
    rmSync(root, { recursive: true, force: true })
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
