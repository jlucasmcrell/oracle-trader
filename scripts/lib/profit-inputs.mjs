// Both reports are readers. In particular they never fetch a market or load account credentials.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { REPO } from './repo-root.mjs'
import { oddFills } from './leadlag-history.mjs'

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
})
export const nyDate = t => formatter.format(t)
export const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0)
export const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
export function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

export function paths(sizeGate = false) {
  const { values } = parseArgs({ options: {
    dir: { type: 'string' }, ledger: { type: 'string' }, settlements: { type: 'string' },
    ...(sizeGate ? { health: { type: 'boolean' } } : {})
  } })
  check(values.dir || process.env.APPDATA, 'Missing APPDATA, use --dir <app data folder>')
  const ledger = values.ledger ?? join(REPO, 'data/profit/adjustments.json')
  if (values.ledger) check(existsSync(ledger), 'Supplied --ledger file does not exist')
  return {
    dir: values.dir ?? join(process.env.APPDATA, 'oracle-trader'), ledger,
    settlements: values.settlements ?? join(REPO, 'data/leadlag-history/settlements.json'),
    health: Boolean(values.health)
  }
}

export function json(file, optional = false) {
  if (optional && !existsSync(file)) return undefined
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error('Unreadable or invalid JSON in ' + file) }
}

export function lines(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split('\n').flatMap((s, i) => {
    if (!s.trim()) return []
    try { return [JSON.parse(s)] }
    catch { throw new Error('Invalid JSON in ' + file + ' at line ' + (i + 1)) }
  })
}

export function archive(dir, venue) {
  const file = join(dir, 'fill-reconciler-' + venue + '.json')
  const state = json(file)
  const fills = lines(file + '.fills.jsonl')
  const ids = new Set()
  check(state.venue === venue && Array.isArray(state.seenFillIds), 'Missing ' + venue + ' reconciler identity')
  for (const f of fills) {
    check(f.venue === venue && typeof f.id === 'string' && /^fill:.+/.test(f.id) && !ids.has(f.id) &&
      f.orderId && f.marketId && Number.isSafeInteger(f.timestamp) && f.timestamp > 0 &&
      Number.isFinite(f.shares) && f.shares > 0 && Number.isFinite(f.price) && f.price >= 0 &&
      f.price <= 1 && Number.isFinite(f.fee), 'Invalid or duplicate ' + venue + ' execution')
    ids.add(f.id)
  }
  if (venue === 'kalshi') check(!oddFills(fills).length, 'Kalshi execution convention has changed')
  // The reconciler retains only its last 20,000 identities. Never silently discard the earlier archive.
  const match = state.ingested === ids.size && state.seenFillIds.length === Math.min(ids.size, 20_000) &&
    new Set(state.seenFillIds).size === state.seenFillIds.length && state.seenFillIds.every(id => ids.has('fill:' + id))
  return {
    fills: fills.sort((a, b) => a.timestamp - b.timestamp),
    status: {
      archived: fills.length, matchesReconciler: match, overlap: state.completeness,
      lastSuccessAt: state.lastRunAt ?? null, recentError: Boolean(state.lastError)
    }
  }
}

export function reconciled(status, now) {
  return status.matchesReconciler && !status.recentError && status.overlap === 'ok' &&
    Number.isSafeInteger(status.lastSuccessAt) && status.lastSuccessAt <= now && now - status.lastSuccessAt <= 15 * 60_000
}

export function settlements(file) {
  const results = json(file)
  check(results && typeof results === 'object' && !Array.isArray(results) &&
    Object.values(results).every(p => Number.isFinite(p) && p >= 0 && p <= 1), 'Invalid cached settlement value')
  return results
}

const categories = ['electricity', 'data', 'hardware', 'other', 'model-unpriced']
export function adjustments(file) {
  const book = json(file, true)
  if (book === undefined) return { expenses: [] }
  check(book?.version === 1 && Object.keys(book).every(k =>
    ['version', 'expenses', 'expenseReview', 'polyUsStatement', 'sizeReview'].includes(k)),
  'Unknown ledger version or fields')
  const ids = new Set()
  check(Array.isArray(book.expenses), 'Expected expenses array')
  for (const row of book.expenses) {
    check(typeof row.id === 'string' && row.id.trim() && !ids.has(row.id) &&
      validDate(row.date) && categories.includes(row.category) && Number.isFinite(row.usd) && row.usd >= 0,
    'Invalid or duplicate expense. Use unique invoice IDs and nonnegative incremental USD only')
    ids.add(row.id)
  }
  if (book.expenseReview !== undefined) {
    const r = book.expenseReview
    check(r && validDate(r.from) && validDate(r.through) && r.from <= r.through &&
      typeof r.complete === 'boolean', 'Invalid expense review')
  }
  return book
}

// Same request identities and provider-reported prices as costs:report. The NY date controls expense attribution.
export function costs(dir, book, from, through) {
  const folder = join(dir, 'model-usage')
  const seen = new Map(), byDate = new Map()
  const charge = (date, usd) => byDate.set(date, (byDate.get(date) ?? 0) + usd)
  let calls = 0, unknown = 0, reported = 0, first = null, last = null
  const names = existsSync(folder) ? readdirSync(folder).filter(n => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort() : []
  for (const name of names) {
    for (const row of lines(join(folder, name))) {
      const { timestamp, requestId, reportedCostUsd } = row
      check(requestId && Number.isSafeInteger(timestamp), 'Invalid model usage record')
      const date = nyDate(timestamp)
      if (date < from || date > through) continue
      const encoded = JSON.stringify(row)
      if (seen.has(requestId)) {
        check(seen.get(requestId) === encoded, 'Conflicting model usage identity')
        continue
      }
      seen.set(requestId, encoded)
      calls++
      if (!first || date < first) first = date
      if (!last || date > last) last = date
      if (Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
        reported += reportedCostUsd
        charge(date, reportedCostUsd)
      } else unknown++
    }
  }
  const manual = {}
  for (const row of book.expenses) {
    if (row.date < from || row.date > through) continue
    check(!seen.has(row.id), 'Expense duplicates a model usage request')
    charge(row.date, row.usd)
    manual[row.category] = (manual[row.category] ?? 0) + row.usd
  }
  const review = book.expenseReview
  return {
    byDate,
    summary: {
      from, through, modelCalls: calls, firstObserved: first, lastObserved: last,
      unpricedCalls: unknown, modelReportedUsd: reported, additionalUsdByCategory: manual,
      knownUsd: sum([...byDate.values()], x => x),
      complete: Boolean(review?.complete && review.from <= from && review.through >= through)
    }
  }
}

export function print(value) {
  console.log(JSON.stringify(value, (_, v) => typeof v === 'number' ? +v.toFixed(9) : v, 2))
}
