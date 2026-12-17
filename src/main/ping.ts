import { execFile } from 'child_process'

/**
 * ICMP ping via the system ping tool, used by the lightning button in the
 * profile list. Returns milliseconds, or null when the host does not answer.
 * Windows (`ping.exe`) is the target platform; a POSIX fallback is kept for
 * completeness.
 */
export function pingHost(host: string): Promise<number | null> {
  const target = host.trim()
  if (!target || !/^[A-Za-z0-9._-]+$/.test(target)) return Promise.resolve(null)
  const isWin = process.platform === 'win32'
  const file = isWin ? 'ping.exe' : 'ping'
  const args = isWin ? ['-n', '1', '-w', '1500', target] : ['-c', '1', '-W', '2', target]
  return new Promise(resolve => {
    execFile(file, args, { timeout: 4000, windowsHide: true, encoding: 'buffer' }, (err, stdout) => {
      if (err && !stdout) return resolve(null)
      // ping.exe speaks OEM Cyrillic on RU Windows; decode leniently and keep
      // the parse locale-proof: in the reply line the time value is the
      // "=NN<unit>" right before "TTL=" in every locale (time=12ms / время=12мс).
      const text = Buffer.from(stdout ?? []).toString('utf8')
      const ttlLine = text.split(/\r?\n/).find(l => /TTL=/i.test(l)) ?? text
      const m = /=(\d+)\D+TTL=/i.exec(ttlLine) ?? /(?:time|время)[=<\s]*(\d+)/i.exec(text)
      if (m) return resolve(Number(m[1]))
      const posix = /time=([\d.]+)\s*ms/i.exec(text)
      if (posix) return resolve(Math.round(Number(posix[1])))
      resolve(null)
    })
  })
}

export async function pingHosts(targets: string[]): Promise<Record<string, number | null>> {
  const uniq = [...new Set(targets.map(t => t.trim()).filter(Boolean))]
  const results = await Promise.all(uniq.map(async t => [t, await pingHost(t)] as const))
  return Object.fromEntries(results)
}
