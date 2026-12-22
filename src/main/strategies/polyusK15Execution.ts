/**
 * Prospective BTC execution shadow. No venue adapter or order interface.
 * See docs/PREREGISTERED-polyus-k15-execution.md.
 */
import { appendFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { K15KalshiTop } from './polyusK15'
import { K15Clock, type K15ClockEstimate } from './polyusK15Clock'

export const K15_START = Date.parse('2026-12-21T05:00:00Z')
export const K15_WARMUP = K15_START - 86_400_000
export const K15_END = Date.parse('2027-02-19T05:00:00Z')
const DELAYS = [100, 250, 500] as const
const MAX_AGE = 500
type Side = 'YES' | 'NO'
interface Level { px: { value: string }; qty: string }
export interface K15MarketData {
  marketSlug: string
  state?: string
  transactTime?: string
  bids?: Level[]
  offers?: Level[]
  stats?: { settlementPx?: { value?: string }; settlementSetTime?: string }
}
interface Depth {
  at: number
  mono: number
  clock: K15ClockEstimate
  exchange: number
  bid: number
  ask: number
  bids: Level[]
  offers: Level[]
}

// The retail full-book channel sends complete top levels, not incremental deltas.
// A one-sided, stale, malformed or halted replacement invalidates the prior snapshot.
export function k15Depth(m: K15MarketData, at: number, mono: number, clock?: K15ClockEstimate): Depth | undefined {
  const exchange = Date.parse(m.transactTime ?? '')
  if (!clock || m.state !== 'MARKET_STATE_OPEN') return
  const lag = at + clock.offsetMs - exchange
  if (!(lag - clock.uncertaintyMs >= -100 && lag + clock.uncertaintyMs <= 1000)) return
  const { bids, offers } = m
  if (!Array.isArray(bids) || !Array.isArray(offers)) return
  const bid = Number(bids[0]?.px?.value), ask = Number(offers[0]?.px?.value)
  if (!(bid > 0 && bid < ask && ask < 1 && Number(bids[0]?.qty) > 0 && Number(offers[0]?.qty) > 0)) return
  return { at, mono, clock, exchange, bid, ask, bids, offers }
}

// Depth is denominated in YES prices. Aggregate fractional levels without claiming
// price improvement. Incomplete depth is unknown, never a zero-return partial fill.
export function k15Size(book: Depth, side: Side, limit: number): number | null {
  let available = 0, previous = 0
  for (const l of side === 'YES' ? book.offers : book.bids) {
    const price = side === 'YES' ? Number(l?.px?.value) : 1 - Number(l?.px?.value)
    const qty = Number(l?.qty)
    if (!(price > previous && price < 1 && qty > 0 && Number.isFinite(qty))) return null
    if (price > limit + 1e-9) break
    available += qty
    previous = price
  }
  return available
}

function pairedAt(now: number, k: K15KalshiTop, book: Depth) {
  return k.end === now - now % 900_000 + 900_000 && k.end - now >= 60_000 &&
    k.ticker.startsWith('KXBTC15M-') && k.bid > 0 && k.bid < k.ask && k.ask < 1 &&
    k.at !== undefined && k.at <= now && now - k.at <= MAX_AGE &&
    book.at <= now && now - book.at <= MAX_AGE
}

/** Both books fresh, same window, a minute or more to go. Shared with the instant-reaction test. */
export const k15Paired = pairedAt

export function k15PaperSignal(now: number, k: K15KalshiTop, book: Depth, side: Side) {
  if (!pairedAt(now, k, book)) return
  const mid = (k.bid + k.ask) / 2
  const limit = Number((side === 'YES' ? book.ask : 1 - book.bid).toFixed(6))
  const rawFee = 9.5 * limit * (1 - limit)
  const fee = rawFee % 2 === .5 ? Math.floor(rawFee) : Math.round(rawFee)
  const net = 100 * ((side === 'YES' ? mid : 1 - mid) - limit) - fee
  if (limit <= 0.02 || limit >= 0.98 || net < 4 - 1e-9) return
  return { side, limit, fee, net, k, at: now, us: { at: book.at, exchange: book.exchange, clock: book.clock, bid: book.bid, ask: book.ask,
    size: k15Size(book, side, limit) } }
}

type Detection = NonNullable<ReturnType<typeof k15PaperSignal>>
interface Pending {
  signal: Detection
  mono: number
  delay: number
  slug: string
  book?: Depth
  invalid?: boolean
}

export class K15Execution {
  private books = new Map<string, Depth>()
  private seen = new Set<string>()
  private pending = new Set<Pending>()
  private outcomes = new Set<string>()
  private observed = ''
  private heartbeat = -1
  private writes = Promise.resolve()
  private lastExchange = new Map<string, number>()
  private lastDepthAt: number | null = null
  private lastPairedAt: number | null = null

  constructor(private path: string, private log: (s: string) => void,
    private clock: Pick<K15Clock, 'tick' | 'estimate'> = new K15Clock(),
    private elapsed: () => number = () => performance.now()) {}

  private save(row: Record<string, unknown>): void {
    const line = JSON.stringify(row) + '\n'
    this.writes = this.writes.then(() => appendFile(this.path, line)).catch(e => {
      this.log('[k15-execution] append failed ' + String(e).slice(0, 120))
    })
  }

  reset(): void {
    this.books.clear()
    this.lastExchange.clear()
    for (const p of this.pending) p.invalid = true
  }

  frame(m: K15MarketData, at: number): void {
    const slug = m.marketSlug
    if (!slug?.startsWith('cpc-btc-updown-15m-')) return
    const mono = this.elapsed(), clock = this.clock.estimate(at, mono)
    if (at >= K15_START && (m.state === 'MARKET_STATE_EXPIRED' || m.state === 'MARKET_STATE_TERMINATED')) {
      const value = m.stats?.settlementPx?.value, settled = Date.parse(m.stats?.settlementSetTime ?? '')
      if (value && /^[01](\.0+)?$/.test(value) && Number.isFinite(settled) && !this.outcomes.has(slug)) {
        this.outcomes.add(slug)
        this.save({ event: 'outcome', slug, at, settled, clock, result: Number(value) })
      }
    }
    const book = k15Depth(m, at, mono, clock)
    if (book && book.exchange >= (this.lastExchange.get(slug) ?? 0)) {
      this.books.set(slug, book)
      this.lastExchange.set(slug, book.exchange)
      this.lastDepthAt = at
    } else {
      this.books.delete(slug)
    }
    // If the timer runs late, a frame received after its deadline must not change that sample.
    for (const p of this.pending) {
      if (p.slug !== slug || mono > p.mono + p.delay) continue
      p.book = this.books.get(slug)
      if (!p.book) p.invalid = true
    }
  }

  tick(now: number, slug: string, k: K15KalshiTop | null): void {
    if (now < K15_WARMUP || now >= K15_END) return
    this.clock.tick()
    const mono = this.elapsed(), clock = this.clock.estimate(now, mono)
    if (!clock) this.reset()
    for (const [s, b] of this.books) if (now - b.at > 5_000) this.books.delete(s)
    const book = this.books.get(slug)
    const paired = !!(book && k && mono >= book.mono && mono - book.mono <= MAX_AGE && pairedAt(now, k, book))
    const minute = Math.floor(now / 60_000)
    if (paired) this.lastPairedAt = now
    if (this.heartbeat !== minute || (paired && this.observed !== slug)) {
      this.heartbeat = minute
      if (paired) this.observed = slug
      const file = join(dirname(this.path), 'polyus-k15-execution-health.json')
      const health = JSON.stringify({ at: now, phase: now < K15_START ? 'warmup' : 'collecting',
        lastDepthAt: this.lastDepthAt, lastPairedAt: this.lastPairedAt, clock: clock ?? null })
      this.writes = this.writes.then(async () => {
        await writeFile(file + '.tmp', health)
        await rename(file + '.tmp', file)
      }).catch(e => this.log('[k15-execution] heartbeat failed ' + String(e).slice(0, 120)))
      if (now >= K15_START) this.save({ event: 'health', at: now, slug, paired, depth: !!book, kalshi: !!k })
    }
    if (now < K15_START || !paired || !book || !k) return
    for (const side of ['YES', 'NO'] as const) {
      const key = slug + ':' + side
      if (this.seen.has(key)) continue
      const signal = k15PaperSignal(now, k, book, side)
      if (!signal) continue
      this.seen.add(key)
      this.save({ event: 'attempt', slug, ...signal })
      for (const delay of DELAYS) {
        const pending = { slug, signal, delay, book, mono }
        this.pending.add(pending)
        setTimeout(() => this.sample(pending, Date.now()), delay + 1).unref()
      }
    }
  }

  private sample(p: Pending, now: number): void {
    this.pending.delete(p)
    const { signal, delay, book, slug } = p
    const due = p.mono + delay
    const timerMs = this.elapsed() - p.mono
    const ageMs = book ? due - book.mono : null
    // Deadline is fixed at detection. No fresh frame is required if the original
    // depth is still current. Include timestamps for offline validation.
    const valid = !p.invalid && book && ageMs !== null && ageMs >= 0 && ageMs <= MAX_AGE &&
      timerMs >= delay && timerMs <= delay + 100 && Math.abs((now - signal.at) - timerMs) <= 20
    const size = valid ? k15Size(book, signal.side, signal.limit) : null
    this.save({ event: 'sample', at: signal.at, slug, side: signal.side, delay, recorded: now,
      received: book?.at, exchange: book?.exchange, clock: book?.clock, timerMs, ageMs, bid: book?.bid, ask: book?.ask, size })
  }
}
