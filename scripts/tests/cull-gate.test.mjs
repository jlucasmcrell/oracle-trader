import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { settleCulls, tickerBatches } from '../lib/cull-settlements.mjs'

const root = mkdtempSync(join(tmpdir(), 'oracle-cull-test-'))
const dir = join(root, 'source'), out = join(root, 'output'), file = join(root, 'cache.json')
const gate = fileURLToPath(new URL('../cull-gate.mjs', import.meta.url))
const preload = join(root, 'preload.mjs')
const test = (...args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, gate, ...args], {
  encoding: 'utf8', env: { ...process.env, CULL_DIR: dir, CULL_OUT: out }
})
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body })
const market = (ticker, result) => ({ ticker, result, status: 'finalized' })
try {
  const long = Array.from({ length: 800 }, (_, i) => 'KX-ABC-LONG-SYMBOL-1234567890-1234567890-XYZ-' + i)
  const chunks = [...tickerBatches(long)]
  assert.deepEqual(chunks.flat(), long)
  assert.ok(chunks.every(c => c.length <= 225 && c.map(encodeURIComponent).join(',').length < 7201))
  const cache = { cached: 'yes' }, urls = [], pauses = []
  const lookups = await settleCulls(['cached', 'live', 'open', 'archived', 'fallback', 'fallback'], cache, file, {
    get: async url => {
      urls.push(url)
      if (url.includes('/historical/markets?')) return response({ markets: [market('archived', 'no')] })
      if (url.includes('/markets?')) return response({ markets: [market('live', 'yes'), market('other', 'no'), { status: 'active', ticker: 'open' }] })
      return response({ market: market('fallback', 'no') })
    },
    pause: async ms => pauses.push(ms)
  })
  assert.deepEqual(lookups, { requestedTickers: 4, requests: 3, absent: 0 })
  assert.ok(urls[0].endsWith('tickers=live,open,archived,fallback'))
  assert.ok(urls[1].endsWith('tickers=archived,fallback'))
  assert.ok(urls[2].endsWith('/markets/fallback'))
  assert.deepEqual(pauses, [2000, 2000])
  assert.deepEqual(cache, { cached: 'yes', live: 'yes', archived: 'no', fallback: 'no' })
  assert.deepEqual(JSON.parse(readFileSync(file)), cache)
  let count = 0
  await assert.rejects(settleCulls(['ok', 'rate'], {}, file, {
    get: async () => ++count === 1 ? response({ markets: [market('ok', 'yes')] }) : response({}, 429),
    pause: async () => {}
  }), /HTTP 429/)
  assert.equal(count, 2)
  assert.deepEqual(JSON.parse(readFileSync(file)), { ok: 'yes' })
  let outage = 0
  await assert.rejects(settleCulls(long.slice(0, 101), {}, file, {
    get: async () => { outage++; return response({ markets: [] }) }, pause: async () => {}
  }), /before single requests/)
  assert.equal(outage, 2)

  mkdirSync(dir)
  writeFileSync(preload, 'Date.now = () => Date.parse("2026-12-21T02:00Z")\nglobalThis.fetch = async () => { throw Error("unexpected network") }\n')
  const seed = {}
  for (let i = 10; i < 16; i++) {
    const date = '2026-12-' + i
    const rows = Array.from({ length: 20 }, (_, j) => {
      const ticker = 'KX-' + i + '-' + j
      seed[ticker] = j < i - 9 ? 'yes' : 'no'
      return { ticker, yb: .4, ya: .5, close: date + 'T20:00Z' }
    })
    rows.push({ ...rows[0], ya: .75 })
    writeFileSync(join(dir, date + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  const initial = JSON.stringify(seed)
  writeFileSync(join(dir, 'settled-cache.json'), initial)
  const offline = test('--offline')
  assert.equal(offline.status, 0, offline.stderr)
  assert.match(offline.stdout, /culled markets recorded: 120 /)
  assert.match(offline.stdout, /mean-reversion\s+120\s+17\.5\s+-34\.25\s+.*PROTECTING/)
  assert.equal(existsSync(out), false)
  const manual = test('--catchup', '--offline')
  assert.equal(manual.status, 0, manual.stderr)
  assert.deepEqual(readdirSync(out), ['catchup-20261220.txt'])
  assert.equal(test('--report', '--offline').status, 1)
  const weekly = test('--report')
  assert.equal(weekly.status, 0, weekly.stderr)
  const target = join(out, 'report-20261220.txt')
  assert.equal(readFileSync(target, 'utf8'), weekly.stdout)
  assert.equal(readFileSync(join(dir, 'settled-cache.json'), 'utf8'), initial)
  writeFileSync(join(dir, '2026-12-16.jsonl'), 'invalid')
  assert.notEqual(test('--report').status, 0)
  assert.equal(readFileSync(target, 'utf8'), weekly.stdout)
  assert.ok(!readdirSync(out).some(f => f.endsWith('.tmp')))
  console.log('CullGate passed. Batch recovery, 429 stop, cache checkpoints, first quote, weekly path, offline and no partial publication checked.')
} finally {
  rmSync(root, { recursive: true, force: true })
}
