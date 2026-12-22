import assert from 'node:assert/strict'
import { aliveAfter, band, feeCents, findSignals, held, markout, rowAt } from '../lib/k15-markout.mjs'

const END = 900_000
const row = (at, ub, ua, kb, ka) => ({ at, ub, ua, kb, ka, end: END })

// Fee: whole cents, ties to even.
assert.equal(feeCents(0.5, 0.095), 2)
assert.equal(feeCents(0.5, 0.0695), 2)
assert.equal(feeCents(0.2, 0.095), 2) // 1.52
assert.equal(feeCents(0.95, 0.095), 0) // 0.45
assert.equal(feeCents(0.5, 0.1), 2) // 2.5 rounds to even
assert.equal(feeCents(0.5, 0.14), 4) // 3.5 rounds to even

// Entry: US ask 0.50, fee 2c. Kalshi mid must be 0.56 or more for a 4c gap.
let rows = [row(0, 0.49, 0.50, 0.54, 0.55), row(2000, 0.49, 0.50, 0.555, 0.565), row(4000, 0.49, 0.50, 0.60, 0.61)]
let s = findSignals(rows)
assert.deepEqual(s, [{ i: 1, at: 2000, side: 'YES', limit: 0.50, fee: 2 }], 'first qualifying row only, boundary counts')
// NO side: costs 1 - US bid; Kalshi's mid must be below it by the gap.
rows = [row(0, 0.50, 0.51, 0.43, 0.45)]
s = findSignals(rows)
assert.equal(s.length, 1)
assert.equal(s[0].side, 'NO')
assert.ok(Math.abs(s[0].limit - 0.5) < 1e-12)
// Not in the last minute, not at the extremes, not on a one-sided or crossed book.
assert.equal(findSignals([row(END - 59_999, 0.49, 0.50, 0.60, 0.61)]).length, 0)
assert.equal(findSignals([row(END - 60_000, 0.49, 0.50, 0.60, 0.61)]).length, 1)
assert.equal(findSignals([row(0, 0.01, 0.02, 0.20, 0.21)]).length, 0, '2c is not strictly inside')
assert.equal(findSignals([row(0, 0, 0.50, 0.60, 0.61)]).length, 0)
assert.equal(findSignals([row(0, 0.51, 0.50, 0.60, 0.61)]).length, 0)
// A bigger fee removes a marginal signal.
assert.equal(findSignals([row(0, 0.49, 0.50, 0.555, 0.565)], { coefficient: 0.2 }).length, 0)
// Both sides can fire in one market, each once.
rows = [row(0, 0.49, 0.50, 0.60, 0.61), row(2000, 0.49, 0.50, 0.60, 0.61), row(4000, 0.60, 0.61, 0.50, 0.51), row(6000, 0.60, 0.61, 0.50, 0.51)]
assert.deepEqual(findSignals(rows).map((x) => [x.i, x.side]), [[0, 'YES'], [2, 'NO']])

// Held: is the price still there at the next record?
rows = [row(0, 0.49, 0.50, 0.60, 0.61), row(2000, 0.49, 0.50, 0.62, 0.63), row(4000, 0.57, 0.58, 0.62, 0.63)]
s = findSignals(rows)[0]
assert.equal(held(rows, s), true)
assert.equal(held([rows[0], rows[2]], s), false)
assert.equal(held([rows[0]], s), null)

// Score: the last row at or before the horizon, minus price and fee.
assert.equal(rowAt(rows, 3999).at, 2000)
assert.equal(rowAt(rows, -1), null)
assert.ok(Math.abs(markout(rows, s, 1, 'us') - (100 * (0.495 - 0.50) - 2)) < 1e-9, 'nothing moved: lose half the spread and the fee')
assert.ok(Math.abs(markout(rows, s, 10, 'us') - (100 * (0.575 - 0.50) - 2)) < 1e-9)
assert.ok(Math.abs(markout(rows, s, 10, 'k') - (100 * (0.625 - 0.50) - 2)) < 1e-9)
const no = { at: 0, side: 'NO', limit: 0.40, fee: 2 }
assert.ok(Math.abs(markout(rows, no, 10, 'us') - (100 * (1 - 0.575 - 0.40) - 2)) < 1e-9)
assert.equal(markout([], s, 10, 'us'), null)
// A feed that went quiet is not "nothing moved".
const alive = aliveAfter([0, 2000, 4000])
assert.equal(alive(1000), true)
assert.equal(alive(4000), false)
assert.equal(aliveAfter([0, 50_000])(10_000), false, 'next record is over 30 s later')
assert.equal(markout(rows, s, 10, 'us', alive), null)
assert.notEqual(markout(rows, s, 1, 'us', alive), null)

// Band: clustered by day.
assert.deepEqual(band([]), { n: 0, days: 0, mean: null, lo: null, hi: null })
assert.equal(band([{ day: 'a', c: 2 }, { day: 'a', c: 4 }]).lo, null, 'one day has no band')
const b = band([{ day: 'a', c: 1 }, { day: 'a', c: 3 }, { day: 'b', c: 5 }, { day: 'b', c: 7 }])
assert.equal(b.mean, 4)
// Day sums of residuals: -4 and +4 -> sqrt(2 * 32) / 4 = 2
assert.ok(Math.abs(b.hi - (4 + 1.96 * 2)) < 1e-9 && Math.abs(b.lo - (4 - 1.96 * 2)) < 1e-9)
console.log('k15-markout: all checks passed')
