// Manual, read-only. The calendar guard runs before opening any execution or settlement file.
import { join } from 'node:path'
import { statSync } from 'node:fs'
import { DAYS, END, START, grade } from './lib/leadlag-size.mjs'
import { adjustments, archive, costs, lines, paths, print, settlements } from './lib/profit-inputs.mjs'

const now = Date.now()
const phase = now < START ? 'NOT_STARTED' : now < END ? 'COLLECTING' : 'READ_DUE'
const calendar = { phase, from: DAYS[0], through: DAYS.at(-1), readAt: new Date(END).toISOString() }
try {
  const files = paths(true)
  if (files.health) {
    const names = ['order-journal.jsonl', 'leadlag-dislocations.jsonl', 'fill-reconciler-kalshi.json.fills.jsonl',
      'fill-reconciler-kalshi.json']
    const health = {}
    for (const name of names) {
      const info = statSync(join(files.dir, name), { throwIfNoEntry: false })
      health[name] = info?.size ? info.mtime.toISOString() : 'MISSING_OR_EMPTY'
    }
    print({ ...calendar, lastWrites: health })
    if (Object.values(health).includes('MISSING_OR_EMPTY')) process.exitCode = 2
  } else if (now < END) {
    print({ ...calendar, verdict: 'LOCKED' })
    process.exitCode = 2
  } else {
    const book = adjustments(files.ledger)
    print(grade({
      ...archive(files.dir, 'kalshi'),
      outcomes: settlements(files.settlements),
      journal: lines(join(files.dir, 'order-journal.jsonl')),
      signals: lines(join(files.dir, 'leadlag-dislocations.jsonl')),
      costs: costs(files.dir, book, DAYS[0], DAYS.at(-1)),
      review: book.sizeReview
    }, now))
  }
} catch (error) {
  print({ ...calendar, verdict: now >= END ? 'INCONCLUSIVE' : 'LOCKED', reason: error.message })
  process.exitCode = 2
}
