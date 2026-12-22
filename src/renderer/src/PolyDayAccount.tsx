import { useEffect, useState } from 'react'
import type { PolyDayAccount } from '../../shared/polyPaper'

type Snapshot = { data?: PolyDayAccount | null; error?: boolean; now: number }
const dollars = (n: number) => '$' + n.toFixed(2)
const eastern = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York'
})
const time = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'America/New_York'
})

/** Both account views share one poll of the saved paper balance. */
export function usePolyDayAccount(active: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({ now: Date.now() }))
  useEffect(() => {
    if (!active) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const data = await window.api.settings.polyDayAccount()
        if (!disposed) setSnapshot({ data, now: Date.now() })
      } catch {
        if (!disposed) setSnapshot({ error: true, now: Date.now() })
      }
      if (!disposed) timer = setTimeout(update, 5000)
    }
    void update()
    return () => { disposed = true; clearTimeout(timer) }
  }, [active])
  return snapshot
}

/** The account takes official results for one hour after it stops (polyusDay.ts). After that nothing can settle it. */
const SETTLE_MS = 3_600_000

function status(s: PolyDayAccount, now: number) {
  if (now < s.started) return 'Scheduled'
  if (now >= s.stopAt) return s.open && now < s.stopAt + SETTLE_MS ? 'Awaiting settlement' : 'Ended'
  if (!s.lastTick) return 'Starting'
  if (now - s.lastTick > 75_000) return 'Updates delayed'
  if (!s.lastDepth || now - s.lastDepth > 90_000) return 'Waiting for depth'
  if (s.stopAt < now - now % 900_000 + 900_000) return 'Entries finished'
  if (!s.lastPair || now - s.lastPair > 150_000) return 'Waiting for quotes'
  return 'Running'
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="stat"><span className="stat-label">{label}</span><span className="stat-val">{value}</span></div>
}

export function PolyDayCard({ snapshot, compact = false, onView }: {
  snapshot: Snapshot; compact?: boolean; onView?: () => void
}) {
  const { data: s, now, error } = snapshot
  if (error) return <p role="alert">Bitcoin paper account unavailable. Retrying…</p>
  if (s === null) return null
  if (!s) return <p className="muted">Checking Bitcoin paper account…</p>
  const phase = status(s, now)
  const remaining = Math.max(0, Math.ceil((s.stopAt - now) / 60_000))
  const duration = Math.floor(remaining / 60) + 'h ' + String(remaining % 60).padStart(2, '0') + 'm left'
  const end = eastern.format(s.stopAt) + ' ET'
  const clock = <div className="day-clock">
    <progress aria-label="24-hour paper test elapsed time" max={s.stopAt - s.started}
      value={Math.max(0, Math.min(now, s.stopAt) - s.started)} />
    <div><span>{eastern.format(s.started)} ET</span><span>{end}</span></div>
  </div>
  if (compact) return <div className="day-wallet">
    <div className="acct-mode acct-paper">PAPER · BTC 15 min · 24 hours</div>
    <div className="stat-label">Available paper cash</div>
    <div className="big">{dollars(s.cash)} <span>USD</span></div>
    <div className="acct-stats acct-grid">
      <Stat label="Starting cash" value={dollars(s.startingCash)} />
      <Stat label="Open cost" value={dollars(s.openCost)} />
    </div>
    <p>{s.open} open {s.open === 1 ? 'contract' : 'contracts'} · {phase}</p>
    <div className="muted">{now < s.stopAt ? 'Ends ' : 'Ended '}{end}</div>
    {s.open > 0 && now >= s.stopAt + SETTLE_MS && <p className="muted">The open contracts never received a result, so their payout is not in this balance.</p>}
    <p className="muted">Open cost includes simulated fees. Payouts enter cash after settlement.</p>
  </div>
  return <section className="day-banner" aria-label="Bitcoin 24-hour paper account">
    <div className="day-heading">
      <div><div className="day-label">Paper account · 24 hours</div>
        <h3>Bitcoin · 15-minute markets</h3></div>
      <div className="day-phase" data-running={phase === 'Running'}>{phase}{now >= s.started && remaining > 0 && ' · ' + duration}</div>
    </div>
    <div className="acct-stats day-stats">
      <Stat label="Starting cash" value={dollars(s.startingCash)} />
      <Stat label="Available cash" value={dollars(s.cash)} />
      <Stat label="Open contracts" value={String(s.open)} />
      <Stat label="Markets paired" value={String(s.windows)} />
    </div>
    {clock}
    <div className="day-footer">
      <div className="muted">
        <div>{s.lastPair ? 'Last paired quote ' + time.format(s.lastPair) + ' ET' : 'Waiting for a paired quote'}
          {s.lastTick && ' · Last check ' + time.format(s.lastTick) + ' ET'}</div>
        {s.open > 0 && now >= s.stopAt + SETTLE_MS && <div>The {s.open} open contracts never received a result, so their payout is not in this balance.</div>}
        <div>One simulated contract per fill · No real orders · Results in the 24-hour report</div>
      </div>
      {onView && <button className="ghost" onClick={onView}>View paper account</button>}
    </div>
  </section>
}
