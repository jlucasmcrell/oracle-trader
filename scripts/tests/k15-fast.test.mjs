import assert from 'node:assert/strict'
import { FAST_START, band, finalScore, firstGaps, grade, lookAt, parseTape, scoreAt, stateAt, verdict } from '../lib/k15-fast.mjs'

const at = FAST_START + 1000, slug = 's'
const attempt = (extra = {}) => ({ event: 'attempt', slug, side: 'YES', at, n: 1, limit: 0.5, fee: 2, us: { size: 3 }, ...extra })
const frame = (dt, size, extra = {}) => ({ event: 'frame', slug, side: 'YES', at, dt, size, ...extra })
const build = (a, ...rows) => parseTape([a, ...rows].map((r) => JSON.stringify(r))).attempts[0]

// Fill model: the last update at or before the delay decides, and a later valid update must exist.
let a = build(attempt(), frame(40, 3), frame(90, 0), frame(300, 0))
assert.equal(stateAt(a, 50), 'fill')
assert.equal(stateAt(a, 100), 'miss')
assert.equal(stateAt(a, 250), 'miss')
assert.equal(stateAt(a, 500), 'unknown', 'nothing recorded after 500 ms')
a = build(attempt(), frame(400, 0))
assert.equal(stateAt(a, 100), 'fill', 'the book at detection still stands')
a = build(attempt())
assert.equal(stateAt(a, 50), 'unknown', 'no update at all: the feed may be dead')
a = build(attempt(), frame(60, undefined, { invalid: true }), frame(200, 2), frame(400, 2))
assert.equal(stateAt(a, 50), 'unknown', 'the next update was unusable')
assert.equal(stateAt(a, 250), 'fill')
assert.equal(stateAt(a, 100), 'unknown', 'the last update before 100 ms was unusable')
assert.equal(stateAt(build(attempt(), frame(80, undefined, { invalid: true }), frame(200, 2)), 50), 'unknown', 'the feed broke right after: unknown')
assert.equal(stateAt(build(attempt(), frame(60, 2), frame(80, undefined, { invalid: true })), 50), 'fill', 'a good update at 60 ms proves the book at 50 ms')
assert.equal(stateAt(build(attempt(), frame(4000, 3)), 500), 'fill', 'a quiet book: the closing update proves nothing changed')
assert.equal(stateAt(build(attempt({ us: { size: 0.4 } }), frame(200, 5)), 100), 'unknown', 'under one contract is not a fill')
assert.equal(stateAt(build(attempt({ us: { size: null } }), frame(200, 5)), 100), 'unknown')
// Frames out of order on disk are sorted.
assert.equal(stateAt(build(attempt(), frame(300, 0), frame(90, 0), frame(40, 3)), 50), 'fill')

// Scores.
const mark = (h, us, k) => ({ event: 'mark', slug, side: 'YES', at, h, us, k })
a = build(attempt(), frame(200, 3), mark(10_000, { bid: 0.57, ask: 0.58 }, { bid: 0.6, ask: 0.62 }), mark(30_000, null, null))
assert.ok(Math.abs(scoreAt(a, 10) - 5.5) < 1e-9)
assert.ok(Math.abs(scoreAt(a, 10, 'k') - 9) < 1e-9)
assert.equal(scoreAt(a, 30), null)
const no = build(attempt({ side: 'NO', limit: 0.4 }), { ...mark(10_000, { bid: 0.57, ask: 0.58 }, null), side: 'NO' })
assert.ok(Math.abs(scoreAt(no, 10) - (100 * (1 - 0.575 - 0.4) - 2)) < 1e-9)
assert.equal(finalScore(a, new Map([[slug, 1]])), 48)
assert.equal(finalScore(a, new Map([[slug, 0]])), -52)
assert.equal(finalScore(no, new Map([[slug, 0]])), 58)
assert.equal(finalScore(a, new Map()), null)

// A tape with duplicates and junk.
const tape = parseTape([JSON.stringify(attempt()), JSON.stringify(attempt({ limit: 0.9 })), 'junk', '', JSON.stringify({ event: 'outcome', slug, result: 1 }),
  JSON.stringify({ event: 'outcome', slug, result: 0 }), JSON.stringify({ event: 'health', at, paired: true }), JSON.stringify(frame(10, 1, { at: at + 5 }))])
assert.equal(tape.attempts.length, 1)
assert.equal(tape.attempts[0].limit, 0.5, 'the first record of an attempt stands')
assert.equal(tape.attempts[0].frames.length, 0, 'a frame for another attempt is not attached')
assert.equal(tape.outcomes.get(slug), 1)
assert.equal(tape.bad, 1)
assert.equal(tape.health.length, 1)

// Grading: a miss is zero, unknown and unscored are left out and counted.
const list = [
  build(attempt({ at: at + 1 }), frame(200, 3, { at: at + 1 }), { ...mark(10_000, { bid: 0.57, ask: 0.58 }, null), at: at + 1 }),
  build(attempt({ at: at + 2 }), frame(50, 0, { at: at + 2 }), frame(200, 0, { at: at + 2 })),
  build(attempt({ at: at + 3 })),
  build(attempt({ at: at + 4 }), frame(200, 3, { at: at + 4 }))
]
const g = grade(list, 100, (x) => scoreAt(x, 10), (t) => 'day' + (t % 2))
assert.deepEqual([g.fill, g.miss, g.unknown, g.unscored, g.attempts], [2, 1, 1, 1, 4])
assert.equal(g.perAttempt.n, 2)
assert.ok(Math.abs(g.perAttempt.mean - 2.75) < 1e-9)
assert.equal(g.perFill.n, 1)

// First gap per market and side: a restart can number a later gap 1 again.
assert.deepEqual(firstGaps([{ slug: 'a', side: 'YES', n: 1, at: 5 }, { slug: 'a', side: 'YES', n: 2, at: 6 }, { slug: 'a', side: 'YES', n: 1, at: 9 },
  { slug: 'a', side: 'NO', n: 1, at: 7 }, { slug: 'b', side: 'YES', n: 2, at: 8 }]).map((x) => x.at), [5, 7])

// Band.
const b = band([{ day: 'a', c: 1 }, { day: 'a', c: 3 }, { day: 'b', c: 5 }, { day: 'b', c: 7 }], 2.576)
assert.ok(Math.abs(b.hi - (4 + 2.576 * 2)) < 1e-9)
assert.equal(band([{ day: 'a', c: 1 }]).lo, null)

// Looks: none before Dec 30, 99% band for three looks, 95% on Jan 20.
const DAY = 86_400_000
assert.deepEqual(lookAt(FAST_START + 7 * DAY - 1), { look: 0, z: 2.576 })
assert.deepEqual(lookAt(FAST_START + 7 * DAY), { look: 1, z: 2.576 })
assert.deepEqual(lookAt(FAST_START + 21 * DAY), { look: 3, z: 2.576 })
assert.deepEqual(lookAt(FAST_START + 28 * DAY), { look: 4, z: 1.96 })
assert.deepEqual(lookAt(FAST_START + 90 * DAY), { look: 4, z: 1.96 })

// Decision.
const cell = (over = {}) => ({ attempts: 200, fill: 40, miss: 150, unknown: 10, unscored: 0, perAttempt: { lo: 0.1, hi: 2 }, ...over })
assert.equal(verdict(cell(), 0), 'WAIT')
assert.equal(verdict(cell(), 1), 'PASS')
assert.equal(verdict(cell({ perAttempt: { lo: -2, hi: -0.1 } }), 2), 'FAIL')
assert.equal(verdict(cell({ perAttempt: { lo: -1, hi: 1 } }), 3), 'CONTINUE')
assert.equal(verdict(cell({ perAttempt: { lo: -1, hi: 1 } }), 4), 'INCONCLUSIVE')
assert.equal(verdict(cell({ attempts: 149 }), 1), 'CONTINUE', 'too few attempts')
assert.equal(verdict(cell({ fill: 29 }), 4), 'INCONCLUSIVE', 'too few fills')
assert.equal(verdict(cell({ unknown: 15, unscored: 6 }), 1), 'CONTINUE', 'over 10% left out')
assert.equal(verdict(cell({ perAttempt: { lo: null, hi: null } }), 4), 'INCONCLUSIVE')
console.log('k15-fast: all checks passed')
