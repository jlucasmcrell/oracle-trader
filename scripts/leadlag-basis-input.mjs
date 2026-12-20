// Prepare the weekly basis read from the existing reconciled archive.
// No authenticated requests, venue exports, order identifiers or model calls.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { archive, check, paths, reconciled, settlements } from './lib/profit-inputs.mjs'
import { isLeadLag } from './lib/leadlag-history.mjs'
import { REPO } from './lib/repo-root.mjs'

const files = paths()
const { fills, status } = archive(files.dir, 'kalshi')
const now = Date.now()
check(reconciled(status, now), 'Wait for a successful Kalshi fill refresh.')
const outcomes = settlements(files.settlements)
const results = new Map()
// Extra day covers the last incomplete collector interval and the leading edge of the window.
const records = fills.filter(f => isLeadLag(f) && f.timestamp >= now - 8*86400_000).map(f => {
  const ticker = f.marketId, side = f.outcome.toLowerCase(), payout = outcomes[ticker]
  check(payout === 0 || payout === 1, 'Refresh the settlement cache or wait for final Kalshi outcomes.')
  const result = payout === 1 ? 'yes' : 'no'
  const r = results.get(ticker) ?? { ticker, market_result:result, yes_count_fp:0, no_count_fp:0,
    yes_total_cost_dollars:0, no_total_cost_dollars:0, revenue:0, fee_cost:0 }
  r[side+'_count_fp'] += f.shares
  r[side+'_total_cost_dollars'] += f.price*f.shares
  if (side === result) r.revenue += 100*f.shares
  r.fee_cost += f.fee
  results.set(ticker,r)
  return { market_ticker:ticker, created_time:new Date(f.timestamp).toISOString(), side,
    count_fp:f.shares, fee_cost:f.fee, yes_price_dollars:side==='yes'?f.price:1-f.price,
    no_price_dollars:side==='no'?f.price:1-f.price }
})
check(records.length, 'No recent lead-lag fills.')
const dir = join(REPO,'data','leadlag-basis')
mkdirSync(dir,{recursive:true})
writeFileSync(join(dir,'owned.json'),JSON.stringify({at:new Date(now),fills:records,settlements:[...results.values()]}))
console.log(records.length,'recent fills prepared across',results.size,'markets.')
