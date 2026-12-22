import { useEffect, useState } from 'react'
import type { TestBoard as Board, TestRow, TestStatus } from '../../shared/testBoard'

const LABEL: Record<TestStatus, string> = { attention: 'Needs attention', live: 'Live', running: 'Running', paused: 'Paused', ended: 'Ended' }
const GROUPS: TestStatus[] = ['attention', 'live', 'running', 'paused', 'ended']

function ago(t: number | undefined, now: number) {
  if (t === undefined) return ''
  const m = Math.max(0, Math.floor((now - t) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return m + ' min ago'
  if (m < 48 * 60) return Math.floor(m / 60) + ' h ago'
  return Math.floor(m / 1440) + ' days ago'
}
const shortDate = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function Row({ row, now }: { row: TestRow; now: number }) {
  return <li>
    <div className="tests-name"><span>{row.name}</span><span className="tests-venue">{row.venue}</span></div>
    <div className="muted">{row.detail}{row.lastAt !== undefined && <span className="tests-ago"> · {ago(row.lastAt, now)}</span>}</div>
  </li>
}

/** Every test and recorder, on every tab. Nothing here is collapsed or filtered by venue. */
export default function TestBoard() {
  const [board, setBoard] = useState<Board>(), [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    const update = () => void window.api.settings.testBoard()
      .then(b => { if (active) { setBoard(b); setError(false) } })
      .catch(() => { if (active) setError(true) })
    update()
    const timer = setInterval(update, 30_000)
    return () => { active = false; clearInterval(timer) }
  }, [])
  return <section className="panel tests" aria-label="Tests and recorders">
    <h2>Tests and recorders</h2>
    {error && <p role="alert">Could not read the test list. Retrying…</p>}
    {!board ? !error && <p className="muted">Loading…</p> : <>
      {GROUPS.map(g => {
        const rows = board.rows.filter(r => r.status === g)
        return rows.length > 0 && <div key={g} className="tests-group" data-status={g}>
          <h3>{LABEL[g]} <span>{rows.length}</span></h3>
          <ul>{rows.map(r => <Row key={r.id} row={r} now={board.at} />)}</ul>
        </div>
      })}
      <div className="tests-group" data-status="due">
        <h3>Dated checks <span>{board.due.length}</span></h3>
        {board.dueError && <p role="alert">{board.dueError}</p>}
        <ul>{board.due.map(d => <li key={d.id}>
          <div className="tests-name"><span>{d.what}</span><span className={d.overdue ? 'bt-neg' : 'tests-venue'}>{d.overdue ? 'Overdue ' : ''}{shortDate(d.due)}</span></div>
        </li>)}</ul>
      </div>
    </>}
  </section>
}
