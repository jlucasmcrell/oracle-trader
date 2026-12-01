// The Kalshi liquidity-reward paper model: PURE functions and one replay class. No network, no files, no orders.
// Every rule here is fixed by docs/PREREGISTERED-lip-rewards.md (2026-12-01). Do not tune it during the test.
//
// Books are arrays of [price, size], best bid first, for YES bids and NO bids (Kalshi publishes bids on both sides;
// the YES ask is 1 - best NO bid). The recorded book never contains our paper order.

export const CFG = Object.freeze({
  START: Date.parse('2026-12-02T00:00:00Z'),
  READ1: Date.parse('2026-12-09T00:00:00Z'),
  LAST: Date.parse('2026-12-16T00:00:00Z'),
  READ_DELAY_MS: 30 * 60_000,
  BUDGET: 25,
  MAX_N: 250,
  UNITS: 40,
  SCORED_SLOTS: 20,   // slots 1-20 go to the best score; 21-40 to the busiest markets that pass the same screen
  DEPLOY: 4,
  PER_SERIES: 3,
  SCREEN_LOSS: 0.05,
  MIN_LEFT_MS: 6 * 3600_000,
  MIN_PAYOUT: 1,
  LATENCY_MS: 1000,
  DT_MAX_S: 10
})

const EPS = 1e-9
const r4 = (x) => Math.round(x * 1e4) / 1e4
export const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** Kalshi's [["0.5300","12.00"], ...] as [[0.53, 12], ...], best bid first. */
export function parseSide(rows) {
  return (rows ?? []).map(([p, s]) => [r4(num(p)), num(s)]).filter(([p, s]) => p > 0 && p < 1 && s > 0).sort((a, b) => b[0] - a[0])
}

/** The levels worth keeping: down to the one where cumulative size reaches `depth`. */
export function trimSide(levels, depth) {
  const out = []
  let cum = 0
  for (const l of levels) { out.push(l); cum += l[1]; if (cum >= depth) break }
  return out
}

/** Whole-cent ticks unless the book shows a sub-cent price. */
export const tickOf = (...sides) => sides.some((s) => s.some(([p]) => Math.abs(p * 100 - Math.round(p * 100)) > 1e-6)) ? 0.001 : 0.01

/**
 * Our share (0..1) of one side of one snapshot. `levels` is everyone else's book; `order` is { price, size, ahead }
 * or null. Returns null when everyone else's depth does not reach the target: that snapshot is excluded.
 */
export function sideShare(levels, order, target, df, tick, strict = true) {
  let depth = 0
  for (const [, s] of levels) depth += s
  if (depth < target - EPS) return null
  if (!order || !(order.size > 0)) return 0
  const book = levels.map(([p, s]) => ({ p, others: s, ours: 0 }))
  let mine = book.find((l) => Math.abs(l.p - order.price) < EPS)
  if (!mine) {
    mine = { p: order.price, others: 0, ours: 0 }
    book.push(mine)
    book.sort((a, b) => b.p - a.p)
  }
  mine.ours = order.size
  let cum = 0, ref = null
  for (const l of book) { cum += l.others + l.ours; if (cum >= target / 5 - EPS) { ref = l.p; break } }
  let run = 0, total = 0, ours = 0
  for (const l of book) {
    const mult = l.p >= ref - EPS ? 1 : df ** Math.round((ref - l.p) / tick)
    if (l === mine) {
      // Strict: the size ahead of us, at better prices and in our own queue, must leave some of the target unfilled.
      const before = run + (strict ? Math.min(order.ahead, l.others) : 0)
      if (before < target - EPS) ours = l.ours * mult
    }
    total += l.others * mult + (l === mine ? ours : 0)
    run += l.others + l.ours
    if (run >= target - EPS) break
  }
  return total > 0 ? ours / total : 0
}

/** Our fraction (0..1) of one whole snapshot, or null when the snapshot is excluded. */
export function snapshotShare(book, orders, target, df, strict = true) {
  const tick = tickOf(book.yes, book.no)
  const y = sideShare(book.yes, orders.yes, target, df, tick, strict)
  const n = sideShare(book.no, orders.no, target, df, tick, strict)
  return y === null || n === null ? null : (y + n) / 2
}

/** ceil to $0.0001, as the exchange charges (src/main/util/kalshiFee.ts). */
export function feeDollars(rate, price, contracts) {
  if (!(rate > 0) || !(contracts > 0) || !(price > 0 && price < 1)) return 0
  return Math.ceil(rate * contracts * price * (1 - price) * 1e4 - EPS) / 1e4
}
const multOf = (m) => (Number.isFinite(m) && m > 0 ? m : 1)
export const makerRate = (feeType, mult) => (/maker/.test(feeType ?? '') ? 0.0175 * multOf(mult) : 0)
export const takerRate = (feeType, mult) => (/free|none|^no_fee/.test(feeType ?? '') ? 0 : 0.07 * multOf(mult))

/** Contracts per side at admission. */
export const unitSize = (yb, nb) => Math.max(0, Math.min(CFG.MAX_N, Math.floor(CFG.BUDGET / (yb + nb) + EPS)))

/**
 * The fixed admission screen for one programme. `p`: { pool, start, end, target, df }. Returns null when it does not
 * qualify, else { n, score, rewardPerDay, fills, remaining }.
 */
export function screen(p, book, vol24, now, endMs) {
  const left = Math.min(endMs, p.end) - now
  if (left < CFG.MIN_LEFT_MS || !(p.end > p.start) || !(p.pool > 0) || !(p.target > 0)) return null
  const y = book.yes[0], no = book.no[0]
  if (!y || !no || y[0] + no[0] >= 1 - EPS) return null
  const n = unitSize(y[0], no[0])
  if (n < 1) return null
  const frac = snapshotShare(book, { yes: { price: y[0], size: n, ahead: y[1] }, no: { price: no[0], size: n, ahead: no[1] } }, p.target, p.df)
  if (frac === null) return null
  const dur = p.end - p.start
  const rewardPerDay = frac * p.pool / (dur / 864e5)
  const remaining = frac * p.pool * left / dur
  const fills = (vol24 / 2) * (n / (y[1] + n)) + (vol24 / 2) * (n / (no[1] + n))
  const score = rewardPerDay - CFG.SCREEN_LOSS * fills
  return remaining >= CFG.MIN_PAYOUT && score > 0 ? { n, score, rewardPerDay, fills, remaining } : null
}

/**
 * Which candidates fill which free slots. `cands` pass the screen, best score first. Slots 1-20 take them in that
 * order; slots 21-40 then take what is left that traded in the last 24 h, busiest first. One unit per event and at
 * most PER_SERIES per series. `used`: { slots: Set, ev: Set, series: Map } for the open units; it is not changed.
 */
export function plan(cands, used) {
  const slots = new Set(used.slots), ev = new Set(used.ev), series = new Map(used.series)
  const out = []
  const take = (list, lo, hi) => {
    let slot = lo
    for (const c of list) {
      while (slot <= hi && slots.has(slot)) slot++
      if (slot > hi) return
      if (ev.has(c.ev) || (series.get(c.series) ?? 0) >= CFG.PER_SERIES) continue
      slots.add(slot)
      ev.add(c.ev)
      series.set(c.series, (series.get(c.series) ?? 0) + 1)
      out.push({ c, slot })
    }
  }
  take(cands, 1, CFG.SCORED_SLOTS)
  take(cands.filter((c) => c.vol24 > 0).sort((a, b) => b.vol24 - a.vol24 || b.score - a.score), CFG.SCORED_SLOTS + 1, CFG.UNITS)
  return out
}

/** Whole programme payout in dollars: capped, rounded down to the cent, nothing under $1. */
export function payout(raw, cap) {
  const x = Math.floor((cap > 0 ? Math.min(raw, cap) : raw) * 100 + 1e-6) / 100
  return x >= CFG.MIN_PAYOUT ? x : 0
}

/** Sell `qty` contracts into `bids` as a taker, one order per level. Whatever the bids cannot absorb is worth zero. */
export function sellInto(bids, qty, rate) {
  let left = qty, cash = 0, fees = 0
  for (const [p, s] of bids ?? []) {
    if (left <= EPS) break
    const q = Math.min(left, s)
    cash += q * p
    fees += feeDollars(rate, p, q)
    left -= q
  }
  return { cash, fees, unsold: Math.max(0, left) }
}

/**
 * One paper unit, replayed in time order: onTrade(ts, yesPrice, contracts, takerSide) and onSample(ts, book, dtSec).
 * `unit`: { n, target, df, pool, start, end, feeType, feeMult, cap }. `model`: 'back' or 'front' of the queue.
 */
export class UnitSim {
  constructor(unit, model) {
    this.u = unit
    this.front = model === 'front'
    this.makerRate = makerRate(unit.feeType, unit.feeMult)
    this.takerRate = takerRate(unit.feeType, unit.feeMult)
    this.orders = { yes: null, no: null }
    this.pending = { yes: null, no: null }
    this.pos = { yes: 0, no: 0 }
    this.cost = { yes: 0, no: 0 }   // what the held contracts cost, for the $25 limit
    this.cash = 0
    this.fees = 0
    this.fills = 0
    this.filled = 0
    this.samples = 0
    this.counted = 0
    this.accrued = { strict: 0, loose: 0 }
    this.book = null
    this.bookAt = null
  }

  net() { return this.pos.yes - this.pos.no }
  held() { return this.cost.yes + this.cost.no }
  /** Dollars this unit may have tied up: $25 less realised losses; gains are not reinvested. */
  limit() { return Math.max(0, Math.min(CFG.BUDGET, CFG.BUDGET + this.cash + this.held())) }
  room(side) { const net = this.net(); return Math.max(0, this.u.n - Math.max(0, side === 'yes' ? net : -net)) }

  apply(ts) {
    for (const side of ['yes', 'no']) {
      const p = this.pending[side]
      if (!p || p.at > ts) continue
      this.pending[side] = null
      const live = this.orders[side]
      if (p.shrink) { if (live) live.size = Math.min(live.size, p.size) } else this.orders[side] = p.order
      const o = this.orders[side]
      if (!o) continue
      // A fill during the delay may have used the room or cash this order was sized for.
      const other = this.orders[side === 'yes' ? 'no' : 'yes']
      const free = this.limit() - this.held() - (other ? other.size * other.price : 0)
      o.size = Math.min(o.size, this.room(side), Math.max(0, Math.floor(free / o.price + 1e-6)))
      if (o.size < EPS) this.orders[side] = null
    }
  }

  fill(side, qty) {
    const o = this.orders[side]
    const q = Math.min(qty, o.size)
    if (!(q > EPS)) return
    const fee = feeDollars(this.makerRate, o.price, q)
    this.cash -= q * o.price + fee
    this.fees += fee
    this.pos[side] += q
    this.cost[side] += q * o.price
    this.fills++
    this.filled += q
    o.size -= q
    if (o.size < EPS) this.orders[side] = null
    const pairs = Math.min(this.pos.yes, this.pos.no)
    if (pairs > EPS) {
      for (const s of ['yes', 'no']) {
        this.cost[s] -= this.cost[s] * (pairs / this.pos[s])
        this.pos[s] -= pairs
        if (this.pos[s] < EPS) { this.pos[s] = 0; this.cost[s] = 0 }
      }
      this.cash += pairs
    }
  }

  onTrade(ts, yesPrice, contracts, takerSide) {
    this.apply(ts)
    // A taker buying YES lifts a resting NO bid at 1 - yes; a taker buying NO hits a resting YES bid.
    const side = takerSide === 'yes' ? 'no' : takerSide === 'no' ? 'yes' : null
    const o = side && this.orders[side]
    if (!o) return
    const price = side === 'yes' ? r4(yesPrice) : r4(1 - yesPrice)
    if (price < o.price - EPS) return this.fill(side, o.size)
    if (Math.abs(price - o.price) > EPS) return
    const ahead = Math.min(o.ahead, contracts)
    o.ahead -= ahead
    this.fill(side, this.front ? contracts : contracts - ahead)
  }

  onSample(ts, book, dtSec) {
    this.apply(ts)
    this.book = book
    this.bookAt = ts
    this.samples++
    for (const side of ['yes', 'no']) {
      const o = this.orders[side]
      if (!o) continue
      const level = book[side].find(([p]) => Math.abs(p - o.price) < EPS)
      o.ahead = Math.min(o.ahead, level ? level[1] : 0)
    }
    const { target, df, pool, start, end } = this.u
    const strict = snapshotShare(book, this.orders, target, df, true)
    if (strict !== null) {
      this.counted++
      const weight = (pool * Math.max(0, Math.min(dtSec, CFG.DT_MAX_S)) * 1000) / (end - start)
      this.accrued.strict += strict * weight
      this.accrued.loose += snapshotShare(book, this.orders, target, df, false) * weight
    }
    this.quote(ts, book)
  }

  quote(ts, book) {
    const best = { yes: book.yes[0], no: book.no[0] }
    const ok = best.yes && best.no && best.yes[0] + best.no[0] < 1 - EPS
    const want = { yes: 0, no: 0 }
    if (ok) {
      const y = this.room('yes'), n = this.room('no')
      const need = y * best.yes[0] + n * best.no[0]
      const free = this.limit() - this.held()
      const scale = need > free ? Math.max(0, free) / need : 1
      want.yes = Math.floor(y * scale + 1e-6)
      want.no = Math.floor(n * scale + 1e-6)
    }
    for (const side of ['yes', 'no']) {
      const o = this.orders[side]
      const at = ts + CFG.LATENCY_MS
      if (want[side] < 1) { if (o) this.pending[side] = { at, order: null } } else if (!o || Math.abs(o.price - best[side][0]) > EPS) {
        this.pending[side] = { at, order: { price: best[side][0], size: want[side], ahead: best[side][1] } }
      } else if (want[side] < o.size - EPS) this.pending[side] = { at, shrink: true, size: want[side] }
    }
  }

  /**
   * Close the unit. `payYes` is what one YES contract pays when the market had settled by the end (0..1), or null to
   * sell into the last recorded bids. Returns dollars; net = trading + reward.
   */
  finish(ts, payYes = null) {
    this.apply(ts)
    this.orders = { yes: null, no: null }
    this.pending = { yes: null, no: null }
    let exit = 0, exitFees = 0, unsold = 0
    if (payYes !== null) exit = this.pos.yes * payYes + this.pos.no * (1 - payYes)
    else for (const side of ['yes', 'no']) {
      const r = sellInto(this.book?.[side], this.pos[side], this.takerRate)
      exit += r.cash
      exitFees += r.fees
      unsold += r.unsold
    }
    const trading = this.cash + exit - exitFees
    return {
      trading,
      rewardStrict: payout(this.accrued.strict, this.u.cap),
      rewardLoose: payout(this.accrued.loose, this.u.cap),
      fees: this.fees + exitFees,
      fills: this.fills,
      filled: this.filled,
      unsold,
      samples: this.samples,
      counted: this.counted
    }
  }
}

/** Deterministic PRNG, so a grade can be reproduced. */
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Ratio of totals (net / days) with a 90% bootstrap band over clusters. rows: { cluster, net, days }. */
export function ratioBand(rows, draws = 4000, seed = 20261201) {
  const by = new Map()
  for (const r of rows) {
    const c = by.get(r.cluster) ?? { net: 0, days: 0 }
    c.net += r.net
    c.days += r.days
    by.set(r.cluster, c)
  }
  const g = [...by.values()]
  const days = g.reduce((s, c) => s + c.days, 0)
  const mean = days > 0 ? g.reduce((s, c) => s + c.net, 0) / days : null
  if (g.length < 2 || mean === null) return { clusters: g.length, mean, lo: null, hi: null }
  const rand = rng(seed), out = []
  for (let i = 0; i < draws; i++) {
    let n = 0, d = 0
    for (let j = 0; j < g.length; j++) { const c = g[Math.floor(rand() * g.length)]; n += c.net; d += c.days }
    if (d > 0) out.push(n / d)
  }
  out.sort((a, b) => a - b)
  const q = (p) => out[Math.min(out.length - 1, Math.max(0, Math.floor(p * out.length)))]
  return { clusters: g.length, mean, lo: q(0.05), hi: q(0.95) }
}

/** The fixed decision. `s`: the summary a read produces. Returns { verdict, reasons }. */
export function decide(s, final) {
  const open = final ? 'INCONCLUSIVE' : 'CONTINUE'
  if (s.unresolved > 0 && !s.graceOver) return { verdict: 'WAIT', reasons: [`${s.unresolved} result(s) not known yet`] }
  const gates = [
    [s.units >= 25, `${s.units} units (need 25)`],
    [s.series >= 15, `${s.series} series (need 15)`],
    [s.busyUnits >= 15, `${s.busyUnits} units in the busy slots (need 15)`],
    [s.filledUnits >= 15, `${s.filledUnits} units with a back-model fill (need 15)`],
    [s.coverage >= 0.9, `coverage ${(100 * s.coverage).toFixed(1)}% (need 90%)`],
    [s.badTape <= 0.05, `${(100 * s.badTape).toFixed(1)}% incomplete tapes (at most 5%)`],
    [s.staleExit <= 0.05, `${(100 * s.staleExit).toFixed(1)}% stale exits (at most 5%)`]
  ]
  const unmet = gates.filter(([ok]) => !ok).map(([, why]) => why)
  if (unmet.length) return { verdict: open, reasons: unmet }
  const mean = Math.min(s.back.mean, s.front.mean), lo = Math.min(s.back.lo, s.front.lo)
  if (mean < 0.25) return { verdict: 'FAIL', reasons: [`worse mean $${mean.toFixed(3)} per unit-day is under $0.25`] }
  const deploy = Math.min(s.deploy.back, s.deploy.front)
  const busy = Math.min(s.busy.back, s.busy.front)
  if (lo > 0 && deploy > 0 && busy > 0) return { verdict: 'PASS', reasons: [`worse mean $${mean.toFixed(3)}, worse band low $${lo.toFixed(3)}, deploy cohort $${deploy.toFixed(2)}, busy slots $${busy.toFixed(2)}`] }
  return { verdict: open, reasons: [lo > 0 ? '' : `band low $${lo.toFixed(3)} is not above zero`, deploy > 0 ? '' : `deploy cohort $${deploy.toFixed(2)} is not positive`, busy > 0 ? '' : `busy slots $${busy.toFixed(2)} are not positive`].filter(Boolean) }
}
