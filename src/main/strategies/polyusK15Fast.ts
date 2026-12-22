/**
 * Instant-reaction paper test for the Polymarket US 15-minute Bitcoin gap. No venue adapter or order interface.
 * See docs/PREREGISTERED-polyus-k15-fast.md.
 *
 * The 60-day shadow looks for a gap once every 2 seconds, so most gaps are old when it sees them. This one looks
 * every 20 ms, records each gap the moment it opens, then every Polymarket US book update for the next 1.5 seconds
 * (and the first one after that, which proves the feed was alive) and both venues' prices 10 and 30 seconds later. Fills and scores are computed offline by
 * scripts/polyus-k15-fast-gate.mjs, so no delay or threshold is baked in here beyond the entry rule.
 */
import { appendFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { K15KalshiTop } from './polyusK15'
import type { K15Clock } from './polyusK15Clock'
import { k15Depth, k15Paired, k15PaperSignal, k15Size, type K15MarketData } from './polyusK15Execution'

export const FAST_START = Date.parse('2026-12-23T05:00:00Z')
export const FAST_END = FAST_START + 28 * 86_400_000
export const FAST_POLL_MS = 20
const WATCH_MS = 1500, CLOSE_MS = 30_000, MARKS = [10_000, 30_000], REARM_MS = 10_000, MAX_PER_SIDE = 12, MAX_FRAMES = 200, MAX_AGE = 500
type Book = NonNullable<ReturnType<typeof k15Depth>>
type Side = 'YES' | 'NO'
interface Gap { n: number; open: boolean; last: number; closedAt: number | null }
interface Watch { slug: string; side: Side; at: number; mono: number; limit: number; end: number; frames: number; bad: boolean }

export class K15Fast {
  private book?: Book
  private slug = ''
  private exchange = 0
  private kalshi: () => K15KalshiTop | null = () => null
  private pairedMinute = false
  private gaps = new Map<string, Gap>()
  private watches = new Set<Watch>()
  private outcomes = new Set<string>()
  private minute = -1
  private lastDepthAt: number | null = null
  private lastPairedAt: number | null = null
  private lastAttemptAt: number | null = null
  private writes = Promise.resolve()

  constructor(private path: string, private log: (s: string) => void, private clock: Pick<K15Clock, 'estimate'>,
    private elapsed: () => number = () => performance.now(),
    private later: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms).unref() },
    private wall: () => number = Date.now) {}

  /** Resolves when every row so far is on disk. */
  flush(): Promise<void> { return this.writes }

  private save(row: Record<string, unknown>): void {
    const line = JSON.stringify(row) + '\n'
    this.writes = this.writes.then(() => appendFile(this.path, line)).catch(e => {
      this.log('[k15-fast] append failed ' + String(e).slice(0, 120))
    })
  }

  /** The feed dropped, errored or lost its clock: what the book did next is unknown for every gap being watched. */
  reset(): void {
    this.book = undefined
    this.exchange = 0
    const mono = this.elapsed()
    for (const w of [...this.watches]) this.note(w, mono)
  }

  /** One row per book update while a gap is being watched. An unusable update is written once as invalid. */
  private note(w: Watch, mono: number, received?: number): void {
    const dt = Math.round((mono - w.mono) * 10) / 10
    // The first update after the watch closes it: until then nothing changed, which is itself the answer.
    if (dt > WATCH_MS) this.watches.delete(w)
    const b = this.book
    if (!b || received === undefined) {
      if (!w.bad) this.save({ event: 'frame', at: w.at, slug: w.slug, side: w.side, dt, invalid: true })
      w.bad = true
      return
    }
    w.bad = false
    this.save({ event: 'frame', at: w.at, slug: w.slug, side: w.side, dt, received, exchange: b.exchange, bid: b.bid, ask: b.ask,
      size: k15Size(b, w.side, w.limit) })
    if (++w.frames >= MAX_FRAMES) this.watches.delete(w)
  }

  /** Every full-depth Polymarket US frame. */
  frame(m: K15MarketData, at: number): void {
    const slug = m.marketSlug
    if (!slug?.startsWith('cpc-btc-updown-15m-')) return
    if (m.state === 'MARKET_STATE_EXPIRED' || m.state === 'MARKET_STATE_TERMINATED') {
      const value = m.stats?.settlementPx?.value
      if (value && /^[01](\.0+)?$/.test(value) && !this.outcomes.has(slug)) {
        this.outcomes.add(slug)
        this.save({ event: 'outcome', slug, at, result: Number(value) })
      }
    }
    if (slug !== this.slug) return
    const mono = this.elapsed()
    const book = k15Depth(m, at, mono, this.clock.estimate(at, mono))
    this.book = book && book.exchange >= this.exchange ? book : undefined
    if (this.book) { this.exchange = this.book.exchange; this.lastDepthAt = at }
    for (const w of [...this.watches]) if (w.slug === slug) this.note(w, mono, at)
  }

  /** Every FAST_POLL_MS: is there a gap right now? `slug` is the current window's market. Kalshi is read only when the US book is fresh. */
  poll(now: number, slug: string, kalshi: () => K15KalshiTop | null): void {
    if (now >= FAST_END) return
    const mono = this.elapsed()
    this.kalshi = kalshi
    if (slug !== this.slug) {
      this.slug = slug
      this.book = undefined
      this.exchange = 0
      this.gaps.clear()
    }
    if (this.book && !this.clock.estimate(now, mono)) this.reset()
    for (const w of [...this.watches]) if (mono - w.mono > CLOSE_MS) this.watches.delete(w)
    const book = this.book
    const k = book && mono >= book.mono && mono - book.mono <= MAX_AGE ? kalshi() : null
    const paired = !!(book && k && k15Paired(now, k, book))
    if (paired) { this.lastPairedAt = now; this.pairedMinute = true }
    const minute = Math.floor(now / 60_000)
    if (minute !== this.minute) {
      const first = this.minute < 0, was = this.pairedMinute
      this.minute = minute
      this.pairedMinute = false
      const file = join(dirname(this.path), 'polyus-k15-fast-health.json')
      const health = JSON.stringify({ at: now, lastDepthAt: this.lastDepthAt, lastPairedAt: this.lastPairedAt, lastAttemptAt: this.lastAttemptAt })
      this.writes = this.writes.then(async () => {
        await writeFile(file + '.tmp', health)
        await rename(file + '.tmp', file)
      }).catch(e => this.log('[k15-fast] heartbeat failed ' + String(e).slice(0, 120)))
      // Whether the two books were ever paired during the minute that just ended.
      if (now >= FAST_START && !first) this.save({ event: 'health', at: now, paired: was })
    }
    if (!paired || !book || !k) return
    for (const side of ['YES', 'NO'] as const) {
      const key = slug + ':' + side
      let gap = this.gaps.get(key)
      if (!gap) this.gaps.set(key, gap = { n: 0, open: false, last: 0, closedAt: null })
      const signal = k15PaperSignal(now, k, book, side)
      if (!signal) { gap.open = false; gap.closedAt = now; continue }
      // One attempt per opening. A gap that reopens inside the pause is used up, so no attempt is ever late.
      if (gap.open) continue
      gap.open = true
      if (gap.n >= MAX_PER_SIDE || (gap.n > 0 && now - gap.last < REARM_MS)) continue
      gap.n++
      gap.last = now
      this.lastAttemptAt = now
      this.save({ event: 'attempt', slug, n: gap.n, sinceClosed: gap.closedAt === null ? null : now - gap.closedAt, ...signal })
      const w: Watch = { slug, side, at: now, mono, limit: signal.limit, end: k.end, frames: 0, bad: false }
      this.watches.add(w)
      for (const h of MARKS) this.later(() => this.mark(w, h), h)
    }
  }

  /** Both venues' top of book some seconds after an attempt; null where there is no fresh quote. */
  private mark(w: Watch, h: number): void {
    const now = this.wall(), b = this.book
    let k: K15KalshiTop | null = null
    try { k = this.kalshi() } catch { k = null }
    const us = b && this.slug === w.slug && now - b.at <= 2_000 ? { bid: b.bid, ask: b.ask, age: now - b.at } : null
    const kalshi = k && k.end === w.end && k.at !== undefined && now - k.at <= 5_000 && k.bid > 0 && k.bid < k.ask && k.ask < 1
      ? { bid: k.bid, ask: k.ask, age: now - k.at } : null
    this.save({ event: 'mark', at: w.at, slug: w.slug, side: w.side, h, recorded: now, us, k: kalshi })
  }
}
