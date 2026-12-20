/** Nightly Gemini operations report. The only model output is a short summary.
 * Historical records retain the prior review format. No setter or trading engine is passed in.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { writeFileAtomic } from '../store/json'
import { REVIEW_MODEL, operationsPacket, reviewOperations } from './operationsReview'
import { join } from 'node:path'
import type { AutoTraderConfig, MiniAutoConfig } from '../../shared/ipc'
import { sendAlert } from '../util/alert'

export interface ParameterProposal {
  /** The model names the target; anything without a config is recorded as not eligible. */
  target: string
  key: string
  value: number | boolean | string
  rationale?: string
}

export interface ReviewRecord {
  at: number
  date: string
  model?: string
  summary: string
  healthFlags: string[]
  findings: { topic: string; evidence: string; severity: 'info' | 'warn' | 'high' }[]
  parameterProposals: ParameterProposal[]
  experimentProposals: { title: string; hypothesis: string; design: string; metric: string; stopRule: string }[]
  codeProposals: { title: string; whereToLook: string; rationale: string }[]
  applied: { target: string; key: string; from: unknown; to: unknown }[]
  skipped: { target: string; key: string; reason: string }[]
  error?: string
  latencyMs?: number
  /** Attempts made for this date (failed attempts retry, up to three). */
  attempts?: number
}

interface Bound {
  min: number
  max: number
  /** True when the strategy that owns this parameter is live (then the change is recorded, not applied). */
  live: (k: AutoTraderConfig, m?: MiniAutoConfig) => boolean
}

/**
 * Historical proposal rules retained for old records and regression tests. Nightly reports cannot apply them.
 *
 * SIZE KNOBS ARE NOT IN HERE. `quoterMaxMarkets` and `convergenceMaxDailyTrades` were, and the ladder's
 * `sizesFor` sets both - so the review was moving a live arm's size against the ladder's own decision,
 * which the handbook promises it never does (audit 2026-09-19, B-46). Removed 2026-09-20.
 */
/**
 * Parameters an open pre-registration fixes. The review may propose them - the proposal is recorded for the maintainer -
 * but never applies them, whatever reviewAutoApplyLive says. On 2026-09-23 it raised fade v3's registered 1.5c edge
 * floor to 2.5c at 06:21Z, the third raise in four days (section 152 reverted the first two; section 163).
 */
export const REGISTRATION_FIXED: Readonly<Record<string, string>> = {
  fadeMinEdgeCents: 'docs/PREREGISTERED-fade-v3.md',
  fadeMinHorizonMinutes: 'docs/PREREGISTERED-fade-v3.md'
}

export const PARAM_BOUNDS: Record<'kalshi' | 'polymarket-us', Record<string, Bound>> = {
  kalshi: {
    quoterMinSpreadCents: { min: 2, max: 10, live: (k) => !!k.quoterEnabled },
    quoterMaxSpreadCents: { min: 5, max: 30, live: (k) => !!k.quoterEnabled },
    quoterMaxTouchDepth: { min: 10, max: 200, live: (k) => !!k.quoterEnabled },
    quoterGuardF: { min: 1, max: 4, live: (k) => !!k.quoterEnabled },
    quoterNearF: { min: 0.5, max: 3, live: (k) => !!k.quoterEnabled },
    quoterMinHoursToClose: { min: 1, max: 12, live: (k) => !!k.quoterEnabled },
    quoterMaxHoursToClose: { min: 12, max: 72, live: (k) => !!k.quoterEnabled },
    settleMinMarginPct: { min: 1, max: 5, live: (k) => !!k.settleLiveEnabled },
    settleMaxMinutesToClose: { min: 10, max: 1440, live: (k) => !!k.settleLiveEnabled },
    fadeMinEdgeCents: { min: 1, max: 5, live: (k) => !!k.fadeEnabled },
    fadeMinHorizonMinutes: { min: 30, max: 720, live: (k) => !!k.fadeEnabled },
    maxLlmPerScan: { min: 1, max: 20, live: () => false }
  },
  'polymarket-us': {
    microMakerMinSpreadCents: { min: 1, max: 5, live: (_k, m) => !!m?.microMakerEnabled },
    microMakerMaxSpreadCents: { min: 2, max: 10, live: (_k, m) => !!m?.microMakerEnabled },
    microMakerMinSideDollars: { min: 5, max: 50, live: (_k, m) => !!m?.microMakerEnabled },
    microMakerMinMidPrice: { min: 0.1, max: 0.4, live: (_k, m) => !!m?.microMakerEnabled },
    microMakerMaxMidPrice: { min: 0.6, max: 0.9, live: (_k, m) => !!m?.microMakerEnabled },
    microMakerMinHoursToClose: { min: 0.5, max: 24, live: (_k, m) => !!m?.microMakerEnabled }
  }
}

/** Pure: which proposals get applied, which are recorded with a reason. Exported for tests. */
export function planParameterChanges(
  proposals: ParameterProposal[],
  kalshi: AutoTraderConfig,
  minis: Partial<Record<'polymarket-us', MiniAutoConfig>>,
  autoApply: boolean,
  autoApplyLive = false
): { apply: { target: 'kalshi' | 'polymarket-us'; key: string; from: unknown; to: number }[]; skipped: { target: string; key: string; reason: string }[] } {
  const apply: { target: 'kalshi' | 'polymarket-us'; key: string; from: unknown; to: number }[] = []
  const skipped: { target: string; key: string; reason: string }[] = []
  for (const p of proposals) {
    // A null or non-object element used to throw here, fail the whole review and burn its three retries.
    if (!p || typeof p !== 'object') continue
    if (!autoApply) {
      skipped.push({ target: p.target, key: p.key, reason: 'auto-apply disabled' })
      continue
    }
    if (p.target !== 'kalshi' && p.target !== 'polymarket-us') {
      skipped.push({ target: p.target, key: p.key, reason: 'target not eligible' })
      continue
    }
    // A plain lookup makes `constructor`, `__proto__`, `toString`, `hasOwnProperty` and `valueOf` truthy
    // bounds with undefined min/max, which then get written onto the config as junk (audit B-47).
    const table = PARAM_BOUNDS[p.target]
    const bound = Object.prototype.hasOwnProperty.call(table, p.key) ? table[p.key] : undefined
    if (!bound) {
      skipped.push({ target: p.target, key: p.key, reason: 'not in the allow-list' })
      continue
    }
    if (p.target === 'kalshi' && Object.prototype.hasOwnProperty.call(REGISTRATION_FIXED, p.key)) {
      skipped.push({ target: p.target, key: p.key, reason: `fixed by ${REGISTRATION_FIXED[p.key]}; recorded for the maintainer` })
      continue
    }
    // Number(true) is 1 and Number([3]) is 3: only a number, or a string that is one, is a value.
    const v = typeof p.value === 'number' ? p.value : typeof p.value === 'string' && p.value.trim() !== '' ? Number(p.value) : NaN
    if (!Number.isFinite(v)) {
      skipped.push({ target: p.target, key: p.key, reason: 'not numeric' })
      continue
    }
    if (v < bound.min || v > bound.max) {
      skipped.push({ target: p.target, key: p.key, reason: `outside bounds [${bound.min}, ${bound.max}]` })
      continue
    }
    const mini = p.target === 'polymarket-us' ? minis['polymarket-us'] : undefined
    if (!autoApplyLive && bound.live(kalshi, mini)) {
      skipped.push({ target: p.target, key: p.key, reason: 'strategy is live; recorded for the operator' })
      continue
    }
    const from = p.target === 'kalshi' ? (kalshi as unknown as Record<string, unknown>)[p.key] : (mini as unknown as Record<string, unknown> | undefined)?.[p.key]
    if (from === v) {
      skipped.push({ target: p.target, key: p.key, reason: 'unchanged' })
      continue
    }
    apply.push({ target: p.target, key: p.key, from, to: v })
  }
  return { apply, skipped }
}

/**
 * Periods the record must not be read as evidence; the prose copy with the rationale is
 * docs/DEGRADED-WINDOWS.md and the read scripts use scripts/backtests/degraded.py. Keep the three in step.
 */
export const DEGRADED_WINDOWS = [
  {
    id: 1,
    scope: 'execution',
    from: '2026-09-12T12:46Z',
    to: '2026-09-17T08:07Z',
    what: 'Kalshi order path slow (account reads before every order) and lead-lag sized for seven independent coins on one 15-minute window; -$31.28 in 90 minutes on 09-13, daily kill switch tripped',
    ended: 'round 115: read/write rate lanes, cached position count, reserve-inside/submit-outside'
  },
  {
    id: 2,
    scope: 'calibration',
    from: null,
    to: '2026-09-18T13:34Z',
    what: 'netCentsOf divided an already-per-contract fee by the contract count again, so calibration readings before the fix understated fees (dollar P&L unaffected)',
    ended: 'v27 migration cleared the calibration accumulators (CALIB_CLEARED_AT)'
  }
] as const

export class NightlyReview {
  private running = false
  private last: ReviewRecord | undefined

  constructor(
    private readonly settings: () => Pick<AutoTraderConfig, 'nightlyReviewEnabled' | 'nightlyReviewHourUtc' | 'alertWebhookUrl'>,
    private readonly userData: string,
    private readonly log: (s: string) => void = console.log
  ) {
    try {
      const p = join(this.dir(), 'latest.json')
      if (existsSync(p)) this.last = JSON.parse(readFileSync(p, 'utf8')) as ReviewRecord
    } catch {
      // none yet
    }
  }

  private dir(): string {
    return join(this.userData, 'reviews')
  }

  status(): { at?: number; date?: string; summary?: string; applied?: number; skipped?: number; error?: string; model?: string } {
    if (!this.last) return {}
    return { at: this.last.at, date: this.last.date, summary: this.last.summary, applied: this.last.applied.length, skipped: this.last.skipped.length, error: this.last.error, model: this.last.model }
  }

  /** Run when the configured UTC hour has passed today and no review exists for today. */
  async runIfDue(): Promise<void> {
    const cfg = this.settings()
    if (!(cfg.nightlyReviewEnabled ?? true)) return
    const now = new Date()
    const today = now.toISOString().slice(0, 10)
    if (now.getUTCHours() < (cfg.nightlyReviewHourUtc ?? 6)) return
    if (this.last?.date === today) {
      // A failed attempt (model down, key missing) retries every 2 hours, at
      // most three attempts per day; a successful review is final for the day.
      if (!this.last.error) return
      if (Date.now() - this.last.at < 2 * 3600_000) return
      if ((this.last.attempts ?? 1) >= 3) return
    }
    await this.run()
  }

  async run(): Promise<ReviewRecord | undefined> {
    if (this.running) return this.last
    this.running = true
    const at = Date.now()
    const date = new Date(at).toISOString().slice(0, 10)
    const rec: ReviewRecord = {
      at,
      date,
      summary: '',
      healthFlags: [],
      findings: [],
      parameterProposals: [],
      experimentProposals: [],
      codeProposals: [],
      applied: [],
      skipped: [],
      attempts: (this.last?.date === date ? this.last.attempts ?? 1 : 0) + 1
    }
    try {
      const packet = await operationsPacket(this.userData)
      rec.model = REVIEW_MODEL
      const start = Date.now()
      const result = await reviewOperations(packet)
      rec.latencyMs = Date.now() - start
      rec.summary = result.summary
      rec.healthFlags = result.healthFlags
      rec.findings = result.findings
      this.log('[review] ' + date + ' via ' + REVIEW_MODEL + ' (report only), operational flags ' + rec.healthFlags.length)
      const url = this.settings().alertWebhookUrl
      if (url) void sendAlert(url, `Oracle Trader — nightly review ${date}`, `${rec.summary}\nOperational checks requiring attention: ${rec.healthFlags.join(', ') || 'none'}`)
    } catch (e) {
      rec.error = e instanceof Error ? e.message : String(e)
      this.log('[review] failed: ' + rec.error)
    } finally {
      try {
        mkdirSync(this.dir(), { recursive: true })
        writeFileAtomic(join(this.dir(), `${date}.json`), JSON.stringify(rec, null, 2))
        writeFileAtomic(join(this.dir(), 'latest.json'), JSON.stringify(rec, null, 2))
        writeFileAtomic(join(this.dir(), `${date}.md`), renderMarkdown(rec))
      } catch (e) {
        this.log('[review] could not write review file: ' + (e instanceof Error ? e.message : String(e)))
      }
      this.last = rec
      this.running = false
    }
    return rec
  }
}

function renderMarkdown(r: ReviewRecord): string {
  const lines: string[] = [`# Nightly review — ${r.date}`, '', r.error ? `**Error:** ${r.error}` : r.summary, '']
  if (r.model) lines.push(`Model: ${r.model} (${r.latencyMs ?? 0} ms)`, '')
  if (r.healthFlags.length) lines.push('## Health flags', ...r.healthFlags.map((f) => `- ${f}`), '')
  if (r.findings.length) lines.push('## Findings', ...r.findings.map((f) => `- [${f.severity}] **${f.topic}** — ${f.evidence}`), '')
  if (r.applied.length) lines.push('## Parameter changes applied', ...r.applied.map((a) => `- ${a.target}.${a.key}: ${String(a.from)} → ${String(a.to)}`), '')
  if (r.skipped.length) lines.push('## Proposals filed (not applied)', ...r.skipped.map((s) => `- ${s.target}.${s.key}: ${s.reason}`), '')
  if (r.experimentProposals.length) lines.push('## Experiments proposed', ...r.experimentProposals.map((e) => `- **${e.title}** — ${e.hypothesis}; design: ${e.design}; metric: ${e.metric}; stop: ${e.stopRule}`), '')
  if (r.codeProposals.length) lines.push('## Code proposals (for a maintenance session)', ...r.codeProposals.map((c) => `- **${c.title}** — ${c.whereToLook}: ${c.rationale}`), '')
  return lines.join('\n')
}
