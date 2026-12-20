import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GEMINI } from './gemini'
import { trackedModelFetch, type ModelUsage } from './modelUsage'

// The review is independent of the trading model, saved endpoint and paid keys.
export const REVIEW_MODEL = 'gemini-3.5-flash-lite'
type Health = 'current' | 'stale' | 'unknown' | 'error'
const checks = ['scanner','leadLagScanner','kalshiSync','usSync','usCashCheck','gatewaySync','paperScanner'] as const
type Check = typeof checks[number]
export type OperationsPacket = Record<Check, Health>
export type OperationsReport = {
  summary: string
  healthFlags: string[]
  findings: { topic: string; evidence: string; severity: 'info' | 'warn' | 'high' }[]
}

// No strings from app state are ever passed through. This deliberately excludes
// account and trade details, settings, raw errors, strategies' results and study data.
export async function operationsPacket(dir: string, now = Date.now()): Promise<OperationsPacket> {
  const read = async (file: string) => {
    try { return JSON.parse(await readFile(join(dir, file + '.json'), 'utf8')) }
    catch { return null }
  }
  const age = (at: unknown, minutes: number): Health =>
    typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at > now + 60_000
      ? 'unknown' : now - at >= minutes * 60_000 ? 'stale' : 'current'
  const sync = async (venue: string): Promise<Health> => {
    const s = await read('fill-reconciler-' + venue)
    return s?.lastError || s?.completeness === 'partial' ? 'error' : age(s?.lastRunAt, 15)
  }
  const cash = await read('polyus-ledger-summary'), paper = await read('ibkr-lab')
  return {
    scanner: age((await read('kalshi-auto'))?.state?.lastScanAt, 15),
    leadLagScanner: age((await read('leadlag'))?.lastScanAt, 5),
    kalshiSync: await sync('kalshi'),
    usSync: await sync('polymarket-us'),
    usCashCheck: age(cash?.pnl?.available && cash.pnl.source === 'cash-ledger' ? cash.at : null, 480),
    gatewaySync: await sync('ibkr'),
    paperScanner: paper?.lastError ? 'error' : age(paper?.lastScanAt, 15)
  }
}

const instruction = 'Summarize the operational freshness checks in one short sentence. These are monitoring statuses only. Do not infer performance, causes, balances or trading instructions. Return only JSON with one string field named summary.'

export async function reviewOperations(packet: OperationsPacket, record?: (row: ModelUsage) => void): Promise<OperationsReport> {
  const key = process.env.GEMINI_FREE_API_KEY?.trim()
  if (!key) throw new Error('GEMINI_FREE_API_KEY unavailable. No fallback.')
  // Rebuild at the network boundary as well, even if a caller supplied extra fields.
  const data = Object.fromEntries(checks.map(k => {
    const value = packet[k]
    if (!['current', 'stale', 'error', 'unknown'].includes(value)) throw new Error('Invalid operational status')
    return [k, value]
  }))
  const response = await trackedModelFetch(GEMINI.base + '/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: REVIEW_MODEL, temperature: 0, max_tokens: 1200, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: instruction }, { role: 'user', content: JSON.stringify(data) }]
    })
  }, { caller: 'nightly-review', model: REVIEW_MODEL }, record).catch(() => {
    throw new Error('Gemini review request unavailable')
  })
  if (!response.ok) throw new Error('Gemini review HTTP ' + response.status)
  let summary: string
  try {
    const answer = (await response.json()).choices[0]
    const obj = JSON.parse(answer.message.content)
    if (answer.finish_reason !== 'stop' || Object.keys(obj).length !== 1 || typeof obj.summary !== 'string' ||
      !obj.summary.trim() || obj.summary.length > 600 || /[\r\n<>]/.test(obj.summary)) throw new Error()
    summary = obj.summary.trim()
  } catch { throw new Error('Invalid Gemini review response') }
  // Only local checks can set status flags. Model output is display text only.
  const flags = checks.filter(k => packet[k] !== 'current')
  return {
    summary, healthFlags: flags,
    findings: flags.map(topic => ({ topic, evidence: packet[topic], severity: packet[topic] === 'error' ? 'high' : 'warn' }))
  }
}
