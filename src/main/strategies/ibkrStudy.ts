import type { IbkrLabConfig, IbkrLabState } from '../../shared/ibkrLab'
import type { LabSignal } from './ibkrSignals'

export const SPOT_STUDY = 'ibkr-spot-20261221'
export const SPOT_START = Date.parse('2026-12-21T00:00:00-05:00')
export const SPOT_READ = Date.parse('2027-03-21T00:00:00-04:00')
export const studyWindow = (t: number) => t >= SPOT_START && t < SPOT_READ
export const studyArm = (name: string) => name === 'spot-first' || name === 'settle-control'

export function requirePaper(config: IbkrLabConfig) {
  if (config.mode !== 'paper' || config.liveStrategies.length || config.contracts !== 1 ||
      config.maxDailyLoss !== 10 || config.maxOpenPerStrategy !== 4 || config.maxLiveCost !== 1.5)
    throw new Error('The recovered IBKR study is paper-only with fixed risk limits.')
}

export function validateStudy(s: IbkrLabState) {
  if (s.paperStudy === undefined) return
  if (s.paperStudy !== SPOT_STUDY || s.live.length ||
      s.orders.some(o => !studyArm(o.strategy) || o.quantity !== 1 || !studyWindow(o.createdAt)))
    throw new Error('Invalid IBKR study state')
  requirePaper(s.config)
}

// The existing deterministic control gets the same candidate markets, without
// knowing spot direction. Each side must independently fill on a later quote.
export function studySignals(signals: LabSignal[], now: number): LabSignal[] {
  if (!studyWindow(now)) return []
  const candidates = new Set(signals.filter(s => s.strategy === 'spot-first').map(s => s.marketId))
  const controls = new Set(signals.filter(s => s.strategy === 'settle-control').map(s => s.marketId))
  return signals.filter(s => studyArm(s.strategy) && candidates.has(s.marketId) && controls.has(s.marketId))
}

// The regular scorecard cannot pool the exploratory ledger with the prospective
// sample. Only the date-locked study reader reports that sample, including after
// the read date. Avoid exposing its result indirectly through cash or notes.
export function archiveForDisplay(s: IbkrLabState): IbkrLabState {
  if (!s.paperStudy) return s
  const positions = s.positions.filter(p => p.openedAt < SPOT_START)
  const trades = s.trades.filter(t => t.openedAt < SPOT_START)
  const cash = Object.fromEntries(Object.keys(s.cash).map(k => [k, 1000]))
  for (const t of trades) cash[t.strategy] += t.net
  for (const p of positions) cash[p.strategy] -= p.entry * p.quantity + p.entryFee
  const notes = Object.fromEntries(Object.entries(s.notes).filter(([k]) => k.startsWith('_')))
  notes._study = 'Paper only. Archived results shown. Fresh spot-first and settlement control read separately on March 21, 2027.'
  return {...s, trades, positions, cash, notes, orders: [], cappedDays: {}}
}
