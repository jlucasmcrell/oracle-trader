/** Read-only time references for US exchange timestamps in the paper recorder.
 * No system clock adjustment, requests to exchanges, or shared trading state.
 */
import { createSocket } from 'node:dgram'

interface Interval { low: number; high: number }
export interface K15ClockEstimate { offsetMs: number; uncertaintyMs: number; checkedAt: number }

const EPOCH = 2208988800
function readTime(packet: Buffer, at: number): number {
  return (packet.readUInt32BE(at) - EPOCH + packet.readUInt32BE(at + 4) / 2 ** 32) * 1000
}

export function k15Interval(packet: Buffer, request: Buffer, sent: number, received: number): Interval | undefined {
  if (packet.length < 48 || (packet[0] & 7) !== 4 || packet[0] >> 6 === 3 ||
      packet[1] < 1 || packet[1] > 15 || !packet.subarray(24, 32).equals(request.subarray(40, 48))) return
  const rx = readTime(packet, 32), tx = readTime(packet, 40)
  if (tx < rx || received < sent || received - sent > 100 || tx - rx > received - sent + 2) return
  const low = tx - received - 2, high = rx - sent + 2
  if (low < -10_000 || high > 10_000) return
  return { low, high }
}

function query(host: string): Promise<Interval | undefined> {
  return new Promise(resolve => {
    const socket = createSocket('udp4')
    const timeout = setTimeout(() => finish(), 2500)
    let done = false
    function finish(sample?: Interval): void {
      if (done) return
      done = true
      clearTimeout(timeout)
      socket.close()
      resolve(sample)
    }
    socket.on('error', () => finish())
    socket.connect(123, host, () => {
      if (done) return
      const request = Buffer.alloc(48)
      request[0] = 0x23 // v4 client, transmit timestamp echoed by the server
      const sent = Date.now()
      request.writeUInt32BE(Math.floor(sent / 1000) + EPOCH, 40)
      request.writeUInt32BE(Math.floor((sent % 1000) * 2 ** 32 / 1000), 44)
      socket.once('message', packet => finish(k15Interval(packet, request, sent, Date.now())))
      socket.send(request)
    })
    socket.unref()
  })
}

export function k15Combine(a: Interval, b: Interval, checkedAt: number): K15ClockEstimate | undefined {
  if (a.low > b.high || b.low > a.high) return
  // Use the outer span, so both sources' uncertainty is included.
  const low = Math.min(a.low, b.low), high = Math.max(a.high, b.high)
  const offsetMs = Math.round((low + high) / 2)
  const uncertaintyMs = Math.ceil(Math.max(high - offsetMs, offsetMs - low))
  return uncertaintyMs <= 60 ? { offsetMs, uncertaintyMs, checkedAt } : undefined
}

export class K15Clock {
  private point?: K15ClockEstimate
  private checkedMono = 0
  private nextCheck = 0

  tick(): void {
    const mono = performance.now()
    if (mono < this.nextCheck) return
    this.nextCheck = mono + 120_000
    const started = Date.now()
    void Promise.all([query('time.windows.com'), query('time.google.com')]).then(([a, b]) => {
      const at = Date.now(), measured = performance.now()
      if (!a || !b || Math.abs(at - started - (measured - mono)) > 10) return
      const point = k15Combine(a, b, at)
      if (point) {
        this.point = point
        this.checkedMono = measured
      }
    }).catch(() => { /* invalid or unavailable time reference expires closed */ })
  }

  estimate(at: number, mono: number): K15ClockEstimate | undefined {
    const p = this.point
    const age = mono - this.checkedMono
    if (!p || age < 0 || age > 300_000) return
    const step = Math.abs((at - p.checkedAt) - age)
    if (step > 20) { this.point = undefined; return }
    const uncertaintyMs = p.uncertaintyMs + Math.ceil(step + age * 0.00005)
    return uncertaintyMs <= 80 ? { ...p, uncertaintyMs } : undefined
  }
}
