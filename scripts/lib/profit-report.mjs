import { join } from 'node:path'
import { settle, totals } from './leadlag-history.mjs'
import { adjustments, archive, check, costs, json, nyDate, reconciled, settlements, sum, validDate } from './profit-inputs.mjs'

// The historical estimate is only for the audited September 2026 cohort. It is never added to statement profit.
function septemberBaseline(fills) {
  const sep = fills.filter(f => nyDate(f.timestamp).startsWith('2026-09'))
  const later = sep.filter(f => nyDate(f.timestamp) > '2026-09-15')
  const [first, ...rest] = later
  if (sep.length !== 509 || later.length !== 77 || nyDate(first.timestamp) !== '2026-09-22' ||
      first.marketId !== 'aec-wnba-gsv-por-2026-09-22' || first.outcome !== 'NO' ||
      new Set(rest.map(f => f.marketId)).size !== 70 || !later.every(f => f.side === 'buy') ||
      !rest.every(f => f.fee === 0 && nyDate(f.timestamp) >= '2026-09-23' && nyDate(f.timestamp) <= '2026-09-28')) return null
  // Sources and scope in docs/PROFIT-REPORT.md. The final resolution subtotal was rounded to cents.
  const estimate = -20.86065 + first.shares * (1 - first.price) - first.fee - 5.52
  return {
    estimatedTradingUsd: estimate, dec20CashUsd: 38.79, previouslyKnownFundingUsd: 60.71,
    dec20CashLessKnownFundingUsd: 38.79 - 60.71, dec20UnexplainedUsd: 38.79 - 60.71 - estimate
  }
}

const close = (a, b) => Math.abs(a - b) <= 0.005000001
function statementNet(statement, fills, day) {
  const s = statement
  check(s && validDate(s.through) && s.through <= day && s.openPositions === 0 &&
    s.complete === true && s.currency === 'USD' && s.fills === fills.length && fills.length >= 509 &&
    s.through >= nyDate(fills.at(-1).timestamp) && Array.isArray(s.funding) && s.funding.length &&
    Number.isFinite(s.closingCash) && Number.isFinite(s.realizedAfterFees),
  'Polymarket US statement must document a complete flat USD account and cover all archived executions')
  const ids = new Set()
  for (const entry of s.funding) {
    check(typeof entry.id === 'string' && entry.id.trim() && !ids.has(entry.id) &&
      ['deposit', 'withdrawal', 'bonus', 'transfer'].includes(entry.kind) &&
      Number.isFinite(entry.usd) && entry.usd !== 0 &&
      (entry.kind === 'transfer' || (entry.kind === 'withdrawal') === (entry.usd < 0)),
    'Invalid or duplicate outside funding entry')
    ids.add(entry.id)
  }
  const funding = sum(s.funding, e => e.usd)
  check(close(s.closingCash - funding, s.realizedAfterFees), 'Statement cash and realized result do not reconcile')
  return { source: 'operator-statement', through: s.through, fundingUsd: funding, netUsd: s.realizedAfterFees }
}

export function polyResult({ fills, status }, snapshot, manual, now) {
  const baseline = septemberBaseline(fills)
  const day = nyDate(now)
  const checks = {
    reconcilerCurrent: reconciled(status, now),
    snapshotCurrent: Number.isSafeInteger(snapshot?.at) && snapshot.at <= now &&
      now - snapshot.at < 8 * 3600_000 && snapshot.at >= fills.at(-1)?.timestamp,
    ledgerVerified: snapshot?.pnl?.available === true && snapshot.pnl.source === 'cash-ledger',
    coversFills: fills.length >= 509 && snapshot?.pnl?.fills === fills.length,
    cashConsistent: false
  }
  const p = snapshot?.pnl
  if (p && Number.isInteger(snapshot.openPositions) && snapshot.openPositions >= 0 &&
      [snapshot.balance, snapshot.funding, p.realizedPnl, p.openCostBasis, p.cashDifference, p.fees].every(Number.isFinite)) {
    checks.cashConsistent = close(p.cashDifference, 0) && p.openCostBasis >= 0 &&
      (snapshot.openPositions > 0 || close(p.openCostBasis, 0)) &&
      close(snapshot.balance + p.openCostBasis - snapshot.funding, p.realizedPnl) &&
      close(p.fees, sum(fills, f => f.fee))
  }
  let selected = null
  if (Object.values(checks).every(Boolean)) {
    selected = { source: 'cash-ledger', through: nyDate(snapshot.at), fundingUsd: snapshot.funding,
      openCostBasisUsd: p.openCostBasis, netUsd: p.realizedPnl }
  }
  if (manual !== undefined) {
    const input = statementNet(manual, fills, day)
    if (selected) check(close(selected.netUsd, input.netUsd), 'Polymarket US statement conflicts with cash ledger')
    else selected = input
  }
  const bridge = baseline && selected && fills.length === 509 ? {
    fundingChangeFromEarlierRecordUsd: selected.fundingUsd - baseline.previouslyKnownFundingUsd,
    pnlChangeFromSeptemberEstimateUsd: selected.netUsd - baseline.estimatedTradingUsd
  } : null
  return { status, checks, selected, september2026: baseline, bridge }
}

export function profitReport(files, now) {
  const book = adjustments(files.ledger)
  const k = archive(files.dir, 'kalshi')
  check(k.fills.length, 'Empty Kalshi archive')
  const { rows, unsettled, unsettledCost } = settle(k.fills, settlements(files.settlements))
  const all = totals(rows)
  const day = nyDate(now)
  const polyArchive = archive(files.dir, 'polymarket-us')
  const first = Math.min(k.fills[0].timestamp, polyArchive.fills[0]?.timestamp ?? Infinity)
  const expenses = costs(files.dir, book, nyDate(first), day).summary
  const poly = polyResult(polyArchive,
    json(join(files.dir, 'polyus-ledger-summary.json'), true), book.polyUsStatement, now)
  const ib = json(join(files.dir, 'fill-reconciler-ibkr.json'), true)
  const warnings = []
  if (!reconciled(k.status, now)) warnings.push('Kalshi archive or reconciler is incomplete or stale')
  if (unsettled) warnings.push('Kalshi fills missing settlements are excluded. Refresh the separate settlement cache.')
  if (!expenses.complete) warnings.push('Incremental expense coverage is unconfirmed. Missing provider charges and overhead remain unknown.')
  if (!poly.selected) warnings.push('No reconciled Polymarket US total. Historical estimates are excluded from combined results.')
  if (poly.selected?.through < day) warnings.push('Polymarket US statement ends before today.')
  warnings.push('IBKR is outside the combined subtotal. Check broker records for any unrecorded or external activity.')
  const net = rows.length && poly.selected && reconciled(k.status, now) ? all.net + poly.selected.netUsd : null
  return {
    asOf: new Date(now).toISOString(), unit: 'USD', warnings,
    kalshi: {
      status: k.status, firstFill: new Date(k.fills[0].timestamp).toISOString(),
      lastFill: new Date(k.fills.at(-1).timestamp).toISOString(), unsettled, unsettledCost,
      leadLag: totals(rows.filter(r => r.leadlag)), other: totals(rows.filter(r => !r.leadlag)), settled: all
    },
    polymarketUs: poly,
    ibkr: { locallyIngested: ib?.ingested ?? null, lastSuccessfulReconciliation: ib?.lastRunAt ?? null, netUsd: null },
    expenses,
    combinedKalshiAndPolyRealized: {
      afterVenueFeesUsd: net,
      afterKnownExpensesUsd: net === null ? null : net - expenses.knownUsd,
      afterAllIncrementalExpensesUsd: net === null || !expenses.complete ? null : net - expenses.knownUsd
    }
  }
}
