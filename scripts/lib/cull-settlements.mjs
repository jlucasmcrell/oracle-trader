/** Public settlement lookups for the weekly anti-flood report. No order or account calls. */
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { needsSettleFetch, settledCacheEntry } from './cull-cache.mjs'

const BASE = 'https://api.elections.kalshi.com/trade-api/v2'
export function atomicWrite(path, body) {
  const tmp = path + '.' + process.pid + '.tmp'
  writeFileSync(tmp, body, { flush: true })
  renameSync(tmp, path)
}
export function loadCullCache(original, cache) {
  const read = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  return { ...read(original), ...read(cache) }
}

export function* tickerBatches(tickers) {
  let chunk = [], bytes = 0
  for (const ticker of tickers) {
    const length = encodeURIComponent(ticker).length + 1
    if (chunk.length && (chunk.length >= 225 || bytes + length > 7200)) {
      yield chunk
      chunk = []
      bytes = 0
    }
    chunk.push(ticker)
    bytes += length
  }
  if (chunk.length) yield chunk
}

export async function settleCulls(tickers, cache, file, { get = fetch, pause = sleep, onProgress = () => {} } = {}) {
  const due = [...new Set(tickers)].filter(t => needsSettleFetch(cache[t]))
  let requests = 0, changed = 0
  const missing = new Set(due)
  const save = () => {
    if (changed) atomicWrite(file, JSON.stringify(cache))
    changed = 0
  }
  async function read(path) {
    if (requests) await pause(2000)
    requests++
    const r = await get(BASE + '/' + path, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
    if (!r.ok) {
      if (r.status === 404 && path.startsWith('markets/')) return {}
      throw Error('CullGate stopped on HTTP ' + r.status + '. Retry later using the saved progress.')
    }
    return r.json()
  }
  function accept(m) {
    missing.delete(m.ticker) // Open contracts are deliberately not cached.
    const entry = settledCacheEntry(m)
    if (entry !== undefined) {
      cache[m.ticker] = entry
      changed++
    }
  }
  try {
    for (const path of ['markets', 'historical/markets']) {
      for (const chunk of tickerBatches([...missing])) {
        const result = await read(path + '?limit=1000&tickers=' + chunk.map(encodeURIComponent).join(','))
        if (!Array.isArray(result.markets)) throw Error('Unexpected Kalshi settlement response')
        const requested = new Set(chunk)
        for (const m of result.markets) if (requested.has(m.ticker)) accept(m)
        if (requests % 10 === 0) save()
        onProgress({ requests, missing: missing.size, total: due.length })
      }
    }
    // The batch endpoints can omit a few markets. Never turn a partial outage into
    // many thousands of requests on an address shared with the trading engine.
    if (missing.size > 100) throw Error(missing.size + ' tickers missing after both batch feeds. Stopped before single requests.')
    for (const t of [...missing]) {
      const { market } = await read('markets/' + encodeURIComponent(t))
      if (market?.ticker === t) accept(market)
    }
  } finally {
    save()
  }
  return { requestedTickers: due.length, requests, absent: missing.size }
}
