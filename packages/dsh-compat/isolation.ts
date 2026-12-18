import { existsSync, readFileSync, statfsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'

// M27's tmpfs magic (TMPFS_SUPER_MAGIC), checked for the ephemeral mounts.
const TMPFS = 0x01021994

// Check the effective container, not just the flags requested of the daemon.
export function verifyIsolation() {
  const read = (path: string) => readFileSync(path, 'utf8').trim()
  const limit = (name: string) => read('/sys/fs/cgroup/' + name)
  const status = read('/proc/self/status')
  const mounts = read('/proc/self/mounts').split('\n').map(line => line.split(' '))
  const readOnly = (path: string) => mounts.some(([, target,, flags]) => target === path && flags?.split(',').includes('ro'))
  if (process.getuid?.() !== 41001 || process.getgid?.() !== 41001 || !/^CapEff:\s+0+$/m.test(status) || !/^NoNewPrivs:\s+1$/m.test(status) ||
      !['/', '/opt/runtime/node_modules', '/opt/runtime/plugin', '/usr/bin/node'].every(readOnly) ||
      process.cwd() !== '/state/work' || process.env.HOME !== '/state' || process.env.DSH_HOME !== '/state/dsh' ||
      existsSync('/var/run/docker.sock') || Object.keys(networkInterfaces()).some(name => name !== 'lo') ||
      process.env.M27_TEMPORARY === '1' && (['/state', '/tmp'].some(path => statfsSync(path).type !== TMPFS ||
        !mounts.some(([, target,, flags]) => target === path && ['noexec', 'nodev', 'nosuid'].every(f => flags?.split(',').includes(f)))) ||
        !/^Max core file size\s+0\s+0\s+/m.test(read('/proc/self/limits'))) ||
      limit('cpu.max') !== '100000 100000' || limit('memory.max') !== '805306368' || limit('memory.swap.max') !== '0' ||
      limit('pids.max') !== '80') throw new Error('worker isolation unavailable')
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (existsSync(file) && read(file).split('\n').some(line => line.trim().split(/\s+/)[3] === '0A')) {
      throw new Error('unexpected listener')
    }
  }
}
