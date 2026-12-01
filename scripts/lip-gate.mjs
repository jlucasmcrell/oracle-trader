// Read for docs/PREREGISTERED-lip-rewards.md. READ-ONLY on the recorder's rows; it fetches public Kalshi results.
//
//   node scripts/lip-gate.mjs --health   coverage, counts and tape completeness ONLY. Never loads a price, size or
//                                        result, so it cannot show how the paper trades are doing. Safe any time.
//   node scripts/lip-gate.mjs --check    replays the BURN-IN rows (never graded) and prints whether the accounting
//                                        held, not what it made.
//   node scripts/lip-gate.mjs            the verdict. Refuses before the first read.
import { createReadStream, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { REPO } from './lib/repo-root.mjs'
import { CFG, decide, num, ratioBand, UnitSim } from './lib/lip-model.mjs'

const ROOT = process.env.LIP_DIR || join(REPO, 'data', 'lip-shadow')
const HEALTH = process.argv.includes('--health'), CHECK = process.argv.includes('--check')
const DAY = 864e5, STALE_EXIT_MS = 10 * 60_000, GRACE_MS = 3 * DAY
const MODELS = ['back', 'front']
const iso = (ms) => new Date(ms).toISOString()

async function* rows(file) {
  if (!existsSync(file)) return
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line) continue
    let r
    try { r = JSON.parse(line) } catch { continue }   // a torn last line
    yield r
  }
}
const daily = (dir, name) => existsSync(dir) ? readdirSync(dir).filter((f) => new RegExp(`^${name}-\\d{4}-\\d\\d-\\d\\d\\.jsonl$`).test(f)).sort().map((f) => join(dir, f)) : []

/** Units with their real end, and how far each tape is known to be complete. */
async function loadUnits(dir) {
  const units = new Map(), tape = new Map()
  for await (const r of rows(join(dir, 'units.jsonl'))) {
    if (r.k === 'admit' && !units.has(r.id)) units.set(r.id, { ...r, stop: r.end })
    else if (r.k === 'end' && units.has(r.id)) { const u = units.get(r.id); u.stop = Math.min(u.stop, r.ts) }
  }
  for await (const r of rows(join(dir, 'tape.jsonl'))) {
    const t = tape.get(r.id) ?? { thru: 0, done: false, gap: false }
    if (r.k === 'thru') t.thru = Math.max(t.thru, r.ts)
    else if (r.k === 'done') t.done = true
    else if (r.k === 'gap') t.gap = true
    tape.set(r.id, t)
  }
  return { units: [...units.values()], tape }
}
const tapeOk = (t, stop) => !!t && !t.gap && (t.done || t.thru >= stop)

/** Seconds of [from, to) covered by polls, each worth at most DT_MAX_S, from the poll rows alone. */
async function coverage(dir, from, to) {
  let last = null, covered = 0, polls = 0
  for (const f of daily(dir, 'books')) for await (const r of rows(f)) {
    if (r.k !== 'p' || r.ts < from || r.ts >= to) continue
    if (last !== null) covered += Math.min((r.ts - last) / 1000, CFG.DT_MAX_S)
    last = r.ts
    polls++
  }
  return { polls, share: to > from ? covered / ((to - from) / 1000) : 0 }
}

if (HEALTH) {
  for (const phase of ['burnin', 'run']) {
    const dir = join(ROOT, phase)
    if (!existsSync(dir)) continue
    const { units, tape } = await loadUnits(dir)
    const now = Math.min(Date.now(), phase === 'burnin' ? CFG.START : CFG.LAST)
    const from = phase === 'run' ? CFG.START : Math.min(...units.map((u) => u.admitted))
    if (!units.length) { console.log(`${phase}: no units yet`); continue }
    const c = await coverage(dir, from, now)
    const over = units.filter((u) => u.stop < Date.now() - 5 * 60_000)
    console.log(`${phase}: ${units.length} units in ${new Set(units.map((u) => u.series)).size} series (${units.length - over.length} running), ${c.polls} polls covering ${(100 * c.share).toFixed(1)}% since ${iso(from)}; finished tapes complete ${over.filter((u) => tapeOk(tape.get(u.id), u.stop)).length}/${over.length}, tapes with a gap ${[...tape.values()].filter((t) => t.gap).length}`)
  }
  const hb = join(ROOT, 'heartbeat.json')
  if (existsSync(hb)) { const h = JSON.parse(readFileSync(hb, 'utf8')); console.log(`recorder: ${h.health}, last beat ${h.at}, ${h.active} active, ${h.limited} rate-limited and ${h.failed} failed of ${h.requests} requests`) }
  console.log(`first read ${iso(CFG.READ1 + CFG.READ_DELAY_MS)}, final read ${iso(CFG.LAST + CFG.READ_DELAY_MS)}`)
  process.exit(0)
}

/**
 * Replay every unit admitted before `to` up to min(its own stop, to), in time order. Returns the units with both sims
 * still open, so that settlement can be applied afterwards.
 */
async function replay(dir, to) {
  const { units, tape } = await loadUnits(dir)
  const use = units.filter((u) => u.admitted < to).map((u) => ({ ...u, stop: Math.min(u.stop, to) }))
  for (const u of use) {
    const spec = { n: u.n, target: u.target, df: u.df, pool: u.pool, start: u.start, end: u.pend, feeType: u.feeType, feeMult: u.feeMult, cap: u.cap }
    u.sims = Object.fromEntries(MODELS.map((m) => [m, new UnitSim(spec, m)]))
    u.trades = []
    u.i = 0
    u.ok = tapeOk(tape.get(u.id), u.stop)
  }
  const byTicker = new Map()
  for (const u of use) byTicker.set(u.t, [...(byTicker.get(u.t) ?? []), u])
  const seen = new Set()
  for (const f of daily(dir, 'trades')) for await (const r of rows(f)) {
    if (seen.has(r.id)) continue
    const us = byTicker.get(r.t)
    if (!us) continue
    seen.add(r.id)
    for (const u of us) if (r.ts > u.admitted && r.ts < u.stop) u.trades.push(r)
  }
  for (const u of use) u.trades.sort((a, b) => a.ts - b.ts)
  const tradesUntil = (u, ts) => { for (; u.i < u.trades.length && u.trades[u.i].ts < ts; u.i++) { const x = u.trades[u.i]; for (const m of MODELS) u.sims[m].onTrade(x.ts, x.y, x.q, x.s) } }

  const books = new Map()
  let last = null
  for (const f of daily(dir, 'books')) for await (const r of rows(f)) {
    if (r.k === 'b') { books.set(r.t, { yes: r.y, no: r.n }); continue }
    if (r.k !== 'p') continue
    const dt = last === null ? 0 : (r.ts - last) / 1000
    last = r.ts
    const miss = new Set(r.miss ?? [])
    for (const u of use) {
      if (r.ts <= u.admitted || r.ts >= u.stop || miss.has(u.t)) continue
      const b = books.get(u.t)
      if (!b) continue
      tradesUntil(u, r.ts)
      for (const m of MODELS) u.sims[m].onSample(r.ts, b, u.sims[m].samples ? dt : 0)
    }
  }
  for (const u of use) tradesUntil(u, u.stop)
  return use
}

if (CHECK) {
  const use = await replay(join(ROOT, 'burnin'), CFG.START)
  let bad = 0, samples = 0, counted = 0, prints = 0
  for (const u of use) {
    prints += u.trades.length
    for (const m of MODELS) {
      const s = u.sims[m]
      const fine = Math.abs(s.net()) <= u.n + 1e-6 && s.held() <= CFG.BUDGET + 1e-6 && Math.min(s.pos.yes, s.pos.no) < 1e-6 && s.accrued.strict <= s.accrued.loose + 1e-9
      const out = s.finish(u.stop)
      if (!fine || !['trading', 'rewardStrict', 'rewardLoose', 'fees'].every((k) => Number.isFinite(out[k])) || out.fees < 0) bad++
      if (m === 'back') { samples += out.samples; counted += out.counted }
    }
  }
  console.log(`burn-in replay: ${use.length} units, ${samples} samples (${samples ? (100 * counted / samples).toFixed(1) : 0}% countable), ${prints} prints; accounting checks failed: ${bad}`)
  process.exit(bad ? 1 : 0)
}

// ---- the verdict ----
const now = Date.now()
if (now < CFG.READ1 + CFG.READ_DELAY_MS) {
  console.log(`REFUSING: the first read is ${iso(CFG.READ1 + CFG.READ_DELAY_MS)}. Use --health until then.`)
  process.exit(2)
}
const DIR = join(ROOT, 'run')
const CACHE = join(DIR, 'results.json')
const results = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {}
const live = new Map()

/** The market as it stands now: its real close, and what one YES contract paid once that is final. */
async function market(t) {
  if (results[t]) return results[t]
  if (live.has(t)) return live.get(t)
  const r = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(t)}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  await new Promise((ok) => setTimeout(ok, 350))
  const m = r?.ok ? (await r.json()).market : null
  if (!m) { live.set(t, null); return null }
  const v = m.settlement_value_dollars
  const pay = m.result === 'yes' ? 1 : m.result === 'no' ? 0 : m.status === 'finalized' && v !== undefined && v !== null && v !== '' ? num(v) : null
  const out = { close: Date.parse(m.close_time), open: ['active', 'open', 'inactive'].includes(m.status), pay }
  if (pay !== null) results[t] = out
  live.set(t, out)
  return out
}

async function read(to) {
  const use = await replay(DIR, to)
  const cov = await coverage(DIR, CFG.START, to)
  let unresolved = 0, stale = 0
  const graded = []
  for (const u of use) {
    const held = MODELS.some((m) => Math.abs(u.sims[m].net()) > 1e-6)
    let pay = null
    if (held) {
      const m = await market(u.t)
      if (!m) { unresolved++; pay = undefined } else if (!m.open && m.close <= u.stop) {
        // Closed by the end: the result decides. An unknown one counts as zero only once the grace is over.
        if (m.pay === null) { unresolved++; pay = undefined } else pay = m.pay
      } else if (!(u.stop - u.sims.back.bookAt <= STALE_EXIT_MS)) stale++
    }
    const row = { u, days: (u.stop - u.admitted) / DAY, series: u.series, slot: u.slot }
    for (const m of MODELS) {
      const s = u.sims[m]
      if (pay === undefined) s.book = null   // nothing to sell into: held contracts are worth zero
      row[m] = s.finish(u.stop, pay === undefined ? null : pay)
    }
    graded.push(row)
  }
  writeFileSync(CACHE, JSON.stringify(results))
  const score = (m, reward) => graded.map((g) => ({ cluster: g.series, days: g.days, net: g[m].trading + g[m][reward] }))
  const total = (m, keep) => graded.filter(keep).reduce((a, g) => a + g[m].trading + g[m].rewardStrict, 0)
  const deploy = (m) => total(m, (g) => g.slot <= CFG.DEPLOY), busySlot = (g) => g.slot > CFG.SCORED_SLOTS
  const n = Math.max(1, graded.length)
  return {
    to, graded,
    s: {
      units: graded.length, series: new Set(graded.map((g) => g.series)).size, busyUnits: graded.filter(busySlot).length, filledUnits: graded.filter((g) => g.back.filled > 0).length,
      coverage: cov.share, badTape: graded.filter((g) => !g.u.ok).length / n, staleExit: stale / n, unresolved, graceOver: now >= to + GRACE_MS,
      back: ratioBand(score('back', 'rewardStrict')), front: ratioBand(score('front', 'rewardStrict')),
      deploy: { back: deploy('back'), front: deploy('front') },
      busy: { back: total('back', busySlot), front: total('front', busySlot) }
    },
    loose: { back: ratioBand(score('back', 'rewardLoose')), front: ratioBand(score('front', 'rewardLoose')) }
  }
}

function print(r, d) {
  const f = (x) => (x === null || x === undefined ? 'n/a' : `$${x.toFixed(3)}`)
  const sum = (g) => r.graded.reduce((a, x) => a + g(x), 0)
  console.log(`\nRead to ${iso(r.to)}: ${r.s.units} units, ${r.s.series} series, ${sum((g) => g.days).toFixed(1)} unit-days; coverage ${(100 * r.s.coverage).toFixed(1)}%, incomplete tapes ${(100 * r.s.badTape).toFixed(1)}%, stale exits ${(100 * r.s.staleExit).toFixed(1)}%, unknown results ${r.s.unresolved}`)
  for (const m of MODELS) {
    console.log(`  ${m.padEnd(5)} net per unit-day ${f(r.s[m].mean)} 90% [${f(r.s[m].lo)}, ${f(r.s[m].hi)}]; slots 1-${CFG.DEPLOY} ${f(r.s.deploy[m])} in total, busy slots ${f(r.s.busy[m])}`)
    console.log(`        not scored: rewards ${f(sum((g) => g[m].rewardStrict))}, trading after fees ${f(sum((g) => g[m].trading))} (fees ${f(sum((g) => g[m].fees))}), ${sum((g) => g[m].filled).toFixed(0)} contracts filled on ${r.graded.filter((g) => g[m].filled > 0).length} units; loose scoring ${f(r.loose[m].mean)} [${f(r.loose[m].lo)}, ${f(r.loose[m].hi)}]`)
  }
  console.log(`  ${d.verdict}: ${d.reasons.join('; ')}`)
}

const first = await read(CFG.READ1)
const d1 = decide(first.s, false)
print(first, d1)
let verdict = d1.verdict
// The first decisive read stands; the final read happens only when it did not decide.
if (verdict === 'CONTINUE' && now >= CFG.LAST + CFG.READ_DELAY_MS) {
  const final = await read(CFG.LAST)
  const d2 = decide(final.s, true)
  print(final, d2)
  verdict = d2.verdict
}
console.log(`\nVERDICT: ${verdict}${verdict === 'PASS' ? ' (a small live test may be PROPOSED; this authorises no order)' : ''}`)
