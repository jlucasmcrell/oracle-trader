/**
 * One opt-in Polymarket US BTC paper account. Consumes public market observations
 * from the running recorder. No order interface, registration or promotion path.
 */
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PolyDayAccount } from '../../shared/polyPaper'
import { writeFileAtomic } from '../store/json'
import { k15Depth, k15Size, type K15MarketData } from './polyusK15Execution'
import type { K15KalshiTop } from './polyusK15'
import type { K15Clock } from './polyusK15Clock'

const DAY = 86_400_000, WINDOW = 900_000, DELAY = 250, MAX_AGE = 500
const usd = (n: number) => Math.round(n * 1e6) / 1e6
type Book = NonNullable<ReturnType<typeof k15Depth>>
type Attempt = {
  slug: string; side: 'YES' | 'NO'; at: number; end: number; limit: number; fee: number
  status: 'pending' | 'miss' | 'unknown' | 'fill' | 'unfunded'
  sampledAt?: number; available?: number; reason?: string
  result?: 0 | 1; settledAt?: number; creditedAt?: number
  kalshiBid: number; kalshiAsk: number; kalshiAt: number; quoteAt: number; exchangeAt: number
}
type DayState = {
  version: 1; started: number; stopAt: number; startingCash: number; cash: number
  ticks: number; paired: number; windows: string[]
  lastTick: number | null; lastDepth: number | null; lastPair: number | null
  attempts: Attempt[]
}
type Sample = { order: Attempt; mono: number; book?: Book; invalid?: boolean }
type Market = K15MarketData & { stats?: { closeSetTime?: string } }

// Read the last durable snapshot even after the recorder has stopped. Never load
// a second simulator, mutate pending samples or expose the longer study's tape.
export async function readPolyDayAccount(dir: string): Promise<PolyDayAccount | null> {
  let s: DayState
  try {
    s = JSON.parse(await readFile(join(dir, 'polyus-btc-day.json'), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw Error('Cannot read the Bitcoin paper account')
  }
  const { started, stopAt, startingCash, cash, lastTick, lastDepth, lastPair, paired } = s
  if (s.version !== 1 || !Number.isSafeInteger(started) || stopAt !== started + DAY ||
      !Number.isFinite(startingCash) || startingCash <= 0 || !Number.isFinite(cash) || cash < 0 ||
      !Number.isSafeInteger(paired) || paired < 0 || !Array.isArray(s.windows) || !Array.isArray(s.attempts) ||
      ![lastTick, lastDepth, lastPair].every(t => t === null || Number.isSafeInteger(t))) {
    throw Error('Invalid Bitcoin paper account')
  }
  const open = s.attempts.filter(a => a.status === 'fill' && a.result === undefined)
  const openCost = usd(open.reduce((sum, a) => sum + a.limit + a.fee, 0))
  if (!Number.isFinite(openCost) || openCost < 0) throw Error('Invalid open cost')
  return { started, stopAt, startingCash, cash, open: open.length, openCost,
    lastTick, lastDepth, lastPair, paired, windows: s.windows.length }
}

export function startDay(started: number, cash: number): DayState {
  if (!Number.isSafeInteger(started) || !Number.isFinite(cash) || cash <= 0) throw Error('Invalid paper baseline')
  return { version: 1, started, stopAt: started + DAY, startingCash: cash, cash, ticks: 0,
    paired: 0, lastTick: null, lastDepth: null, lastPair: null, windows: [], attempts: [] }
}

export class PolyUsDay {
  private book?: Book
  private slug = ''
  private exchange = 0
  private pending = new Set<Sample>()
  private lastSave = 0
  private blocked = false
  private readonly state: DayState
  private readonly seen = new Set<string>()
  get stopAt() { return this.state.stopAt }

  static load(file: string, clock: Pick<K15Clock, 'estimate'>, log: (s: string) => void) {
    if (!existsSync(file)) return
    try {
      const s: DayState = JSON.parse(readFileSync(file, 'utf8'))
      if (Date.now() >= s.stopAt + 3600_000) return
      return new PolyUsDay(s, clock, data => writeFileAtomic(file, JSON.stringify(data)), log)
    } catch {
      log('[polyus-day] Invalid paper account. Left file unchanged.')
    }
  }

  constructor(state: DayState, private clock: Pick<K15Clock, 'estimate'>,
    private persist: (s: DayState) => void, private log: (s: string) => void,
    private elapsed: () => number = () => performance.now()) {
    if (state.version !== 1 || !Number.isSafeInteger(state.started) || state.stopAt !== state.started + DAY ||
        !(state.startingCash > 0 && Number.isFinite(state.startingCash)) || !Array.isArray(state.windows) ||
        !Array.isArray(state.attempts)) throw Error('Invalid paper state')
    this.state = state
    let balance = state.startingCash, recovered = false
    for (const a of state.attempts) {
      const id = a.slug + ':' + a.side
      if (this.seen.has(id) || a.at < state.started || a.at >= state.stopAt || a.end > state.stopAt ||
          !/^cpc-btc-updown-15m-\d{4}-\d\d-\d\d-\d{4}z$/.test(a.slug) ||
          a.end !== a.at - a.at % WINDOW + WINDOW) throw Error('Invalid attempt')
      this.seen.add(id)
      if (a.status === 'fill') {
        const win = a.result === (a.side === 'YES' ? 1 : 0)
        balance = usd(balance - a.limit - a.fee + (win ? 1 : 0))
      }
      if (a.status === 'pending') {
        a.status = 'unknown'
        a.reason = 'interrupted before sampling'
        recovered = true
      }
    }
    if (balance !== state.cash || balance < 0) throw Error('Paper balance mismatch')
    if (recovered) this.save(Date.now())
  }

  private save(now: number) {
    try {
      this.persist(this.state)
      this.lastSave = now
      this.blocked = false
    } catch {
      if (!this.blocked) this.log('[polyus-day] Save failed. Paper entries paused.')
      this.blocked = true
    }
  }

  reset() {
    this.book = undefined
    this.exchange = 0
    for (const sample of this.pending) sample.invalid = true
  }

  finish(now: number) {
    this.reset()
    if (this.state.lastTick !== null && (this.state.lastTick > this.lastSave || this.blocked)) this.save(now)
  }

  // An order can settle after admission has closed. Only resubscribe unexpired
  // settlement observations after a connection interruption.
  awaiting(now: number) {
    return new Set(this.state.attempts.filter(a => a.status === 'fill' && a.result === undefined &&
      a.end <= now && now <= a.end + 3600_000).map(a => a.slug))
  }

  frame(m: Market, now: number) {
    const s = this.state
    if (now < s.started || now >= s.stopAt + 3600_000) return
    if (now >= s.stopAt && m.state === 'MARKET_STATE_OPEN') return
    const mono = this.elapsed(), clock = this.clock.estimate(now, mono)
    if (m.state === 'MARKET_STATE_EXPIRED' || m.state === 'MARKET_STATE_TERMINATED') {
      const px = m.stats?.settlementPx?.value
      const settled = Date.parse(m.stats?.settlementSetTime ?? '')
      const close = m.stats?.closeSetTime
      if (clock && px && /^[01](\.0+)?$/.test(px) && settled <= now + clock.offsetMs + clock.uncertaintyMs + 100) {
        let changed = false
        for (const a of s.attempts) {
          if (a.status !== 'fill' || a.slug !== m.marketSlug || a.result !== undefined ||
              settled < a.end || settled > a.end + 3600_000 ||
              (close !== undefined && !(Math.abs(Date.parse(close) - a.end) <= 5000))) continue
          a.result = Number(px) as 0 | 1
          a.settledAt = settled
          a.creditedAt = now
          if (a.result === (a.side === 'YES' ? 1 : 0)) s.cash = usd(s.cash + 1)
          changed = true
        }
        if (changed) this.save(now)
      }
    }
    if (m.marketSlug !== this.slug || now >= s.stopAt) return
    const b = k15Depth(m, now, mono, clock)
    this.book = b && b.exchange >= this.exchange ? b : undefined
    if (this.book) { this.exchange = this.book.exchange; s.lastDepth = now }
    for (const p of this.pending) {
      if (p.order.slug !== m.marketSlug || mono > p.mono + DELAY) continue
      p.book = this.book
      if (!p.book) p.invalid = true
    }
  }

  tick(now: number, slug: string, k: K15KalshiTop | null) {
    const s = this.state
    if (now < s.started || now >= s.stopAt) return
    if (slug !== this.slug) { this.reset(); this.slug = slug }
    const mono = this.elapsed()
    if (!this.clock.estimate(now, mono)) this.reset()
    s.ticks++
    s.lastTick = now
    const b = this.book, end = now - now % WINDOW + WINDOW
    const eligible = !this.blocked && end <= s.stopAt && end - now >= 60_000 && k && k.end === end &&
      k.ticker.startsWith('KXBTC15M-') && k.bid > 0 && k.ask > k.bid && k.ask < 1 &&
      k.at !== undefined && k.at <= now && now - k.at <= MAX_AGE && b && mono >= b.mono &&
      mono - b.mono <= MAX_AGE && b.at <= now && now - b.at <= MAX_AGE
    if (eligible && k && b) {
      s.lastPair = now
      s.paired++
      if (s.windows.at(-1) !== slug && !s.windows.includes(slug)) { s.windows.push(slug); this.save(now) }
      const mid = (k.bid + k.ask) / 2
      for (const side of ['YES', 'NO'] as const) {
        const key = slug + ':' + side
        if (this.blocked || this.seen.has(key)) continue
        const limit = usd(side === 'YES' ? b.ask : 1 - b.bid)
        const fee = Math.round(6.95 * limit * (1 - limit)) / 100
        if (limit <= .02 || limit >= .98 || (side === 'YES' ? mid : 1 - mid) - limit - fee < .04 - 1e-9) continue
        const a: Attempt = { slug, side, at: now, end, limit, fee, status: 'pending',
          kalshiBid: k.bid, kalshiAsk: k.ask, kalshiAt: k.at!, quoteAt: b.at, exchangeAt: b.exchange }
        this.seen.add(key)
        s.attempts.push(a)
        if (s.cash < usd(limit + fee)) a.status = 'unfunded'
        this.save(now)
        if (a.status === 'unfunded') continue
        const p: Sample = { order: a, mono, book: b, invalid: this.blocked }
        this.pending.add(p)
        setTimeout(() => this.sample(p, Date.now()), Math.max(1, DELAY + 1 - (this.elapsed() - mono))).unref()
      }
    }
    if (now - this.lastSave >= 30_000) this.save(now)
  }

  private sample(p: Sample, now: number) {
    if (!this.pending.delete(p)) return
    const a = p.order, s = this.state, b = p.book, timer = this.elapsed() - p.mono
    const age = b ? p.mono + DELAY - b.mono : Infinity
    const valid = !p.invalid && now < s.stopAt && timer >= DELAY && timer <= DELAY + 100 &&
      Math.abs(now - a.at - timer) <= 20 && age >= 0 && age <= MAX_AGE
    const size = valid && b ? k15Size(b, a.side, a.limit) : null
    a.sampledAt = now
    if (size !== null && Number.isFinite(size)) a.available = size
    if (a.available === undefined || (a.available > 0 && a.available < 1)) {
      a.status = 'unknown'
      a.reason = !valid ? 'timing or feed gap' : 'incomplete depth'
    } else if (!a.available) a.status = 'miss'
    else if (s.cash < usd(a.limit + a.fee)) a.status = 'unfunded'
    else { a.status = 'fill'; s.cash = usd(s.cash - a.limit - a.fee) }
    this.save(now)
  }
}
