/** Fake books and clock only. No access to a running app or public network. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = mkdtempSync(join(tmpdir(), 'polyus-day-finals-'))
const dir = join(root, 'oracle-trader'), ledger = join(dir, 'polyus-btc-day.json')
const helper = fileURLToPath(new URL('../polyus-day-finals.mjs', import.meta.url))
const preload = join(root, 'mock.mjs')
const started = Date.parse('2026-12-20T14:00Z'), stopAt = started + 86400_000
const fill = i => {
  const at = started + i * 900_000
  const slug = 'cpc-btc-updown-15m-' + new Date(at).toISOString().slice(0, 16).replace('T', '-').replace(':', '') + 'z'
  return { at, end: at + 900_000, slug, status: 'fill', side: 'YES', limit: .4, fee: 2 }
}
const book = (i, value, changes = {}) => {
  const { slug, end } = fill(i)
  return { marketSlug: slug, state: 'MARKET_STATE_EXPIRED', stats: { settlementPx: { value },
    settlementSetTime: new Date(end + 18000), closeSetTime: new Date(end + 12), ...changes } }
}
function check(attempts, books, code, now = stopAt) {
  const original = JSON.stringify({ version: 1, started, stopAt, attempts })
  writeFileSync(ledger, original)
  writeFileSync(preload, [
    'Date.now = () => ' + now,
    'const expected = ' + JSON.stringify(books),
    'let waits = 0, calls = 0',
    'globalThis.setTimeout = (fn, ms) => { if (ms < 10000) throw Error("unsafe pace"); waits++; fn() }',
    'globalThis.fetch = async (url, options) => {',
    '  const m = expected[calls++]',
    '  if (!m || waits !== calls - 1 || options.credentials !== "omit" || options.redirect !== "error" || options.headers) throw Error("unexpected request")',
    '  if (url !== "https://gateway.polymarket.us/v1/markets/" + m.marketSlug + "/book") throw Error("unexpected slug")',
    '  return { ok: !m.http, status: m.http ?? 200, json: async () => ({ marketData: m }) }',
    '}',
    'process.on("exit", () => { if (calls !== expected.length) process.exitCode = 99 })'
  ].join('\n'))
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, helper], {
    encoding: 'utf8', env: { ...process.env, APPDATA: root }, timeout: 6000
  })
  assert.equal(result.status, code, result.stderr + result.stdout)
  assert.equal(readFileSync(ledger, 'utf8'), original)
  assert.deepEqual(readdirSync(dir), ['polyus-btc-day.json'])
  return JSON.parse(result.stdout)
}

try {
  mkdirSync(dir)
  const early = check([fill(0)], [], 2, stopAt - 1)
  assert.deepEqual(early.pending, [])
  assert.deepEqual(early.results, [])
  const good = check([fill(0), { ...fill(0), side: 'NO' }, { ...fill(1), status: 'miss' },
    { ...fill(2), result: 0 }, { ...fill(3), result: 1 }, fill(4)],
  [book(0, '0.0000'), { ...book(4, '1', { closeSetTime: undefined }), state: 'MARKET_STATE_TERMINATED' }], 0)
  assert.deepEqual(good.results, [
    { slug: fill(0).slug, end: fill(0).end, result: 0, settled: fill(0).end + 18000, close: fill(0).end + 12, source: 'book' },
    { slug: fill(4).slug, end: fill(4).end, result: 1, settled: fill(4).end + 18000, close: null, source: 'book' }
  ])
  const pending = check([0, 1, 2, 3, 4].map(fill), [
    book(0, '0.25'), book(1, '1', { settlementSetTime: new Date(fill(1).end - 1) }),
    book(2, '0', { settlementSetTime: new Date(fill(2).end + 3600_001) }),
    book(3, '1', { closeSetTime: new Date(fill(3).end + 5001) }),
    { ...book(4, '0'), state: 'MARKET_STATE_OPEN' }
  ], 2)
  assert.equal(pending.pending.length, 5)
  assert.deepEqual(pending.results, [])
  const limited = check([0, 1, 2].map(fill), [book(0, '0'), { ...book(1, '0'), http: 429 }], 1)
  assert.match(limited.error, /429/)
  assert.equal(limited.results.length, 1)
  assert.deepEqual(limited.pending, [fill(1).slug, fill(2).slug])
  assert.match(check([{ ...fill(0), slug: '../wrong' }], [], 1).error, /mismatch/)
  console.log('BTC day finals passed. Early guard, pending-only deduplication, terminal books, timestamps, pacing and stopped 429 verified offline.')
} finally {
  rmSync(root, { recursive: true, force: true })
}
