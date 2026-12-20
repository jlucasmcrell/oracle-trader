/** Public end-of-day files only. No venue credentials or trading endpoints. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const DAY = 86400_000
const iso = t => new Date(t).toISOString().slice(0, 10)
const url = day => 'https://www.polymarketexchange.com/files/daily-market-report/' + day.replaceAll('-', '') + '-daily-market-report.csv'

// Only the description can contain a quoted comma. The input is restricted to BTC 15m symbols.
// https://docs.polymarket.us/faqs/eod-reporting
export function reportRow(line, day) {
  if (!line.includes(',cpc-btc-updown-15m-')) return
  const r = line.trimEnd().split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
  if (r.length !== 21 || r[1] !== day || !/^\d+$/.test(r[0])) throw Error('Unexpected Daily Market Report format')
  if (!/^[01](?:\.0+|[Ee][+-]?\d+)?$/.test(r[20]) || ![0, 1].includes(Number(r[20]))) return
  if (!/(Z|[+-]\d\d:\d\d)$/.test(r[4])) return
  const settled = Date.parse(r[3] + 'T' + r[4])
  if (Number.isFinite(settled)) return { slug: r[2], settled, result: Number(r[20]), report: day, id: r[0] }
}

async function download(day) {
  const response = await fetch(url(day), { signal: AbortSignal.timeout(180_000), redirect: 'error', headers: { 'accept-encoding': 'identity' } })
  if (response.status === 404) { await response.body?.cancel(); return null }
  if (response.status !== 200) throw Error('Daily report HTTP ' + response.status + '. Collection stopped.')
  const rows = [], start = Date.now(), decoder = new TextDecoder()
  let rest = '', bytes = 0
  const parse = line => {
    const row = reportRow(line, day)
    if (row) rows.push(row)
  }
  for await (const chunk of response.body) {
    bytes += chunk.length
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = lines.pop()
    for (const line of lines) parse(line)
    const wait = bytes / (4 * 1024 * 1024) * 1000 - (Date.now() - start)
    if (wait > 0) await sleep(wait)
  }
  parse(rest + decoder.decode())
  if (!rows.length || (response.headers.has('content-length') && Number(response.headers.get('content-length')) !== bytes)) {
    throw Error('No complete BTC report for ' + day)
  }
  return rows
}

// Business dates roll at a different time from BTC windows. Include adjacent reports
// through the next business session. Persist successful extracts after each file.
export async function reports(needed, dir, collect) {
  const days = new Set(), rows = []
  for (const end of needed.values()) {
    for (let i = 0; i <= 4; i++) days.add(iso(end - 5 * 3600_000 + i * DAY))
  }
  let requests = 0
  for (const day of [...days].sort()) {
    const file = join(dir, day + '.json')
    if (existsSync(file)) {
      rows.push(...JSON.parse(readFileSync(file, 'utf8')))
      continue
    }
    if (!collect || day > iso(Date.now())) continue
    if (requests++) await sleep(5000)
    const data = await download(day)
    if (!data) continue
    mkdirSync(dir, { recursive: true })
    writeFileSync(file + '.tmp', JSON.stringify(data))
    renameSync(file + '.tmp', file)
    rows.push(...data)
    console.log('Cached BTC settlement rows from ' + day)
  }
  return rows
}
