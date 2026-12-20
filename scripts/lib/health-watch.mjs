// Shared checks for the sentinel and dashboard. Never display raw account errors or experimental results.
import fs from 'node:fs'
import path from 'node:path'

const MIN = 60_000
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const valid = (time, now) => Number.isFinite(time) && time > 0 && time <= now + MIN

export function checkRuntime({ dir, repo, now = Date.now(), gateway, backupDir = process.env.ORACLE_STATE_BACKUP_DEST || 'D:/oracle-trader-backup' }) {
  const user = name => read(path.join(dir, name))
  const findings = [], clocks = []
  const issue = (key, title) => findings.push({ key, title })
  const check = (key, name, time, minutes, enabled = true) => {
    const ageMin = valid(time, now) ? Math.max(0, Math.floor((now - time) / MIN)) : null
    clocks.push({ name, ageMin })
    if (enabled && (ageMin === null || ageMin >= minutes)) issue(key, name + (ageMin === null ? ' missing or invalid' : ` stale (${ageMin} min)`))
  }
  const auto = user('kalshi-auto.json')
  const armed = !!(auto?.config?.enabled && auto.config.liveArmed && !auto.config.dryRun)
  if (!auto?.config || !auto?.state) issue('auto-unreadable', 'Auto-trader ledger missing or invalid')
  check('auto-scan', 'Auto-trader scan', auto?.state?.lastScanAt, 15, !!auto?.config?.enabled)
  check('leadlag-scan', 'Lead-lag scan', user('leadlag.json')?.lastScanAt, 5, armed && !!auto.config.leadLagLiveEnabled)
  for (const [venue, label] of [['kalshi','Kalshi'],['polymarket-us','Polymarket US'],['ibkr','IBKR']]) {
    const rec = user('fill-reconciler-' + venue + '.json')
    const required = armed && (venue !== 'ibkr' || gateway === 'up')
    check('fills-' + venue, label + ' fill reconciliation', rec?.lastRunAt, 15, required)
    if (required && rec && (rec.completeness === 'partial' || rec.lastError))
      issue('fill-error-' + venue, label + ' fill reconciliation ' + (rec.lastError ? 'failed' : 'is incomplete'))
  }
  const cash = user('polyus-ledger-summary.json')
  check('us-cash', 'Polymarket US cash replay', cash?.pnl?.available && cash.pnl.source === 'cash-ledger' ? cash.at : null, 8*60, armed)
  const lab = user('ibkr-lab.json')
  if (!lab?.config || !Array.isArray(lab.positions) || !Array.isArray(lab.trades) || !Array.isArray(lab.orders) || !Array.isArray(lab.live) || !lab.cash)
    issue('ibkr-invalid', 'IBKR lab ledger missing or invalid. Preserve older backups.')
  else if (lab.config.enabled) {
    if (lab.paperStudy && (lab.config.mode !== 'paper' || lab.config.liveStrategies?.length !== 0))
      issue('ibkr-mode', 'IBKR recovery study is outside paper mode')
    check('ibkr-scan', 'IBKR lab scan', lab.lastScanAt, 15, gateway === 'up')
    if (gateway === 'up' && lab.lastError) issue('ibkr-lab-error', 'IBKR lab reports a scan error despite an open Gateway port')
  }
  if (now >= Date.parse('2026-12-21T05:00:00Z') && now < Date.parse('2027-02-19T05:00:00Z')) {
    const k = user('polyus-k15-execution-health.json')
    check('k15-loop', 'BTC execution recorder', k?.at, 5)
    check('k15-depth', 'BTC US depth', k?.lastDepthAt, 10)
    check('k15-pair', 'BTC paired quotes', k?.lastPairedAt, 20)
  }
  const backup = read(path.join(backupDir, 'status.json'))
  check('backup-stale', 'Hourly backup', backup?.at * 1000, 180)
  if (backup && backup.ok !== true) issue('backup-failed', 'Last backup did not pass verification')
  let newest = 0
  try {
    const folder = path.join(repo, 'data/cull-gate')
    for (const file of fs.readdirSync(folder).filter(n => /^report-\d{8}\.txt$/.test(n))) {
      const st = fs.statSync(path.join(folder, file))
      if (st.size) newest = Math.max(newest, st.mtimeMs)
    }
  } catch { /* missing folder has no report */ }
  check('weekly-cull', 'Weekly CullGate report', newest, 8*24*60)
  const reads = read(path.join(repo, 'docs/reads.json'))?.reads
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone:'America/New_York' })
  const due = Array.isArray(reads) ? reads.filter(r => !r.done && typeof r.due === 'string' && r.due <= today)
    .sort((a,b) => b.due.localeCompare(a.due)).map(r => ({ id:r.id, due:r.due })) : []
  if (!Array.isArray(reads)) issue('reads-invalid', 'Registered read schedule is missing or invalid')
  if (due.length) issue('reads-due', `${due.length} registered reads due. Newest: ${due.slice(0,3).map(r => r.id).join(', ')}`)
  return { findings, clocks, due }
}

export async function probeStatus(request = fetch, now = Date.now()) {
  try {
    const res = await request('http://127.0.0.1:8787/status.json', { signal:AbortSignal.timeout(5000), redirect:'error' })
    if (res.status === 401) return 'protected'
    if (!res.ok) return 'error'
    const s = await res.json()
    const time = Date.parse(s.at)
    return valid(time,now) && now - time < 2*MIN && s.app && Array.isArray(s.liveArms) ? 'ok' : 'invalid'
  } catch (e) { return e.cause?.code === 'ECONNREFUSED' ? 'absent' : 'unreachable' }
}

export function shouldReviveStatus(probe, pids, last, now) {
  return probe === 'absent' && Array.isArray(pids) && !pids.length && now - last >= 30*MIN
}

// Low credit is actionable only if a remaining feature used the router. Old
// nightly-review rows do not establish demand after the switch to Gemini.
export function activeRouterUsage(dir, now) {
  const since = now - 7 * 86400_000
  for (let i=0; i<=7; i++) {
    const day = new Date(now - i*86400_000).toISOString().slice(0,10)
    const file = path.join(dir,'model-usage',day+'.jsonl')
    try {
      for (const line of fs.readFileSync(file,'utf8').split('\n')) {
        if (!line.trim()) continue
        const r = JSON.parse(line)
        if (r.providerHost === 'openrouter.ai' && r.caller !== 'nightly-review' && r.timestamp >= since) return true
      }
    } catch (e) {
      if (e.code !== 'ENOENT') return true // keep credit monitoring if data is unreadable
    }
  }
  return false
}
