/** One line on the Tests panel. Never carries an interim result of a test whose read date has not come. */
export type TestStatus = 'attention' | 'live' | 'running' | 'paused' | 'ended'
export interface TestRow {
  id: string
  name: string
  venue: 'Kalshi' | 'Polymarket' | 'IBKR' | 'Other'
  status: TestStatus
  detail: string
  /** When this last wrote or checked anything, ms. */
  lastAt?: number
}
export interface TestBoard {
  at: number
  rows: TestRow[]
  /** Dated checks someone has to run, from docs/reads.json. */
  due: { id: string; what: string; due: string; overdue: boolean }[]
  /** Set when the schedule file could not be read, so an empty list never looks like "nothing due". */
  dueError?: string
}
