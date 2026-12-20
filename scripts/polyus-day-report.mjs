// Standalone 24-hour paper wallet only. Never read the longer execution study.
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'

const DAY = 86_400_000, UNIT = 1_000_000, WINDOW = 900_000
const money = n => (n < 0 ? '-$' : '$') + (Math.abs(n) / UNIT).toFixed(6)
const stamp = n => Number.isSafeInteger(n) && n > 0 && n < 8640000000000000
const iso = n => stamp(n) ? new Date(n).toISOString() : 'missing'
const count = n => Number.isSafeInteger(n) && n >= 0
function requireValid(ok, message) {
  if (!ok) throw new Error(message)
}
function micros(n) {
  requireValid(Number.isFinite(n) && Number.isSafeInteger(Math.round(n * UNIT)) &&
    Math.abs(n * UNIT - Math.round(n * UNIT)) < 1e-6, 'Invalid USD amount')
  return Math.round(n * UNIT)
}

function btcSlug(end) {
  const start = iso(end - WINDOW)
  return 'cpc-btc-updown-15m-' + start.slice(0, 10) + '-' + start.slice(11, 16).replace(':', '') + 'z'
}

// Optional, post-cutoff public book receipts. They never change the simulated wallet.
function receipts(path, state, now, issues) {
  const bySlug = new Map()
  if (path === undefined) return bySlug
  let f
  try { f = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error('Finals file is missing or unreadable') }
  requireValid(f?.version === 1 && f.started === state.started && f.stopAt === state.stopAt &&
    stamp(f.checkedAt) && f.checkedAt >= state.stopAt && f.checkedAt <= now &&
    Array.isArray(f.results) && Array.isArray(f.pending), 'Invalid or mismatched post-deadline check')
  const fills = new Map(state.attempts.filter(a => a.status === 'fill').map(a => [a.slug, a.end]))
  const pending = new Set(f.pending)
  requireValid(pending.size === f.pending.length && f.pending.every(slug => fills.has(slug)), 'Invalid pending list')
  for (const b of f.results) {
    requireValid(b?.source === 'book' && !bySlug.has(b.slug) && !pending.has(b.slug) &&
      [0, 1].includes(b.result) && stamp(b.end) && fills.get(b.slug) === b.end &&
      stamp(b.settled) && b.settled >= b.end && b.settled <= Math.min(b.end + 3600_000, now + 3000) &&
      (b.close === null || (stamp(b.close) && Math.abs(b.close - b.end) <= 5000)),
    'Invalid or duplicate book settlement')
    bySlug.set(b.slug, b.result)
  }
  if (f.error !== undefined) issues.add('The public book lookup reported an error')
  return bySlug
}

function replay(state, now, issues, finals) {
  requireValid(Array.isArray(state.attempts), 'Missing attempt ledger')
  const confirmed = receipts(finals, state, now, issues)
  const seen = new Set(), results = new Map(), events = []
  const counts = { fill: 0, miss: 0, unknown: 0, pending: 0, unfunded: 0 }
  const table = []
  let won = 0, lost = 0, unsettled = 0, late = 0, fees = 0, premiums = 0, openCost = 0, realized = 0
  let supplemented = 0, externalPayout = 0
  const ordered = [...state.attempts].sort((a, b) => a.at - b.at)
  for (const a of ordered) {
    requireValid(typeof a.slug === 'string' && /^[a-z0-9-]+$/i.test(a.slug) && ['YES', 'NO'].includes(a.side) &&
      Object.hasOwn(counts, a.status), 'Invalid market, direction or status')
    const key = a.slug + ':' + a.side
    requireValid(!seen.has(key), 'Repeated side in the same market')
    seen.add(key)
    requireValid(stamp(a.at) && a.at >= state.started && a.at < state.stopAt &&
      stamp(a.end) && a.end <= state.stopAt && a.end - a.at >= 60_000 &&
      a.end === a.at - a.at % WINDOW + WINDOW && a.slug === btcSlug(a.end), 'Attempt outside the allowed window')
    if (!state.windows?.includes(a.slug)) issues.add('Attempt has no corresponding paired window')
    const price = micros(a.limit), fee = micros(a.fee)
    requireValid(price > 20_000 && price < 980_000 &&
      fee === Math.round(6.95 * a.limit * (1 - a.limit)) * 10_000, 'Incorrect original limit or fee')
    const mid = (a.kalshiBid + a.kalshiAsk) / 2
    if (![a.kalshiBid, a.kalshiAsk, a.kalshiAt, a.quoteAt].every(Number.isFinite)) {
      issues.add('Missing signal observations')
    } else {
      requireValid(a.kalshiBid > 0 && a.kalshiAsk > a.kalshiBid && a.kalshiAsk < 1 &&
        [a.kalshiAt, a.quoteAt].every(t => stamp(t) && t <= a.at && a.at - t <= 500) &&
        (a.side === 'YES' ? mid : 1 - mid) - a.limit - a.fee >= .04 - 1e-9,
      'Invalid quote age, spread or signal')
    }
    counts[a.status]++
    let outcome = '—', net = '—'
    if (a.status !== 'fill') {
      requireValid(a.result === undefined && a.creditedAt === undefined && a.settledAt === undefined,
        'Settlement without a fill')
    } else {
      const cost = price + fee
      if (!stamp(a.sampledAt)) issues.add('Missing fill observation timestamp')
      else requireValid(a.sampledAt - a.at >= 230 && a.sampledAt - a.at <= 370 &&
        a.sampledAt < state.stopAt, 'Invalid fill timestamp')
      if (a.available === undefined) issues.add('Missing observed size')
      else requireValid(Number.isFinite(a.available) && a.available >= 1, 'Insufficient available size for fill')
      premiums += price
      fees += fee
      events.push({ at: a.sampledAt ?? a.at, delta: -cost })
      const external = a.result === undefined && confirmed.has(a.slug)
      const result = external ? confirmed.get(a.slug) : a.result
      if (a.result === undefined) {
        requireValid(a.settledAt === undefined && a.creditedAt === undefined, 'Incomplete settlement fields')
      } else {
        requireValid([0, 1].includes(a.result) && stamp(a.creditedAt) && stamp(a.settledAt) &&
          a.creditedAt >= a.end - 3000 && a.creditedAt <= now && a.creditedAt < state.stopAt + 3600_000 &&
          a.settledAt >= a.end && a.settledAt <= a.end + 3600_000 && a.settledAt <= a.creditedAt + 3000,
        'Invalid outcome or credit time')
        requireValid(!confirmed.has(a.slug) || confirmed.get(a.slug) === a.result, 'Conflicting book outcome')
      }
      if (result === undefined) {
        unsettled++
        openCost += cost
        outcome = 'Pending'
      } else {
        requireValid(!results.has(a.slug) || results.get(a.slug) === result, 'Conflicting market payouts')
        results.set(a.slug, result)
        const correct = result === (a.side === 'YES' ? 1 : 0)
        const payout = correct ? UNIT : 0
        if (correct) won++
        else lost++
        if (external) {
          supplemented++
          externalPayout += payout
        } else {
          if (a.creditedAt > state.stopAt) late++
          events.push({ at: a.creditedAt, delta: payout })
        }
        realized += payout - cost
        outcome = (correct ? 'Win' : 'Loss') + (external ? ' (book)' : a.creditedAt > state.stopAt ? ' (late)' : '')
        net = money(payout - cost)
      }
    }
    table.push('| ' + [iso(a.at), a.slug, a.side, money(price), a.status, outcome, net].join(' | ') + ' |')
  }
  const opening = micros(state.startingCash)
  let cash = opening, deadlineCash = opening
  for (const e of events.sort((a, b) => a.at - b.at || b.delta - a.delta)) {
    cash += e.delta
    requireValid(cash >= 0, 'Paper wallet overspent')
    if (e.at <= state.stopAt) deadlineCash = cash
  }
  requireValid(cash === micros(state.cash) && cash + externalPayout === opening + realized - openCost,
    'Cash mismatch between saved wallet and independent replay')
  return { counts, won, lost, late, unsettled, openCost, realized, premiums, fees, opening, cash,
    deadlineCash, table, supplemented, externalPayout }
}

function report(state, now, health, finals) {
  requireValid(state?.version === 1 && stamp(state.started) && state.stopAt === state.started + DAY &&
    micros(state.startingCash) === 38_790_000, 'Invalid paper session metadata')
  const active = now < state.stopAt
  const timing = {
    phase: now < state.started ? 'NOT_STARTED' : active ? 'RUNNING' : 'WINDOW_CLOSED',
    started: iso(state.started), stopAt: iso(state.stopAt), startingCash: state.startingCash,
    lastTick: iso(state.lastTick), lastDepth: iso(state.lastDepth), lastPair: iso(state.lastPair),
    ticks: count(state.ticks) ? state.ticks : null, paired: count(state.paired) ? state.paired : null,
    windows: Array.isArray(state.windows) ? new Set(state.windows).size : null
  }
  if (health) return { text: JSON.stringify(timing, null, 2) }
  requireValid(!active, 'SEALED until ' + timing.stopAt + '. Use --health for timing only.')
  const issues = new Set()
  if (!timing.ticks || !timing.paired || timing.paired > timing.ticks || !timing.windows ||
    timing.windows !== state.windows.length || timing.windows > timing.paired ||
    ![state.lastTick, state.lastDepth, state.lastPair].every(t => stamp(t) && t >= state.started && t <= now)) {
    issues.add('Missing or inconsistent tick, depth or pairing telemetry')
  }
  if (state.lastTick < state.stopAt - 60_000) issues.add('No tick in the final minute')
  const r = replay(state, now, issues, finals)
  const n = state.attempts.length, c = r.counts
  const pending = r.unsettled > 0 || c.pending > 0
  const status = pending ? 'PENDING' : issues.size ? 'INCOMPLETE' : 'COMPLETE'
  const lines = [
    '# Polymarket US BTC | 24-hour paper report', '',
    '**' + status + '** · One simulated contract per fill. No real orders.', '',
    'The window ran from ' + timing.started + ' to ' + timing.stopAt + '. Report generated ' + iso(now) + '.', '',
    '| Paper wallet | USD |', '|---|---:|',
    '| Opening cash | ' + money(r.opening) + ' |',
    '| Cash at the 24-hour deadline | ' + money(r.deadlineCash) + ' |',
    '| Latest cash, verified against the ledger | ' + money(r.cash) + ' |',
    '| Filled premiums | ' + money(r.premiums) + ' |',
    '| Simulated fees | ' + money(r.fees) + ' |',
    '| Payouts credited | ' + money(r.won * UNIT - r.externalPayout) + ' |',
    ...(r.supplemented ? [
      '| Payouts confirmed separately by public book | ' + money(r.externalPayout) + ' |',
      '| Paper cash including separate confirmations | ' + money(r.cash + r.externalPayout) + ' |'
    ] : []),
    '| Cost of unsettled fills including fees | ' + money(r.openCost) + ' |',
    '| Realized P&L after fees on settled fills | ' + money(r.realized) + ' |',
    '| Realized return on starting cash | ' + (100 * r.realized / r.opening).toFixed(2) + '% |', '',
    'Of ' + n + ' attempts, ' + c.fill + ' filled, ' + c.miss + ' missed, ' + c.unknown +
      ' had unknown execution, ' + c.unfunded + ' lacked funds and ' + c.pending + ' await sampling.',
    'There were ' + r.won + ' wins, ' + r.lost + ' losses and ' + r.unsettled +
      ' unsettled fills. ' + r.late + ' results reached the wallet after the deadline.', '',
    'Recorded ' + (timing.ticks ?? 'unknown') + ' ticks, ' + (timing.paired ?? 'unknown') +
      ' paired ticks and ' + (timing.windows ?? 'unknown') + ' distinct paired markets.',
    'The run covered 24 hours at one scheduled check per second. ' +
      (timing.ticks === null ? 'Check count unavailable.' : 'Observed ' + (100 * timing.ticks / 86400).toFixed(1) + '% of the nominal 86,400 checks.') +
      ' Each attempt required at least 60 seconds before market close and a market ending by the deadline.',
    'Last tick ' + timing.lastTick + '. Last depth ' + timing.lastDepth + '. Last pair ' + timing.lastPair + '.', ''
  ]
  if (r.supplemented) lines.push('Post-deadline public book results resolve ' + r.supplemented +
    ' fills for reporting only. These payouts remain outside the saved wallet.', '')
  if (pending) lines.push('Final P&L is unavailable. Official outcomes may arrive through ' +
    iso(state.stopAt + 3600_000) + '. Unsettled fills are excluded from realized P&L.', '')
  if (issues.size) lines.push('**Coverage is incomplete.** ' + [...issues].join('. ') + '.', '')
  if (c.unknown) lines.push('Unknown observations had no cash effect. Their execution cannot be established.', '')
  lines.push('The model charges the original limit and rounded taker fee with no rebates. One day of paper results cannot establish a durable live edge.', '')
  if (r.table.length) lines.push('## Attempts', '', '| Signal UTC | Market | Side | Limit | Execution | Result | Net |',
    '|---|---|---|---:|---|---|---:|', ...r.table, '')
  return { text: lines.join('\n'), incomplete: status !== 'COMPLETE' }
}

function save(path, text, started) {
  requireValid(extname(path).toLowerCase() === '.md', 'Output must be a Markdown file')
  const marker = '<!-- polyus-btc-day ' + started + ' -->\n'
  if (existsSync(path)) {
    requireValid(lstatSync(path).isFile() && readFileSync(path, 'utf8').startsWith(marker),
      'Refusing to overwrite an unrelated file')
  }
  const temp = path + '.' + process.pid + '.tmp'
  writeFileSync(temp, marker + text, { flag: 'wx' })
  try { renameSync(temp, path) } finally { if (existsSync(temp)) unlinkSync(temp) }
}

try {
  const { values: { health, out, finals } } = parseArgs({ options: {
    health: { type: 'boolean' }, out: { type: 'string' }, finals: { type: 'string' }
  } })
  requireValid(!health || (out === undefined && finals === undefined), 'Use --health alone')
  requireValid(process.env.APPDATA, 'Missing APPDATA')
  let state
  try { state = JSON.parse(readFileSync(join(process.env.APPDATA, 'oracle-trader', 'polyus-btc-day.json'), 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error('Paper ledger is missing or unreadable') }
  const result = report(state, Date.now(), health, finals)
  if (out !== undefined) save(out, result.text, state.started)
  console.log(result.text)
  if (result.incomplete) process.exitCode = 2
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
