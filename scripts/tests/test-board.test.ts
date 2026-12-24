import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readTestBoard, type BoardLabs } from '../../src/main/strategies/testBoard'
import { startDay } from '../../src/main/strategies/polyusDay'

const NOW = Date.parse('2026-12-22T21:00:00Z'), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR

async function run() {
  const root = mkdtempSync(join(tmpdir(), 'oracle-test-board-')), user = join(root, 'user'), repo = join(root, 'repo')
  const put = (p: string, body: unknown, at = NOW - MIN) => {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body))
    utimesSync(p, at / 1000, at / 1000)
  }
  const health = (at: number, d = at, k = at) => put(join(user, 'polyus-k15-execution-health.json'), { at, lastDepthAt: d, lastPairedAt: k })
  const config = { enabled: true, liveArmed: true, dryRun: false, leadLagLiveEnabled: true }
  const labs: BoardLabs = { poly: { enabled: false, lastScan: NOW - MIN, open: 0, closed: 684 },
    ibkr: { enabled: true, lastScanAt: NOW - 40 * 60 * MIN, lastError: 'IB Gateway unavailable. The paper lab is waiting for login.' } }
  const board = async (l = labs, now = NOW) => {
    const b = await readTestBoard(user, repo, l, now)
    assert.equal(new Set(b.rows.map(r => r.id)).size, b.rows.length, 'one row per test')
    return { ...b, row: (id: string) => b.rows.find(r => r.id === id)! }
  }
  try {
    put(join(user, 'kalshi-auto.json'), { config })
    put(join(user, 'config.json'), { executionMode: 'live' })
    put(join(user, 'leadlag.json'), { lastScanAt: NOW - MIN })
    health(NOW - 2000)
    const t = NOW - 30 * 60 * MIN
    put(join(user, 'polyus-btc-day.json'), { ...startDay(t, 38.79), cash: 37.57, lastTick: t + 86_399_900,
      attempts: [{ status: 'fill', limit: .56, fee: .02 }, { status: 'fill', limit: .52, fee: .02 }] })
    put(join(repo, 'data', 'lategame', 'recorder.log'), 'x')
    put(join(repo, 'data', 'btc-collector', 'a.jsonl'), 'x')
    put(join(repo, 'data', 'brand-new-test', 'rows.jsonl'), 'x')
    put(join(repo, 'data', 'old-thing', 'rows.jsonl'), 'x', NOW - 72 * 60 * MIN)
    put(join(repo, 'data', 'sentinel', 'status.json'), 'x')
    put(join(user, 'surprise-shadow.jsonl'), 'x')
    put(join(user, 'poly-paper.json.quotes-2026-12-22.jsonl'), 'x')
    // The sealed tape is unparseable here on purpose: the board must neither read it nor list it.
    put(join(user, 'polyus-k15-execution.jsonl'), 'SEALED-RESULT')
    put(join(repo, 'docs', 'reads.json'), { reads: [{ id: 'b', due: '2027-02-19', what: 'Later' }, { id: 'a', due: '2026-12-21', what: 'Weekly' },
      { id: 'today', due: '2026-12-22', what: 'Today' }, { id: 'x', due: '2026-01-01', done: '2026-01-02', what: 'Old' }] })

    let b = await board()
    assert.equal(b.row('leadlag').status, 'live')
    // Armed but automated trading is off: no real orders, and the row must say so.
    put(join(user, 'config.json'), { executionMode: 'paper' })
    assert.deepEqual([(await board()).row('leadlag').status, (await board()).row('leadlag').detail], ['attention', 'Automated trading is off. No real orders are being placed'])
    rmSync(join(user, 'config.json'))
    assert.deepEqual([(await board()).row('leadlag').status, (await board()).row('leadlag').detail], ['attention', 'Cannot read the automated trading setting'])
    put(join(user, 'config.json'), { executionMode: 'live' })
    assert.equal(b.row('leadlag-size').status, 'running')
    assert.equal(b.row('k15-execution').status, 'running')
    assert.match(b.row('k15-execution').detail, /^Day 2 of 60\. Opened early on Dec 22/)
    assert.equal(b.row('k15-fast').detail, 'Not run yet')
    put(join(repo, 'data', 'polyus-k15-markout', 'results.json'), { at: new Date(NOW - 5 * MIN).toISOString(), exact: { fills: 13 },
      history: { fee095: { scores: { us30: { everyAttemptFills: { mean: 5.9 }, heldOnlyPerAttempt: { mean: -0.18 } } } } } })
    assert.equal((await board()).row('k15-fast').detail, '+5.9¢ per attempt if every order filled, but −0.2¢ at prices that lasted 2 seconds. 13 real-speed buys so far')
    assert.equal((await board()).row('k15-fast').lastAt, NOW - 5 * MIN)
    assert.ok(!(await board()).row('unlisted:polyus-k15-markout'))
    // Instant-reaction test: warm-up, running, a look due, a graded look, a verdict, stalls, the end.
    const FAST = Date.parse('2026-12-23T05:00:00Z'), quick = (at: number, d = at, k = at, g: number | null = null) =>
      put(join(user, 'polyus-k15-fast-health.json'), { at, lastDepthAt: d, lastPairedAt: k, lastAttemptAt: g })
    const graded = (body: unknown) => put(join(repo, 'data', 'polyus-k15-fast', 'results.json'), body)
    assert.deepEqual([(await board()).row('k15-instant').status, (await board()).row('k15-instant').detail], ['attention', 'Recorder has stopped'])
    quick(NOW, NOW, NOW - 21 * MIN); assert.equal((await board()).row('k15-instant').detail, 'No matching Kalshi price')
    quick(NOW, NOW - 11 * MIN); assert.equal((await board()).row('k15-instant').detail, 'No Polymarket prices arriving')
    quick(NOW, NOW, NOW, NOW - 3 * MIN); put(join(user, 'polyus-k15-fast.jsonl'), 'x')
    b = await board()
    assert.deepEqual([b.row('k15-instant').status, b.row('k15-instant').detail, b.row('k15-instant').lastAt],
      ['running', NOW < FAST ? 'Warming up. Counting starts Dec 23, first result Dec 30' : b.row('k15-instant').detail, NOW - 3 * MIN])
    assert.ok(!b.row('unlisted:polyus-k15-fast.jsonl') && !b.row('unlisted:polyus-k15-fast'))
    const at = async (now: number, body?: unknown) => { quick(now); if (body) graded(body); return (await board(labs, now)).row('k15-instant') }
    assert.equal((await at(FAST - HOUR)).detail, 'Warming up. Counting starts Dec 23, first result Dec 30')
    assert.equal((await at(FAST + 2 * DAY + HOUR, { look: 0, verdict: 'WAIT', primary: null })).detail, 'Day 3 of 28. Checks for a gap 50 times a second. Next result Dec 30')
    assert.equal((await at(FAST + 7 * DAY + HOUR)).detail, 'Day 8 of 28. Checks for a gap 50 times a second. A result is due now')
    assert.equal((await at(FAST + 8 * DAY, { look: 1, verdict: 'CONTINUE', primary: { perAttempt: { mean: 0.42 } } })).detail, 'Day 9 of 28. Look 1 of 4: +0.4¢ per attempt, not decided yet. Next result Jan 6')
    assert.equal((await at(FAST + 14 * DAY + HOUR)).detail, 'Day 15 of 28. Look 1 of 4: +0.4¢ per attempt, not decided yet. A result is due now')
    let done = await at(FAST + 15 * DAY, { look: 2, verdict: 'FAIL', primary: { perAttempt: { mean: -1.26 } } })
    assert.deepEqual([done.status, done.detail], ['ended', 'Look 2 of 4: −1.3¢ per attempt, failed'])
    done = await at(FAST + 29 * DAY, { look: 2, verdict: 'CONTINUE', primary: { perAttempt: { mean: 0.1 } } })
    assert.deepEqual([done.status, done.detail], ['ended', 'Collection finished Jan 19. See the dated checks'])
    done = await at(FAST + 29 * DAY, { look: 4, verdict: 'INCONCLUSIVE', primary: { perAttempt: { mean: 0.1 } } })
    assert.deepEqual([done.status, done.detail], ['ended', 'Look 4 of 4: +0.1¢ per attempt, no clear answer'])
    rmSync(join(repo, 'data', 'polyus-k15-fast'), { recursive: true }); rmSync(join(user, 'polyus-k15-fast-health.json')); rmSync(join(user, 'polyus-k15-fast.jsonl'))
    assert.ok(!JSON.stringify(b).includes('SEALED') && !b.row('unlisted:polyus-k15-execution.jsonl'))
    assert.equal(b.row('btc-day').status, 'ended')
    assert.match(b.row('btc-day').detail, /\$38\.79 became \$37\.57, with 2 fills never settled/)
    assert.equal(b.row('poly-eight').status, 'paused')
    assert.equal(b.row('ibkr-spot').status, 'attention')
    assert.match(b.row('ibkr-spot').detail, /IB Gateway needs a login/)
    assert.equal(b.row('btc-collector').status, 'running')
    assert.equal(b.row('weather-books').status, 'attention', 'a recorder with no data is not running')
    assert.match(b.row('lategame').detail, /Still recording$/)
    assert.ok(!b.row('lip').detail.includes('Still recording'))
    // Anything new that is being written shows up without anyone adding it.
    assert.ok(b.row('unlisted:brand-new-test') && b.row('unlisted:surprise-shadow.jsonl'))
    assert.ok(!b.row('unlisted:old-thing') && !b.row('unlisted:sentinel') && !b.row('unlisted:poly-paper.json.quotes-2026-12-22.jsonl'))
    assert.equal(b.rows[0].status, 'attention', 'problems come first')
    assert.deepEqual(b.due.map(d => [d.id, d.overdue]), [['a', true], ['today', false], ['b', false]])

    // Each way the 60-day recorder can stall.
    health(NOW - 6 * MIN); assert.equal((await board()).row('k15-execution').detail, 'Recorder has stopped')
    health(NOW, NOW - 11 * MIN); assert.equal((await board()).row('k15-execution').detail, 'No Polymarket prices arriving')
    health(NOW, NOW, NOW - 21 * MIN); assert.equal((await board()).row('k15-execution').detail, 'No matching Kalshi price')
    health(NOW + 60 * MIN); assert.equal((await board()).row('k15-execution').status, 'attention', 'a future time is not evidence')

    put(join(user, 'leadlag.json'), { lastScanAt: NOW - 6 * MIN })
    b = await board()
    assert.equal(b.row('leadlag').status, 'attention')
    assert.equal(b.row('leadlag-size').status, 'attention')
    put(join(user, 'kalshi-auto.json'), { config: { ...config, liveArmed: false } })
    assert.equal((await board()).row('leadlag').status, 'paused')

    b = await board({ poly: { ...labs.poly!, enabled: true }, ibkr: { enabled: true, lastScanAt: NOW - MIN } })
    assert.equal(b.row('poly-eight').status, 'running')
    assert.equal(b.row('ibkr-spot').status, 'running')
    b = await board({})
    assert.equal(b.row('poly-eight').status, 'attention')
    assert.equal(b.row('ibkr-spot').status, 'attention')
    b = await board(labs, Date.parse('2027-03-22T00:00:00Z'))
    for (const id of ['k15-execution', 'leadlag-size', 'ibkr-spot']) assert.equal(b.row(id).status, 'ended')

    // Nothing readable: rows still appear and the schedule says it is unreadable instead of empty.
    b = await readTestBoard(join(root, 'none'), join(root, 'none'), {}, NOW) as any
    assert.ok(b.rows.length > 15 && b.dueError)
    assert.ok(b.rows.every(r => r.status !== 'running' && r.status !== 'live'))
    console.log('test-board: all checks passed')
  } finally { rmSync(root, { recursive: true, force: true }) }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
