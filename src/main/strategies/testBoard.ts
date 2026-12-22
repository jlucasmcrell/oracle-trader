/**
 * Every paper test and recorder in one list, so none of them can run, stall or stop without the app showing it.
 *
 * Read-only. It uses state files, heartbeats and file times. It never opens the tape of a test that has not reached
 * its read date (polyus-k15-execution.jsonl, the IBKR study's fills): those rows show progress and health only.
 * Anything in the repo's data folder or the app's own logs that is being written but is not described here is listed
 * as "Unlisted recorder", so a new one cannot be left off by forgetting to add it.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestBoard, TestRow, TestStatus } from '../../shared/testBoard'
import { readPolyDayAccount } from './polyusDay'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const K15_START = Date.parse('2026-12-21T05:00:00Z'), K15_END = Date.parse('2027-02-19T05:00:00Z')
const STUDY_START = Date.parse('2026-12-21T05:00:00Z'), STUDY_END = Date.parse('2027-03-21T04:00:00Z')

/** What the running labs already hold in memory; undefined when a lab has not started. */
export interface BoardLabs {
  poly?: { enabled: boolean; lastScan?: number; open: number; closed: number }
  ibkr?: { enabled: boolean; lastScanAt?: number; lastError?: string }
}

type Source = { user?: string; data?: string }
interface Recorder { id: string; name: string; venue: TestRow['venue']; at: Source; staleMin: number; about: string }
interface Closed { id: string; name: string; venue: TestRow['venue']; at?: Source; result: string }

/** Still recording. `at` is a file, or a folder whose newest file counts. */
const RECORDERS: Recorder[] = [
  { id: 'k15-quotes', name: 'Bitcoin 15-minute quotes, Kalshi and Polymarket', venue: 'Polymarket', at: { user: 'polyus-k15-quotes.jsonl' }, staleMin: 20, about: 'Records prices. Its first test ended Dec 20' },
  { id: 'leadlag-quotes', name: 'Lead-lag scan prices', venue: 'Kalshi', at: { user: 'leadlag-quotes-shadow.jsonl' }, staleMin: 60, about: 'Records prices' },
  { id: 'cf-reference', name: 'Settlement price reference', venue: 'Kalshi', at: { user: 'cf-reference-shadow' }, staleMin: 20, about: 'Records the index Kalshi settles on' },
  { id: 'btc-collector', name: 'Bitcoin market collector', venue: 'Kalshi', at: { data: 'btc-collector' }, staleMin: 120, about: 'Records prices' },
  { id: 'inplay-books', name: 'In-play sports prices', venue: 'Kalshi', at: { data: 'inplay-books' }, staleMin: 120, about: 'Records prices. Its test found no edge' },
  { id: 'weather-books', name: 'Weather market prices', venue: 'Kalshi', at: { data: 'weather-books' }, staleMin: 120, about: 'Records prices' },
  { id: 'hrrr', name: 'Weather forecasts (HRRR)', venue: 'Kalshi', at: { data: 'hrrr-shadow' }, staleMin: 130, about: 'Records forecasts hourly' }
]

/** Finished, with the recorded result. A recorder that is still writing is said so in the row. */
const CLOSED: Closed[] = [
  { id: 'btc-hour', name: 'Hourly Bitcoin lead-lag', venue: 'Polymarket', at: { user: 'polyus-btc-hour-shadow.jsonl' }, result: 'Inconclusive, Nov 1' },
  { id: 'k15', name: 'Bitcoin 15-minute gap, first test', venue: 'Polymarket', result: '+8.08¢ at the displayed price, but +0.28¢ at the next quote. The 60-day test follows it up' },
  { id: 'consensus', name: 'Polymarket top-wallet consensus', venue: 'Polymarket', at: { data: 'polymarket-consensus' }, result: 'Fade failed at −4.29¢. Follow was inconclusive' },
  { id: 'lategame', name: 'Late-game sports leader', venue: 'Kalshi', at: { data: 'lategame' }, result: 'Failed at −4.66¢. The gated version was inconclusive' },
  { id: 'newmarkets', name: 'Resting bids in new markets', venue: 'Kalshi', at: { data: 'newmarkets' }, result: 'Failed at −1.12¢' },
  { id: 'lip', name: 'Kalshi liquidity rewards at $25', venue: 'Kalshi', at: { data: 'lip-shadow' }, result: 'Failed. It lost money even after the rewards' },
  { id: 'leadlag-fast', name: 'Lead-lag at event speed', venue: 'Kalshi', at: { user: 'leadlag-fast-shadow.jsonl' }, result: 'Inconclusive, Oct 16. Fast live orders stay off' },
  { id: 'leadlag-cadence', name: 'Lead-lag 10 s against 60 s checks', venue: 'Kalshi', at: { user: 'leadlag-cadence-shadow.jsonl' }, result: 'No result on file' },
  { id: 'crypto15', name: '15-minute crypto momentum', venue: 'Kalshi', at: { data: 'crypto15-shadow' }, result: 'Recorder off. Momentum is declined until Jan 1' },
  { id: 'ladder15', name: '15-minute price ladders', venue: 'Kalshi', at: { data: 'ladder15-shadow' }, result: 'Recorder off. No result on file' }
]

/** Reports, caches and grader output. Not recorders. */
const NOT_RECORDERS = new Set(['sentinel', 'status-page', 'cull-gate', 'leadlag-history', 'leadlag-basis', 'leadlag-filters', 'polyus-k15', 'polyus-k15-execution', 'task-backups'])
/** Logs that belong to a row above: order fills, and the eight-strategy lab's daily price files. */
const OWNED_LOGS = /^(fill-reconciler-|poly-paper\.json\.quotes-)/
const KNOWN_LOGS = new Set(['polyus-k15-execution.jsonl', 'leadlag-dislocations.jsonl', 'order-journal.jsonl', 'STATE-LOST.jsonl'])

const eastern = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })
const nyDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const day = (ms: number) => eastern.format(ms)
/** A time from a state file. Zero, text or a future time is not evidence that something ran. */
const valid = (t: unknown, now: number): number | undefined => typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= now + MIN ? t : undefined
const fresh = (t: number | undefined, now: number, minutes: number) => t !== undefined && now - t < minutes * MIN
const dayOf = (now: number, start: number, end: number) => `Day ${Math.floor((now - start) / DAY) + 1} of ${Math.round((end - start) / DAY)}`

async function json(path: string): Promise<any> {
  try { return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) } catch { return undefined }
}

/** Last write to a file, or to the newest file directly inside a folder. */
export async function lastWrite(path: string): Promise<number | undefined> {
  try {
    const s = await stat(path)
    if (!s.isDirectory()) return s.mtimeMs
    let newest: number | undefined
    for (const e of await readdir(path, { withFileTypes: true })) {
      if (!e.isFile()) continue
      const m = await stat(join(path, e.name)).then(x => x.mtimeMs, () => undefined)
      if (m !== undefined && (newest === undefined || m > newest)) newest = m
    }
    return newest
  } catch { return undefined }
}

const ORDER: Record<TestStatus, number> = { attention: 0, live: 1, running: 2, paused: 3, ended: 4 }

export async function readTestBoard(userDir: string, repo: string, labs: BoardLabs, now = Date.now()): Promise<TestBoard> {
  const rows: TestRow[] = []
  const path = (s: Source) => s.user ? join(userDir, s.user) : join(repo, 'data', s.data!)
  const user = (name: string) => json(join(userDir, name))
  const [auto, lead, health] = await Promise.all([user('kalshi-auto.json'), user('leadlag.json'), user('polyus-k15-execution-health.json')])

  // Live lead-lag. The size comparison is graded from its order log, so it collects exactly while lead-lag runs.
  const scan = valid(lead?.lastScanAt, now), c = auto?.config
  const armed = !!(c?.enabled && c.liveArmed && !c.dryRun && c.leadLagLiveEnabled)
  const scanning = fresh(scan, now, 5)
  rows.push({ id: 'leadlag', name: 'Lead-lag', venue: 'Kalshi', lastAt: scan,
    status: !c || (armed && !scanning) ? 'attention' : armed ? 'live' : 'paused',
    detail: !c ? 'Settings file unreadable' : !armed ? 'Live trading is off' : scanning ? 'Trading real money' : 'Scans have stopped' })
  if (now >= STUDY_START && now < STUDY_END) rows.push({ id: 'leadlag-size', name: 'Lead-lag profit and size, 90 days', venue: 'Kalshi', lastAt: scan,
    status: armed && scanning ? 'running' : 'attention',
    detail: armed && scanning ? `${dayOf(now, STUDY_START, STUDY_END)}. Result due Mar 21` : 'Not collecting: lead-lag is not trading' })
  else if (now >= STUDY_END) rows.push({ id: 'leadlag-size', name: 'Lead-lag profit and size, 90 days', venue: 'Kalshi', status: 'ended', detail: 'Collection finished Mar 20. See the dated checks' })

  // 60-day execution test. Heartbeat only: its attempts, fills and results stay sealed until the read date.
  const beat = valid(health?.at, now), depth = valid(health?.lastDepthAt, now), pair = valid(health?.lastPairedAt, now)
  const problem = !fresh(beat, now, 5) ? 'Recorder has stopped' : !fresh(depth, now, 10) ? 'No Polymarket prices arriving' : !fresh(pair, now, 20) ? 'No matching Kalshi price' : ''
  rows.push({ id: 'k15-execution', name: 'Bitcoin 15-minute, 60 days', venue: 'Polymarket', lastAt: pair ?? beat,
    status: now >= K15_END ? 'ended' : problem ? 'attention' : 'running',
    detail: now >= K15_END ? 'Collection finished Feb 18. See the dated checks' : problem || `${dayOf(now, K15_START, K15_END)}. Results stay hidden until Feb 19` })

  // 24-hour account
  try {
    const d = await readPolyDayAccount(userDir)
    if (d) {
      const over = now >= d.stopAt, alive = fresh(valid(d.lastTick, now), now, 5)
      rows.push({ id: 'btc-day', name: 'Bitcoin 15-minute, 24 hours', venue: 'Polymarket', lastAt: d.lastTick ?? undefined,
        status: over ? 'ended' : alive ? 'running' : 'attention',
        detail: over ? `Ended ${day(d.stopAt)}. $${d.startingCash.toFixed(2)} became $${d.cash.toFixed(2)}${d.open ? `, with ${d.open} fills never settled` : ''}`
          : alive ? `Paper cash $${d.cash.toFixed(2)}` : 'Recorder has stopped' })
    }
  } catch { rows.push({ id: 'btc-day', name: 'Bitcoin 15-minute, 24 hours', venue: 'Polymarket', status: 'attention', detail: 'Account file unreadable' }) }

  const poly = labs.poly, polyAt = valid(poly?.lastScan, now), polyOk = fresh(polyAt, now, 10)
  rows.push({ id: 'poly-eight', name: 'Eight strategy accounts', venue: 'Polymarket', lastAt: polyAt,
    status: !poly || !polyOk ? 'attention' : poly.enabled ? 'running' : 'paused',
    detail: !poly ? 'Lab has not started' : !polyOk ? 'Scans have stopped' : poly.enabled ? `${poly.open} open, ${poly.closed} closed` : `New trades are switched off, but prices are still recorded. ${poly.closed} closed` })

  const ibkr = labs.ibkr, ibkrAt = valid(ibkr?.lastScanAt, now), ibkrOk = fresh(ibkrAt, now, 15)
  const inStudy = now >= STUDY_START && now < STUDY_END
  rows.push({ id: 'ibkr-spot', name: 'IBKR spot price, 90 days', venue: 'IBKR', lastAt: ibkrAt,
    status: now >= STUDY_END ? 'ended' : !ibkr ? 'attention' : !ibkr.enabled ? 'paused' : ibkrOk ? 'running' : 'attention',
    detail: now >= STUDY_END ? 'Collection finished Mar 20. See the dated checks' : !ibkr ? 'Lab has not started' : !ibkr.enabled ? 'New trades are switched off'
      : ibkrOk ? (inStudy ? `${dayOf(now, STUDY_START, STUDY_END)}. Result due Mar 21` : 'Scanning')
      : /gateway/i.test(ibkr.lastError ?? '') ? 'Not collecting: IB Gateway needs a login' : 'Scans have stopped' })

  const writes = await Promise.all([...RECORDERS, ...CLOSED].map(r => r.at ? lastWrite(path(r.at)) : undefined))
  RECORDERS.forEach((r, i) => {
    const at = writes[i], ok = fresh(at, now, r.staleMin)
    rows.push({ id: r.id, name: r.name, venue: r.venue, lastAt: at, status: ok ? 'running' : 'attention',
      detail: ok ? r.about : at === undefined ? 'No data found' : 'Recorder has stopped' })
  })
  CLOSED.forEach((r, i) => {
    const at = writes[RECORDERS.length + i]
    rows.push({ id: r.id, name: r.name, venue: r.venue, lastAt: at, status: 'ended',
      detail: r.result + (fresh(at, now, 130) ? '. Still recording' : '') })
  })

  // Catch-all: written in the last day, not described above.
  const claimed = [...RECORDERS, ...CLOSED].flatMap(r => r.at ? [r.at] : [])
  const known = new Set([...claimed.flatMap(s => s.user ?? []), ...KNOWN_LOGS]), folders = new Set([...claimed.flatMap(s => s.data ?? []), ...NOT_RECORDERS])
  const list = (p: string) => readdir(p, { withFileTypes: true }).catch(() => [])
  const strays = [
    ...(await list(userDir)).filter(e => e.isFile() && e.name.endsWith('.jsonl') && !OWNED_LOGS.test(e.name) && !known.has(e.name)).map(e => [e.name, join(userDir, e.name)]),
    ...(await list(join(repo, 'data'))).filter(e => e.isDirectory() && !folders.has(e.name)).map(e => [e.name, join(repo, 'data', e.name)])
  ]
  for (const [name, p] of strays) {
    const at = await lastWrite(p)
    if (fresh(at, now, DAY / MIN)) rows.push({ id: 'unlisted:' + name, name, venue: 'Other', lastAt: at, status: 'running', detail: 'Unlisted recorder. It has no description yet' })
  }

  rows.sort((a, b) => ORDER[a.status] - ORDER[b.status])
  const reads = (await json(join(repo, 'docs', 'reads.json')))?.reads
  const today = nyDay(now)
  const due = Array.isArray(reads) ? reads.filter((r: any) => r && !r.done && typeof r.due === 'string')
    .map((r: any) => ({ id: String(r.id), what: String(r.what), due: r.due as string, overdue: r.due < today }))
    .sort((a, b) => a.due.localeCompare(b.due)) : []
  return { at: now, rows, due, ...(Array.isArray(reads) ? {} : { dueError: 'The schedule file could not be read' }) }
}
