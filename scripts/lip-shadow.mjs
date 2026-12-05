// Kalshi liquidity rewards at a $25 size: a BOOK AND TAPE RECORDER. PUBLIC DATA ONLY; places nothing; reads no key.
// (docs/PREREGISTERED-lip-rewards.md). It only issues GET requests to the public market-data API.
//
// It keeps a panel of up to 40 markets that have a running reward programme, and records each one's book every 4-6 s
// and its whole trade tape. The paper trading, fills, fees and rewards are replayed offline by scripts/lip-gate.mjs,
// so nothing here can see, or react to, how the paper trades are doing.
//
// Output, in data/lip-shadow/burnin before 2026-12-02T00:00Z and data/lip-shadow/run after it:
//   units.jsonl               {k:'admit'|'end', ...} one row per unit, and one when it ends early
//   books-YYYY-MM-DD.jsonl    {k:'b', ts, t, y, n} a changed book; {k:'p', ts, miss} every poll (miss: no book)
//   trades-YYYY-MM-DD.jsonl   {t, id, ts, y, q, s} one print (file day = the UTC day it was fetched)
//   tape.jsonl                {k:'thru'|'done'|'gap', id, ts} how far each unit's tape is known to be complete
//   state.json                open units, so a restart carries on and backfills the tape
// data/lip-shadow/heartbeat.json and recorder.log cover both phases. The recorder stops itself after the final window.
//   node scripts/lip-shadow.mjs          run
//   node scripts/lip-shadow.mjs --once   one screening pass, printed as counts; writes nothing
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPO } from './lib/repo-root.mjs'
import { acquireRecorderLock } from './recorder-lock.mjs'
import { CFG, num, parseSide, plan, screen, trimSide } from './lib/lip-model.mjs'

const K = 'https://api.elections.kalshi.com/trade-api/v2'
const ROOT = process.env.LIP_DIR || join(REPO, 'data', 'lip-shadow')
const ONCE = process.argv.includes('--once')
const MIN = 60_000
const GAP_MS = 350            // at most ~3 requests a second in total, whatever is running
const SELECT_PAUSE_MS = 650  // extra wait after each selection request: about one a second (one 429 at full pace, 12-01)
const SELECT_MS = 60 * MIN, TAPE_MS = 5 * MIN, THRU_MS = 10 * MIN, END_WAIT_MS = 30_000
const H = { 'User-Agent': 'oracle-trader-research/1.0' }

// 'inactive' is a pause, not an end.
const CLOSED = new Set(['closed', 'determined', 'disputed', 'amended', 'finalized', 'settled'])

const phaseAt = (now) => (now < CFG.START ? 'burnin' : 'run')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const iso = (ms) => new Date(ms).toISOString()
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))
const q = encodeURIComponent

if (!ONCE) {
  if (Date.now() > CFG.LAST + 60 * MIN) { console.log('the registered window is over; nothing to record'); process.exit(0) }
  if (!acquireRecorderLock(fileURLToPath(import.meta.url), ROOT)) { console.log('another lip-shadow recorder is running'); process.exit(0) }
}
const log = (s) => { const l = `[${iso(Date.now())}] ${s}`; console.log(l); if (!ONCE) try { appendFileSync(join(ROOT, 'recorder.log'), l + '\n') } catch {} }

// ---- two paced queues, so this can never burst against the live app on the same address ----
// Trades have their own queue (amendment 2026-12-05): until then one queue served everything, and a rate limit on
// the trade endpoint (569 of the first 607) paused the book polls too, for 30 s each - about 6% of the window. The
// tape is fetched from where it left off, so a paused tape loses nothing; a paused poll loses that time for good.
const stats = { requests: 0, limited: 0, limitedBy: {}, failed: 0, polls: 0, books: 0, prints: 0 }
function lane(pauseMs) {
  let tail = Promise.resolve(), pausedUntil = 0
  return function get(path, tries = 3) {
    const run = async () => {
      for (let i = 0; ; i++) {
        const wait = pausedUntil - Date.now()
        if (wait > 0) await sleep(wait)
        const t0 = Date.now()
        try {
          stats.requests++
          const r = await fetch(K + path, { headers: H, signal: AbortSignal.timeout(15_000) })
          if (r.status === 429) {
            const kind = path.startsWith('/series/') ? '/series' : path.split('?')[0]
            stats.limitedBy[kind] = (stats.limitedBy[kind] ?? 0) + 1
            stats.limited++
            pausedUntil = Date.now() + pauseMs
            throw new Error('HTTP 429')
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return await r.json()
        } catch (e) {
          if (i >= tries - 1) { stats.failed++; throw e }
          await sleep(1000 * (i + 1))
        } finally {
          await sleep(Math.max(0, GAP_MS - (Date.now() - t0)))
        }
      }
    }
    const p = tail.then(run, run)
    tail = p.catch(() => {})
    return p
  }
}
const get = lane(15_000)        // books, markets, programmes, series
const getTrades = lane(30_000)  // trade tapes

const bookOf = (fp) => ({ yes: parseSide(fp?.yes_dollars), no: parseSide(fp?.no_dollars) })
/** ticker -> book; a failed chunk is simply missing. */
async function fetchBooks(tickers, tries = 1, pause = 0) {
  const out = new Map()
  for (const c of chunk(tickers, 50)) {
    const d = await get(`/markets/orderbooks?${c.map((t) => `tickers=${q(t)}`).join('&')}`, tries).catch(() => null)
    for (const o of d?.orderbooks ?? []) if (o.orderbook_fp) out.set(o.ticker, bookOf(o.orderbook_fp))
    if (pause) await sleep(pause)
  }
  return out
}

/** Every running liquidity programme, or null when the list could not be read to its end. */
async function programmes(now) {
  const out = []
  let cur = ''
  for (let page = 0; page < 40; page++) {
    const d = await get(`/incentive_programs?status=active&type=liquidity&limit=1000${cur ? `&cursor=${q(cur)}` : ''}`)
    for (const p of d.incentive_programs ?? []) {
      const start = Date.parse(p.start_date), end = Date.parse(p.end_date)
      if (!p.market_ticker || !(start <= now && end > now) || p.incentive_type !== 'liquidity') continue
      out.push({
        id: p.id, t: p.market_ticker, ev: p.event_ticker ?? p.market_ticker, series: p.series_ticker ?? String(p.market_ticker).split('-')[0],
        start, end, pool: num(p.period_reward) / 10_000, target: num(p.target_size_fp),
        df: p.discount_factor_bps === undefined || p.discount_factor_bps === null ? 1 : num(p.discount_factor_bps) / 10_000,
        cap: num(p.max_reward_per_account) / 10_000
      })
    }
    cur = d.next_cursor ?? ''
    if (!cur) return out
    await sleep(SELECT_PAUSE_MS)
  }
  return null
}

/** The fixed screen over every programme, best first. `skip(p)` leaves out markets whose event or programme is in use. */
async function candidates(now, skip) {
  const all = await programmes(now)
  if (!all) throw new Error('programme list did not end')
  const pool = all.filter((p) => !skip(p) && Math.min(p.end, CFG.LAST) - now >= CFG.MIN_LEFT_MS)
  const meta = new Map()
  for (const c of chunk([...new Set(pool.map((p) => p.t))], 50)) {
    const d = await get(`/markets?limit=100&tickers=${c.map(q).join(',')}`).catch(() => null)
    for (const m of d?.markets ?? []) meta.set(m.ticker, m)
    await sleep(SELECT_PAUSE_MS)
  }
  const open = pool.filter((p) => {
    const m = meta.get(p.t)
    return m && ['active', 'open'].includes(m.status) && Date.parse(m.close_time) > now
  })
  const books = await fetchBooks([...new Set(open.map((p) => p.t))], 2, SELECT_PAUSE_MS)
  const out = []
  for (const p of open) {
    const m = meta.get(p.t), book = books.get(p.t)
    if (!book) continue
    const close = Date.parse(m.close_time)
    const s = screen(p, book, num(m.volume_24h_fp), Date.now(), Math.min(close, CFG.LAST))
    if (s) out.push({ ...p, ...s, close, vol24: num(m.volume_24h_fp), title: String(m.title ?? '').slice(0, 100) })
  }
  out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
  return { listed: all.length, considered: pool.length, open: open.length, booked: books.size, out }
}

if (ONCE) {
  const r = await candidates(Date.now(), () => false)
  const top = r.out.slice(0, CFG.UNITS)
  console.log(`programmes ${r.listed}, long enough ${r.considered}, open ${r.open}, books ${r.booked}, pass the screen ${r.out.length} (${new Set(r.out.map((c) => c.ev)).size} events, ${new Set(r.out.map((c) => c.series)).size} series)`)
  for (const v of [1, 50, 100, 250, 500]) {
    const x = r.out.filter((c) => c.vol24 >= v)
    console.log(`  with at least ${v} contracts traded in 24 h: ${x.length} (${new Set(x.map((c) => c.ev)).size} events, ${new Set(x.map((c) => c.series)).size} series)`)
  }
  console.log(`top ${top.length}: contracts a side ${Math.min(...top.map((c) => c.n))}-${Math.max(...top.map((c) => c.n))}; requests ${stats.requests}, rate-limited ${stats.limited}, failed ${stats.failed}`)
  process.exit(0)
}

// ---- state ----
let phase, DIR, units, lastSelect, lastBook
const statePath = () => join(DIR, 'state.json')
const append = (file, row) => appendFileSync(join(DIR, file), JSON.stringify(row) + '\n')
function save() {
  const tmp = statePath() + '.tmp'
  writeFileSync(tmp, JSON.stringify({ at: iso(Date.now()), units: [...units.values()] }))
  // The hourly backup can hold the old file for a moment; every later save tries again.
  for (let i = 0; i < 5; i++) try { return renameSync(tmp, statePath()) } catch (e) { if (i === 4) log(`state not saved: ${e.code ?? e}`) }
}
function enter(next) {
  phase = next
  DIR = join(ROOT, phase)
  mkdirSync(DIR, { recursive: true })
  units = new Map()
  lastBook = new Map()
  lastSelect = 0
  if (existsSync(statePath())) {
    // A torn state file must not silently start a second panel over the first one.
    for (const u of JSON.parse(readFileSync(statePath(), 'utf8')).units) units.set(u.id, u)
  }
  log(`phase ${phase}: ${units.size} open unit(s) carried over`)
}
const active = (now) => [...units.values()].filter((u) => !u.ended && u.end > now)

function endEarly(u, why) {
  if (u.ended) return
  u.ended = Date.now()
  append('units.jsonl', { k: 'end', id: u.id, ts: u.ended, why })
  save()
}

async function select() {
  const mine = units
  const used = () => {
    const a = active(Date.now())
    return { a, ev: new Set(a.map((u) => u.ev)), series: a.reduce((m, u) => m.set(u.series, (m.get(u.series) ?? 0) + 1), new Map()), slots: new Set(a.map((u) => u.slot)) }
  }
  // A market that closed early frees its slot: its status is checked before anything is chosen.
  for (const c of chunk(active(Date.now()).map((u) => u.t), 50)) {
    const d = await get(`/markets?limit=100&tickers=${c.map(q).join(',')}`).catch(() => null)
    if (mine !== units) return
    for (const m of d?.markets ?? []) if (CLOSED.has(m.status)) for (const u of active(Date.now())) if (u.t === m.ticker) endEarly(u, `market ${m.status}`)
  }
  if (used().a.length >= CFG.UNITS) return
  const before = used()
  const r = await candidates(Date.now(), (p) => units.has(p.id) || before.ev.has(p.ev))
  if (mine !== units) return   // the phase changed while this was running
  const now = Date.now()
  const u0 = used()
  let added = 0
  for (const { c, slot } of plan(r.out, u0)) {
    const info = await get(`/series/${q(c.series)}`).catch(() => null)
    if (mine !== units) return
    if (!info?.series) continue   // without its fee schedule a unit cannot be graded
    const u = {
      id: c.id, slot, t: c.t, ev: c.ev, series: c.series, title: c.title, n: c.n, target: c.target, df: c.df, pool: c.pool, cap: c.cap,
      start: c.start, pend: c.end, end: Math.min(c.end, c.close, phase === 'burnin' ? CFG.START : CFG.LAST), close: c.close,
      feeType: info.series.fee_type ?? '', feeMult: info.series.fee_multiplier ?? 1, admitted: Date.now(), tapeFrom: Date.now(), thruLogged: 0,
      est: { score: +c.score.toFixed(4), rewardPerDay: +c.rewardPerDay.toFixed(4), fills: +c.fills.toFixed(2), vol24: c.vol24 }
    }
    // Saved before it is announced: a crash in between leaves a unit that is recorded but never graded, not the reverse.
    units.set(u.id, u)
    save()
    append('units.jsonl', { k: 'admit', ...u })
    added++
  }
  save()
  log(`selection: ${r.listed} programmes, ${r.open} open, ${r.booked} books, ${r.out.length} pass; ${added} admitted, ${active(now).length} active`)
}

async function poll() {
  const mine = units
  const live = active(Date.now())
  if (!live.length) return
  const got = await fetchBooks(live.map((u) => u.t))
  if (mine !== units) return
  const ts = Date.now()
  const file = `books-${iso(ts).slice(0, 10)}.jsonl`
  const rows = [], miss = []
  for (const u of live) {
    const b = got.get(u.t)
    if (!b) { miss.push(u.t); continue }
    const row = { y: trimSide(b.yes, Math.max(u.target, CFG.MAX_N)), n: trimSide(b.no, Math.max(u.target, CFG.MAX_N)) }
    const key = JSON.stringify(row)
    if (lastBook.get(u.t) === key) continue
    lastBook.set(u.t, key)
    rows.push(JSON.stringify({ k: 'b', ts, t: u.t, ...row }))
  }
  rows.push(JSON.stringify({ k: 'p', ts, ...(miss.length ? { miss } : {}) }))
  appendFileSync(join(DIR, file), rows.join('\n') + '\n')
  stats.polls++
  stats.books += rows.length - 1
  if (got.size) lastGoodPoll = ts
}

/** Fetch a unit's prints since the last complete fetch. Returns false when the fetch failed (it is retried). */
async function tape(u) {
  const mine = units
  const from = u.tapeFrom, asked = Date.now()
  const rows = []
  let cur = '', complete = false
  try {
    for (let page = 0; page < 20; page++) {
      const d = await getTrades(`/markets/trades?ticker=${q(u.t)}&limit=1000&min_ts=${Math.floor(from / 1000) - 2}${cur ? `&cursor=${q(cur)}` : ''}`)
      for (const x of d.trades ?? []) {
        const ts = Date.parse(x.created_time)
        if (x.is_block_trade || !(ts > 0)) continue
        rows.push({ t: u.t, id: x.trade_id, ts, y: num(x.yes_price_dollars), q: num(x.count_fp), s: x.taker_outcome_side ?? x.taker_side })
      }
      cur = d.cursor ?? ''
      if (!cur || !(d.trades ?? []).length) { complete = true; break }
    }
  } catch { return false }
  if (mine !== units) return false
  const recent = new Set(u.recent ?? [])
  const fresh = rows.filter((r) => !recent.has(r.id))
  if (fresh.length) appendFileSync(join(DIR, `trades-${iso(asked).slice(0, 10)}.jsonl`), fresh.map((r) => JSON.stringify(r)).join('\n') + '\n')
  stats.prints += fresh.length
  if (!complete) append('tape.jsonl', { k: 'gap', id: u.id, ts: asked })
  // Ask again from a minute before this fetch began, so a print published late is still caught; ids drop repeats.
  u.tapeFrom = Math.max(from, asked - MIN)
  u.recent = rows.filter((r) => r.ts >= u.tapeFrom - 5000).map((r) => r.id)
  if (asked - u.thruLogged >= THRU_MS) { append('tape.jsonl', { k: 'thru', id: u.id, ts: asked - MIN }); u.thruLogged = asked }
  return true
}

let lastGoodPoll = Date.now()
function heartbeat(done = false) {
  const now = Date.now()
  const a = active(now)
  let health = 'ok'
  if (!done && a.length && now - lastGoodPoll > 5 * MIN) health = `no book for ${Math.round((now - lastGoodPoll) / MIN)} min`
  else if (!done && !a.length && now - bootAt > 30 * MIN && now < CFG.LAST - CFG.MIN_LEFT_MS) health = 'no active units'
  writeFileSync(join(ROOT, 'heartbeat.json'), JSON.stringify({ at: iso(now), pid: process.pid, phase, done, health, active: a.length, ...stats }))
}

const bootAt = Date.now()
log('lip-shadow recorder starting (public data only, places nothing)')
enter(phaseAt(Date.now()))

// Selection and tapes run beside the polls; all three share the one paced queue.
let selecting = false, taping = false
async function selection() {
  if (selecting || Date.now() - lastSelect < SELECT_MS || Date.now() > CFG.LAST - CFG.MIN_LEFT_MS) return
  // Burn-in ends at the start; a panel chosen in its last half hour would only be thrown away.
  if (phase === 'burnin' && Date.now() > CFG.START - 30 * MIN) return
  selecting = true
  lastSelect = Date.now()
  try { await select() } catch (e) { log(`selection failed: ${String(e).slice(0, 200)}`); lastSelect = Date.now() - SELECT_MS + 5 * MIN } finally { selecting = false }
}
async function tapes() {
  if (taping) return
  taping = true
  const mine = units
  try {
    for (const u of [...units.values()]) {
      if (mine !== units) break
      if (u.gone) continue
      const endAt = Math.min(u.ended ?? Infinity, u.end)
      const over = Date.now() > endAt + END_WAIT_MS + MIN
      if (!over && Date.now() - (u.lastTape ?? 0) < TAPE_MS) continue
      const ok = await tape(u)
      if (mine !== units) break
      if (ok) u.lastTape = Date.now()
      if (ok && over) { append('tape.jsonl', { k: 'done', id: u.id, ts: endAt }); u.finished = true }
    }
    if (mine === units) {
      // A finished unit leaves the state but its programme must never be admitted twice: its id stays in `gone`.
      for (const u of [...units.values()]) if (u.finished) units.set(u.id, { id: u.id, finished: true, ended: u.ended ?? u.end, end: u.end, t: u.t, gone: true })
      save()
    }
  } catch (e) { log(`tape pass failed: ${String(e).slice(0, 200)}`) } finally { taping = false }
}

let lastNote = Date.now(), lastTapes = 0, lastBeat = 0
for (;;) {
  const t0 = Date.now()
  try {
    if (phaseAt(t0) !== phase) enter(phaseAt(t0))
    void selection()
    if (t0 - lastTapes >= 5000) { lastTapes = t0; void tapes() }
    await poll()
    if (t0 - lastBeat >= MIN) { lastBeat = t0; heartbeat() }
    if (t0 - lastNote >= 30 * MIN) {
      lastNote = t0
      log(`${active(t0).length} active; totals: ${stats.polls} polls, ${stats.books} book rows, ${stats.prints} prints, ${stats.requests} requests, ${stats.limited} rate-limited, ${stats.failed} failed`)
    }
    if (t0 > CFG.LAST + 5 * MIN && ([...units.values()].every((u) => u.gone) || t0 > CFG.LAST + 60 * MIN)) {
      heartbeat(true)
      log('the registered window is over; recorder stopping')
      process.exit(0)
    }
  } catch (e) { log(`cycle failed: ${String(e).slice(0, 200)}`) }
  await sleep(Math.max(500, 4000 + Math.random() * 2000 - (Date.now() - t0)))
}
