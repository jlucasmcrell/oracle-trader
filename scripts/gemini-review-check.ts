// Tests the same model and validation as the scheduled review without replacing its records.
// Use "node scripts/tests/run.cjs scripts/gemini-review-check.ts [--health]".
import { join } from 'node:path'
import { operationsPacket, reviewOperations, REVIEW_MODEL, type OperationsPacket } from '../src/main/intelligence/operationsReview'

async function main() {
  const live = process.argv.includes('--health')
  const packet: OperationsPacket = live ? await operationsPacket(join(process.env.APPDATA!, 'oracle-trader')) : {
    scanner: 'current', leadLagScanner: 'current', kalshiSync: 'current', usSync: 'stale',
    usCashCheck: 'unknown', gatewaySync: 'current', paperScanner: 'current'
  }
  const report = await reviewOperations(packet, row => {
    const { status, durationMs, promptTokens, completionTokens, reportedCostUsd } = row
    console.log(JSON.stringify({ model: REVIEW_MODEL, live, status, durationMs, promptTokens, completionTokens, reportedCostUsd }))
  })
  console.log(JSON.stringify({ packet, report }))
}
main().catch(e => { console.error(e.message); process.exitCode = 1 })
