// One explicit, exclusive initialization. No orders, credential access or updates to another wallet.
// Run using node scripts/tests/run.cjs scripts/polyus-day-start.ts [--start] before the app starts.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startDay } from '../src/main/strategies/polyusDay'

const root = join(process.env.APPDATA!, 'oracle-trader')
const file = join(root, 'polyus-btc-day.json')
const summary = JSON.parse(readFileSync(join(root, 'polyus-ledger-summary.json'), 'utf8'))
const now = Date.now()
if (existsSync(file) || existsSync(file + '.lastgood')) throw Error('Existing session preserved')
if (summary.pnl?.source !== 'cash-ledger' || summary.pnl.available !== true || summary.openPositions !== 0 ||
    !Number.isSafeInteger(summary.at) || summary.at > now || now - summary.at > 30 * 60_000 ||
    !Number.isFinite(summary.balance) || Math.round(100 * summary.balance) !== 3879) {
  throw Error('The current verified US cash balance must match the approved $38.79')
}
const account = startDay(now, Math.round(summary.balance * 100) / 100)
const start = process.argv[3] === '--start'
if (start) {
  const fd = openSync(file, 'wx')
  try { writeFileSync(fd, JSON.stringify(account)); fsyncSync(fd) } finally { closeSync(fd) }
}
console.log(start ? 'Paper account initialized' : 'Preview only', account.startingCash,
  new Date(account.started).toISOString(), new Date(account.stopAt).toISOString())
