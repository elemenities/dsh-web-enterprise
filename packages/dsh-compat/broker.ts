import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { snapshot, type Operation, type Snapshot } from '../contracts/chat.js'

const image = 'ubuntu@sha256:c098726dd9b9733f3e885f8de0ef375206a311b0a317eadc40d347b1115fb944'
const endpoint = ['--host', 'unix:///var/run/docker.sock']
const executeFile = promisify(execFile)
const restricted = ['--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
  '--cpus=1', '--memory=768m', '--memory-swap=768m', '--pids-limit=80', '--log-driver=none', '--ulimit=core=0:0', '--user', '41001:41001']
const atomic = '/lib/x86_64-linux-gnu/libatomic.so.1'
const modelHash = '05f0bd64ee0e7c91dcd9c0999c06ca6dc90d4aaf91e369ec424b3a917aac6f58'
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
const mount = (source: string, target: string, mode = 'readonly') => ['--mount', `type=bind,src=${source},dst=${target},${mode}`]
const patch = [
  { id: 'agent-preset-registry', config: { default: 'chat' } },
  { id: 'preset-chat', config: { id: 'chat', order: 2, plugins: [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a chat assistant.', complete: true, includeRuntimeContext: false } },
  ] } },
  // Replace the stock Standard plugin list, including shell and delegation.
  { id: 'preset-standard', config: { id: 'standard', order: 1, plugins: [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a notes assistant.', complete: true, includeRuntimeContext: false } },
  ] } },
  ...['hmr', 'mcp-manager', 'session-log-deepseek', 'plugin-package-inventory-deepseek', 'session-telemetry-otel', 'otel',
    'command-feedback', 'creation-recommendations', 'plugin-recommendations', 'sdk-jsonrpc-server'].map(id => ({ id, disabled: true })),
  { insert: ['model', 'worker'].map(id => ({ id: `enterprise-${id}`, name: `file:///opt/runtime/plugin/${id}.mjs` })) },
]
const frame = z.strictObject({ kind: z.enum(['opened', 'live', 'final']), view: snapshot })
const ready = z.strictObject({ kind: z.literal('ready'), session: z.uuid() })

export function privateDirectory(path: string) {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || realpathSync(path) !== path || path.includes(',')) {
    throw new Error('unsafe storage')
  }
}

type Binding = { tenant: string; owner: string; session: string; attempt: string }
const bindingOf = ({ tenant, owner, session }: Binding) =>
  createHash('sha256').update(JSON.stringify([tenant, owner, session])).digest('hex')

const interaction = z.strictObject({ kind: z.literal('interaction'), request: z.uuid(), action: z.enum(['question', 'approval']) })
const managed = z.strictObject({ kind: z.literal('managed'), workspace: z.uuid() })
type Job = Binding & {
  project?: string; workspace?: string; mode?: 'chat' | 'standard'; title?: string
  managed?(workspace: string): void
  ask?(action: 'question' | 'approval', request: string, reply: (value: string) => void): void
  operation: Operation | 'register' | 'rename' | 'unregister'; signal: AbortSignal; verifyMessage?: string
  check(): void; prompt?: { text: string; messageId: string }; cancel?: AbortSignal
  opened?(view: Snapshot): void
  publish(view: Snapshot): void
}

// Frozen temporary runtime contract (M38.B): one fresh private Chat worker
// per call, multiple sequential turns in the same session. opened fires once
// after isolation verification; prompt sends one turn with a native UUID.
type TemporaryJob = {
  signal: AbortSignal; check(): void
  lost(): void
  opened(prompt: (text: string) => void): void
  publish(view: Snapshot): void
}

// Explicit opt-in for the pinned offline model only. No host PATH, cloud
// credentials, Docker context or controller home crosses this boundary.
export class Broker {
  readonly #docker: string
  readonly #modules: string
  readonly #fixture: string
  readonly #group = randomUUID()
  constructor(readonly root: string) {
    privateDirectory(root)
    const uid = process.getuid?.()
    const docker = process.env.DSH_ENTERPRISE_DOCKER
    const modules = process.env.DSH_ENTERPRISE_MODULES
    const fixture = process.env.DSH_ENTERPRISE_TEST_MODEL
    if (!uid || uid === 41001 || process.platform !== 'linux' || process.arch !== 'x64' || !docker || !modules || !fixture ||
        realpathSync(modules) !== modules || modules.includes(',') || realpathSync(docker) !== docker ||
        digest(process.execPath) !== 'd931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9' ||
        digest(atomic) !== '9bd2dc39e733d8c43d3175e5737b8c4cb14436955ebd2bc32478181aee101323' ||
        digest(fixture) !== modelHash ||
        execFileSync(docker, [...endpoint, 'image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', image],
          { env: {}, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== 'linux/amd64') {
      throw new Error('unqualified worker host')
    }
    this.#docker = docker
    this.#modules = modules
    this.#fixture = fixture
  }

  // The catalog lease excludes another controller. Only reap workers with
  // the previous launch's random label, by immutable Docker ID, never by PID.
  drain(previous: string | undefined) {
    if (previous) {
      const label = `dsh.enterprise=${z.uuid().parse(previous)}`
      const docker = (...args: string[]) => execFileSync(this.#docker, [...endpoint, ...args],
        { env: {}, timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      const running = () => docker('ps', '--no-trunc', '--quiet', '--filter', `label=${label}`)
      const ids = running().split('\n').filter(Boolean)
      if (ids.length) {
        if (ids.length > 32) throw new Error('drain overflow')
        if (ids.some(id => !/^[0-9a-f]{64}$/.test(id))) throw new Error('unexpected worker id')
        try { docker('kill', ...ids) } catch (error) {
          // A worker may have exited on stdin EOF between list and kill.
          if (running()) throw error
        }
      }
      // A crashed launch may leave only its read-only code copies. Remove
      // exactly that private generation under the exclusive catalog lease.
      const staging = join(this.root, `temporary-${previous}`)
      if (existsSync(staging)) {
        privateDirectory(staging)
        rmSync(staging, { recursive: true })
      }
    }
    return this.#group
  }

  #plugin(code: string, temporary: boolean) {
    mkdirSync(code, { mode: 0o700 })
    copyFileSync(fileURLToPath(new URL('./worker.mjs', import.meta.url)), join(code, 'worker.mjs'))
    copyFileSync(this.#fixture, join(code, 'model.mjs'))
    if (digest(join(code, 'model.mjs')) !== modelHash) throw new Error('model drift')
    const layers = temporary ? [...patch, { id: 'session-query-sqlite', config: { openAt: 'never', path: ':memory:' } }] : patch
    writeFileSync(join(code, 'patch.json'), JSON.stringify(layers))
    execFileSync('/usr/bin/setfacl', ['-R', '-m', 'u:41001:rX', code])
    return [...mount(process.execPath, '/usr/bin/node'), ...mount(atomic, '/usr/lib/x86_64-linux-gnu/libatomic.so.1'),
      ...mount(this.#modules, '/opt/runtime/node_modules'), ...mount(code, '/opt/runtime/plugin')]
  }

  // One fresh private native Chat worker per call, multiple sequential turns
  // in the same session. Never touches the catalog, store or persistent state.
  async temporary(job: TemporaryJob): Promise<void> {
    const session = randomUUID()
    const group = this.#group
    const temporary = randomUUID()
    const staging = join(this.root, `temporary-${group}`)
    mkdirSync(staging, { recursive: true, mode: 0o700 })
    privateDirectory(staging)
    const scratch = mkdtempSync(join(staging, 'boot-'))
    try {
      job.check()
      const args = [
        'run', ...restricted, '--label', `dsh.enterprise=${group}`, '--label', `dsh.temporary=${temporary}`,
        '--init', '--interactive', '--workdir', '/state',
        ...this.#plugin(join(scratch, 'plugin'), true),
        '--tmpfs', '/state:rw,nosuid,nodev,noexec,size=64m,mode=0700,uid=41001,gid=41001',
        '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=64m',
        '-e', 'HOME=/state', '-e', 'DSH_HOME=/state/dsh',
        '-e', 'DSH_AGENTS_HOME=/state/agents', '-e', 'DSH_PERMISSION_MODE=read-only', '-e', 'NARB_DISABLE_NATIVE_CACHE=1',
        '-e', 'DSH_TELEMETRY_DISABLED=1', '-e', 'DSH_TELEMETRY_MODE=DISABLED', '-e', 'M27_TEMPORARY=1',
        '-e', `ENTERPRISE_SESSION=${session}`, '-e', 'ENTERPRISE_OPERATION=create',
        '-e', 'ENTERPRISE_WORKSPACE=personal', '-e', `M24_SESSION=${session}`, '-e', 'M26_MODE=chat',
        image, '/usr/bin/timeout', '-s', 'KILL', '30s', '/bin/sh', '-ec',
        'mkdir -p /state/work; cd /state/work; exec /usr/bin/node /opt/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js --profile sdk-preset --patch /opt/runtime/plugin/patch.json',
      ]
      await this.#temporary(args, job, session, temporary)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  // Only an unpublished, controller-marked allocation can reach here.
  // The fixture UID owns its nested log directories; it can see no sibling.
  discard(job: Binding) {
    const store = join(this.root, bindingOf(job))
    if (!existsSync(store)) return
    privateDirectory(store)
    const marker = join(store, 'allocation')
    if (!existsSync(marker)) return rmdirSync(store) // interrupted immediately after mkdir; empty only
    if (readFileSync(marker, 'utf8') !== job.attempt) throw new Error('allocation mismatch')
    const state = join(store, 'state')
    // No worker could have touched state until the ACLs were fully installed.
    if (existsSync(join(store, 'boot')) && existsSync(state)) {
      if (realpathSync(state) !== state || !lstatSync(state).isDirectory()) throw new Error('unsafe state')
      execFileSync(this.#docker, [...endpoint, 'run', ...restricted, ...mount(state, '/state', 'readonly=false'),
        image, '/usr/bin/find', '/state', '-mindepth', '1', '-delete'], { env: {}, timeout: 5000, stdio: 'ignore' })
    }
    rmSync(store, { recursive: true })
  }

  async execute(job: Job & { managed(workspace: string): void }): Promise<void>
  async execute(job: Job & { operation: Operation }): Promise<Snapshot>
  async execute(job: Job): Promise<Snapshot | void> {
    job.check()
    const { session, operation } = job
    const binding = job.project
      ? createHash('sha256').update(JSON.stringify(['project', job.tenant, job.project])).digest('hex')
      : bindingOf(job)
    const store = join(this.root, binding)
    const allocate = operation === 'register' || (operation === 'create' && !job.project)
    if (allocate) {
      mkdirSync(store, { mode: 0o700 })
      writeFileSync(join(store, 'allocation'), job.attempt, { flag: 'wx', mode: 0o600 })
    }
    privateDirectory(store)
    const state = join(store, 'state')
    if (allocate) {
      mkdirSync(state, { mode: 0o700 })
      mkdirSync(join(state, 'work'), { mode: 0o700 })
      mkdirSync(join(state, 'dsh/profiles'), { recursive: true, mode: 0o700 })
      execFileSync('/usr/bin/setfacl', ['-m', 'u:41001:rwx', state, join(state, 'dsh')])
      execFileSync('/usr/bin/setfacl', ['-m', 'u:41001:rx', join(state, 'work'), join(state, 'dsh/profiles')])
    } else {
      // rc.1 bootstraps a missing workspace domain from session cwd. Check
      // before launching DSH; never let resume turn personal logs into a project.
      if (realpathSync(state) !== state || !lstatSync(state).isDirectory()) throw new Error('unsafe state')
      const { stdout } = await executeFile(this.#docker, [...endpoint, 'run', ...restricted, ...mount(state, '/state'),
        image, '/usr/bin/cat', '/state/dsh/storages/workspace.json'], { env: {}, timeout: 5000, maxBuffer: 65536 })
      const { unit, global, tables } = JSON.parse(stdout)
      const expected = job.workspace && job.workspace !== 'retired' ? [z.uuid().parse(job.workspace)] : []
      if (unit.name !== 'workspace' || unit.version !== 2 || global.initialized !== true || global.pendingMutation ||
          JSON.stringify(global.workspaceIds) !== JSON.stringify(expected) ||
          JSON.stringify(Object.keys(tables.workspaces)) !== JSON.stringify(expected) ||
          (expected[0] && tables.workspaces[expected[0]].path !== '/state/work')) {
        throw new Error('invalid registry')
      }
      job.check()
    }
    // Per-store scratch is outside the writable state mount. A crash leaves
    // at most one such directory, replaced on the next exclusive assignment.
    const scratch = join(store, 'boot')
    rmSync(scratch, { recursive: true, force: true })
    mkdirSync(scratch, { mode: 0o700 })
    try {
      const args = [
        'run', ...restricted, '--name', `dsh-chat-${binding}`, '--label', `dsh.enterprise=${this.#group}`,
        '--init', '--interactive', '--workdir', '/state/work',
        ...this.#plugin(join(scratch, 'plugin'), false),
        ...mount(state, '/state', 'readonly=false'),
        '--tmpfs', '/state/dsh/profiles:rw,nosuid,nodev,noexec,size=16m,uid=41001,gid=41001,mode=0700',
        '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=64m', '-e', 'HOME=/state', '-e', 'DSH_HOME=/state/dsh',
        '-e', 'DSH_AGENTS_HOME=/state/agents', '-e', 'DSH_PERMISSION_MODE=read-only', '-e', 'NARB_DISABLE_NATIVE_CACHE=1',
        '-e', 'DSH_TELEMETRY_DISABLED=1', '-e', `ENTERPRISE_SESSION=${session}`, '-e', `ENTERPRISE_OPERATION=${operation}`,
        ...(job.verifyMessage ? ['-e', `ENTERPRISE_RECOVERY=${job.verifyMessage}`] : []),
        '-e', `ENTERPRISE_WORKSPACE=${job.workspace ?? 'personal'}`,
        ...(job.title ? ['-e', `ENTERPRISE_TITLE=${job.title}`] : []),
        '-e', `M24_SESSION=${session}`, '-e', `M26_MODE=${job.mode ?? 'chat'}`, image, '/usr/bin/timeout', '-s', 'KILL', '30s',
        '/usr/bin/node', '/opt/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'sdk-preset',
        '--patch', '/opt/runtime/plugin/patch.json',
      ]
      return await this.#exchange(args, job)
    } finally {
      // Preserve the ready marker for interrupted first-open cleanup.
      rmSync(join(scratch, 'plugin'), { recursive: true, force: true })
    }
  }

  // Ephemeral exchange: one fresh worker, multiple sequential turns in the
  // same session. Resolve only on confirmed removal; reject on uncertain.
  async #temporary(args: string[], job: TemporaryJob, session: string, temporary: string): Promise<void> {
    const docker = async (...argv: string[]) => (await executeFile(this.#docker, [...endpoint, ...argv],
      { env: {}, timeout: 3000, maxBuffer: 128 * 1024 })).stdout.trim()
    const identify = async () => {
      const id = await docker('ps', '-aq', '--no-trunc', '--filter', `label=dsh.temporary=${temporary}`)
      if (!id) return
      if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('ambiguous worker')
      const [info] = JSON.parse(await docker('inspect', id))
      if (info.Id !== id || info.Config.Labels['dsh.enterprise'] !== this.#group ||
          info.Config.Labels['dsh.temporary'] !== temporary) throw new Error('wrong worker')
      return info
    }
    const child = spawn(this.#docker, [...endpoint, ...args], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
    child.on('error', () => child.stdout.destroy())
    const revoke = () => {
      if (phase === 'turn' && child.stdin.writable) send({ kind: 'cancel' })
      child.stdin.end()
    }
    child.stdin.on('error', () => child.stdout.destroy())
    job.signal.addEventListener('abort', revoke, { once: true })
    const timer = setTimeout(() => child.kill('SIGKILL'), 35_000)
    const send = (value: object) => child.stdin.write(JSON.stringify(value) + '\n')
    let phase: 'ready' | 'opening' | 'idle' | 'turn' = 'ready'
    const inTurn = () => phase === 'turn'
    const prompt = (text: string) => {
      job.check()
      if (phase !== 'idle' || !child.stdin.writable) throw new Error('worker unavailable')
      phase = 'turn'
      send({ kind: 'prompt', text, messageId: randomUUID() })
    }
    try {
      let pending = ''
      child.stdout.setEncoding('utf8')
      for await (const chunk of child.stdout) {
        pending += chunk
        if (pending.length > 2_000_000) throw new Error('oversized worker frame')
        let index: number
        while ((index = pending.indexOf('\n')) >= 0) {
          job.check()
          const value: unknown = JSON.parse(pending.slice(0, index))
          pending = pending.slice(index + 1)
          if (phase === 'ready') {
            if (ready.parse(value).session !== session) throw new Error('wrong session')
            const info = await identify()
            const host = info?.HostConfig
            if (!info?.State.Running || !host.AutoRemove || !host.ReadonlyRootfs || host.NetworkMode !== 'none' ||
                host.LogConfig.Type !== 'none' || info.LogPath || !host.Tmpfs['/state'] || !host.Tmpfs['/tmp'] ||
                info.Mounts.some((m: { Type: string; RW: boolean }) => m.Type !== 'bind' || m.RW)) {
              throw new Error('unverified isolation')
            }
            job.check()
            phase = 'opening'
            send({ kind: 'open' })
            continue
          }
          const { kind, view } = frame.parse(value)
          if (phase === 'opening' && kind === 'opened' && !view.messages.length && !view.draft) {
            phase = 'idle'
            job.opened(prompt)
          } else if (inTurn() && kind === 'live' && view.status === 'running') {
            job.publish(view)
          } else if (inTurn() && kind === 'final' && view.status !== 'running') {
            phase = 'idle'
            job.publish(view)
          } else throw new Error('unexpected worker frame')
        }
      }
    } catch {
      // A broken protocol ends the room. Only cleanup uncertainty should
      // quarantine admission; never forward worker diagnostics or frames.
    } finally {
      job.signal.removeEventListener('abort', revoke)
      job.lost()
      revoke()
      await closed
      clearTimeout(timer)
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const info = await identify()
        if (!info) return
        await docker('rm', '-f', info.Id)
      } catch { /* auto-removal may race inspect; verify absence below */ }
      await delay(100 * (attempt + 1))
    }
    if (await identify()) throw new Error('unconfirmed temporary cleanup')
  }

  async #exchange(args: string[], job: Job) {
    const child = spawn(this.#docker, [...endpoint, ...args], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
    const { promise: closed, resolve } = Promise.withResolvers<number | null>()
    child.once('error', () => resolve(null))
    child.once('close', resolve)
    const send = (value: object) => child.stdin.write(JSON.stringify(value) + '\n')
    const stop = () => { child.kill('SIGKILL') } // container watchdog is independent of this pipe
    child.stdin.on('error', stop)
    const timer = setTimeout(stop, 35_000)
    let phase: 'ready' | 'opened' | 'live' | 'done' = 'ready'
    const cancel = () => { if (phase === 'live') send({ kind: 'cancel' }) }
    const revoke = () => {
      if (phase === 'done') return
      cancel()
      child.stdin.end()
    }
    job.signal.addEventListener('abort', revoke, { once: true })
    job.cancel?.addEventListener('abort', cancel, { once: true })
    let result: Snapshot | undefined
    try {
      let pending = ''
      child.stdout.setEncoding('utf8')
      for await (const chunk of child.stdout) {
        pending += chunk
        if (pending.length > 2_000_000) throw new Error('oversized worker frame')
        let index: number
        while ((index = pending.indexOf('\n')) >= 0) {
          job.check()
          const value: unknown = JSON.parse(pending.slice(0, index))
          pending = pending.slice(index + 1)
          if (phase === 'ready' && ready.parse(value).session === job.session) {
            phase = 'opened'
            send({ kind: 'open' })
            continue
          }
          if (phase === 'opened' && job.managed) {
            const { workspace } = managed.parse(value)
            if (job.operation !== 'register' && workspace !== job.workspace) throw new Error('registry mismatch')
            job.managed(workspace)
            phase = 'done'
            child.stdin.end()
            continue
          }
          if (phase === 'live' && job.mode === 'standard' && job.ask) {
            const event = interaction.safeParse(value)
            if (event.success) {
              const { action, request } = event.data
              job.ask(action, request, value => {
                job.check()
                if (phase !== 'live' || child.stdin.writableEnded) throw new Error('expired interaction')
                send({ kind: 'answer', action, request, value })
              })
              continue
            }
          }
          const { kind, view } = frame.parse(value)
          if (phase === 'opened' && kind === 'opened') {
            if (job.prompt) {
              job.opened!(view)
              phase = 'live'
              send({ kind: 'prompt', ...job.prompt })
              if (job.cancel?.aborted) cancel()
              continue
            }
          } else if (phase === 'live' && kind === 'live' && view.status === 'running') {
            job.publish(view)
            continue
          } else if (phase !== 'live' || kind !== 'final') throw new Error('unexpected worker frame')
          if (view.status === 'running') throw new Error('incomplete turn')
          phase = 'done'
          result = view
          child.stdin.end()
        }
      }
      if (await closed !== 0 || phase !== 'done' || pending) throw new Error('worker unavailable')
      job.check()
      if (job.managed) return
      if (!result) throw new Error('missing snapshot')
      return result
    } finally {
      job.signal.removeEventListener('abort', revoke)
      job.cancel?.removeEventListener('abort', cancel)
      child.stdin.end()
      await closed
      clearTimeout(timer)
    }
  }
}
