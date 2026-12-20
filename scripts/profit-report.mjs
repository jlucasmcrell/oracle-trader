// Offline, read-only. See docs/PROFIT-REPORT.md.
import { paths, print } from './lib/profit-inputs.mjs'
import { profitReport } from './lib/profit-report.mjs'

try {
  print(profitReport(paths(), Date.now()))
} catch (error) {
  console.error('Profit report unavailable. ' + error.message)
  process.exitCode = 2
}
