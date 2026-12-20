/** Public settlement recovery for the standalone 24-hour BTC paper run. Reads one ledger, writes only stdout. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const WINDOW = 900_000
const pause = () => new Promise(resolve => setTimeout(resolve, 10_000))
const out = { version: 1, checkedAt: Date.now(), results: [], pending: [] }

function pendingFills(day) {
  const { started, stopAt, attempts } = day
  if (day.version !== 1 || !Number.isSafeInteger(started) || !Number.isSafeInteger(stopAt) ||
    stopAt - started !== 24 * 3600_000 || !Array.isArray(attempts)) throw Error('Invalid 24-hour BTC paper ledger')
  Object.assign(out, { started, stopAt })
  if (out.checkedAt < stopAt) return null
  const fills = new Map()
  for (const a of attempts) {
    if (a.status !== 'fill' || a.result === 0 || a.result === 1) continue
    if (!Number.isSafeInteger(a.at) || a.at < started || a.at >= stopAt ||
      a.end !== a.at - a.at % WINDOW + WINDOW) throw Error('Pending fill outside expected BTC window')
    const start = new Date(a.end - WINDOW).toISOString()
    const slug = 'cpc-btc-updown-15m-' + start.slice(0, 10) + '-' + start.slice(11, 16).replace(':', '') + 'z'
    if (slug !== a.slug) throw Error('Pending fill has mismatched BTC symbol')
    fills.set(slug, a.end)
  }
  return fills
}

async function lookup(slug, end) {
  const response = await fetch('https://gateway.polymarket.us/v1/markets/' + slug + '/book', {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000)
  })
  if (!response.ok) throw Error('Public book HTTP ' + response.status)
  const { marketData: m } = await response.json()
  if (m?.marketSlug !== slug) throw Error('Public book symbol mismatch')
  if (!['MARKET_STATE_EXPIRED', 'MARKET_STATE_TERMINATED'].includes(m.state)) return
  const stats = m.stats
  const px = stats?.settlementPx?.value ?? stats?.settlementPx
  if (px !== 0 && px !== 1 && !(typeof px === 'string' && /^[01](?:\.0+)?$/.test(px))) return
  if (typeof stats.settlementSetTime !== 'string' || (stats.closeSetTime != null && typeof stats.closeSetTime !== 'string')) return
  const settled = Date.parse(stats.settlementSetTime)
  const close = stats.closeSetTime == null ? null : Date.parse(stats.closeSetTime)
  if (!(settled >= end && settled <= end + 3600_000)) return
  if (close !== null && !(Math.abs(close - end) <= 5000)) return
  return { slug, end, result: Number(px), settled, close, source: 'book' }
}

try {
  const file = join(process.env.APPDATA, 'oracle-trader', 'polyus-btc-day.json')
  const fills = pendingFills(JSON.parse(readFileSync(file, 'utf8')))
  if (!fills) {
    out.error = 'The 24-hour paper run has not ended'
    process.exitCode = 2
  } else {
    out.pending = [...fills.keys()]
    let requested = false
    for (const [slug, end] of fills) {
      if (end > out.checkedAt) continue
      if (requested) await pause()
      requested = true
      const row = await lookup(slug, end)
      if (row) {
        out.results.push(row)
        out.pending = out.pending.filter(s => s !== slug)
      }
    }
    if (out.pending.length) process.exitCode = 2
  }
} catch (error) {
  out.error = error instanceof SyntaxError ? 'Invalid JSON in ledger or public book' : String(error.message).slice(0, 180)
  process.exitCode = 1
}
console.log(JSON.stringify(out))
