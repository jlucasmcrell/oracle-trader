import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPolyDayAccount, startDay } from '../../src/main/strategies/polyusDay'

async function run() {
  const root = mkdtempSync(join(tmpdir(), 'oracle-poly-account-'))
  const path = join(root, 'polyus-btc-day.json')
  try {
    writeFileSync(join(root, 'poly-paper.json'), JSON.stringify({ startingCash: 1000 }))
    assert.equal(await readPolyDayAccount(root), null)
    const t = Date.UTC(2026, 11, 20, 14, 47)
    const state = startDay(t, 38.79)
    writeFileSync(path, JSON.stringify(state))
    assert.equal((await readPolyDayAccount(root))?.cash, 38.79)
    const snapshot = JSON.stringify({ ...state, cash: 37.87, paired: 21, windows: ['paper-session'],
      lastTick: t + 1000, lastPair: t + 990, lastDepth: t + 985,
      attempts: [
        { status: 'fill', limit: .51, fee: .02, result: 0 },
        { status: 'fill', limit: .37, fee: .02 },
        { status: 'pending' }, { status: 'unknown' }, { status: 'miss' }
      ] })
    writeFileSync(path, snapshot)
    assert.deepEqual(await readPolyDayAccount(root), {
      started: t, stopAt: t + 86400000, startingCash: 38.79, cash: 37.87, open: 1, openCost: .39,
      lastTick: t + 1000, lastPair: t + 990, lastDepth: t + 985, paired: 21, windows: 1
    })
    assert.equal(readFileSync(path, 'utf8'), snapshot)
    writeFileSync(path, JSON.stringify({ ...state, cash: null }))
    await assert.rejects(readPolyDayAccount(root), /Invalid Bitcoin/)
    writeFileSync(path, '{')
    await assert.rejects(readPolyDayAccount(root), /Cannot read/)
    console.log('Verified standalone paper wallet display, separate balances, unresolved cost and read-only IPC fields.')
  } finally { rmSync(root, { recursive: true, force: true }) }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
