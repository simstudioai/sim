import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  readProcessEvents,
  SANDBOX_AGENT_OUTPUT_EVENT_OVERHEAD_BYTES,
  SANDBOX_AGENT_ROUTES,
  sandboxAgentProcessEventsPath,
  sandboxAgentProcessSignalPath,
} from '@sim/sandbox-agent-protocol'
import {
  isAlive,
  readEvents,
  startTestAgent,
  stdoutOf,
  type TestAgent,
} from '@sim/sandbox-agent-protocol/testing'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const AGENT_ENTRY = path.resolve(__dirname, 'main.ts')

let agent: TestAgent

beforeAll(async () => {
  agent = await startTestAgent(AGENT_ENTRY, {
    env: {
      IMAGE_DEFINED: 'from-image',
      APP_PORT: '8080',
      KUBERNETES_VERSION: '1.33',
      KUBERNETES_SERVICE_HOST: '10.0.0.1',
      KUBERNETES_SERVICE_PORT_HTTPS: '443',
      KUBERNETES_PORT: 'tcp://10.0.0.1:443',
      KUBERNETES_PORT_443_TCP_PORT: '443',
      REDIS_SERVICE_PORT: '6379',
      REDIS_PORT: 'tcp://10.0.0.9:6379',
      REDIS_PORT_6379_TCP_ADDR: '10.0.0.9',
      REDIS_PORT_6379_TCP_PORT: '6379',
    },
  })
})

afterAll(async () => {
  await agent.stop()
})

describe('process launch', () => {
  it('streams output and the exit code as numbered events', async () => {
    const events = await readEvents(
      await agent.startProcess({ shell: 'printf out; printf err >&2; exit 3' })
    )
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
    expect(events[0]).toMatchObject({ type: 'started' })
    expect(stdoutOf(events)).toBe('out')
    expect(events.find((event) => event.type === 'stderr')).toMatchObject({ data: 'err' })
    expect(events.at(-1)).toMatchObject({ type: 'exit', exitCode: 3 })
  })

  it('passes image variables to children but never agent-owned or orchestrator ones', async () => {
    const events = await readEvents(
      await agent.startProcess({ argv: ['env'], envs: { MINE: '1', HOME: '/override' } })
    )
    const environment = Object.fromEntries(
      stdoutOf(events)
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
    )
    expect(environment).toMatchObject({
      MINE: '1',
      HOME: '/override',
      IMAGE_DEFINED: 'from-image',
      APP_PORT: '8080',
      KUBERNETES_VERSION: '1.33',
    })
    expect(
      Object.keys(environment).filter(
        (name) =>
          name.startsWith('SIM_SANDBOX_') ||
          (name.startsWith('KUBERNETES_') && name !== 'KUBERNETES_VERSION')
      )
    ).toEqual([])
    expect(Object.keys(environment).filter((name) => name.startsWith('REDIS_'))).toEqual([])
  })

  it('runs shell commands in a login shell, as E2B does', async () => {
    const events = await readEvents(
      await agent.startProcess({ shell: 'shopt -q login_shell && echo login' })
    )
    expect(stdoutOf(events)).toBe('login\n')
  })

  it('rejects a relative working directory', async () => {
    const response = await agent.startProcess({ shell: 'true', cwd: 'relative/dir' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_path' } })
  })

  it('reports a spawn failure as a rejection that ran nothing', async () => {
    const events = await readEvents(await agent.startProcess({ argv: ['/nonexistent/binary'] }))
    expect(events).toEqual([expect.objectContaining({ type: 'rejected', reason: 'spawn_failed' })])
  })
})

describe('process budgets', () => {
  it('stops a process whose output exceeds the byte budget and reports it', async () => {
    const events = await readEvents(
      await agent.startProcess({ shell: 'yes overflow', maxOutputBytes: 4096 })
    )
    const delivered = events.reduce(
      (total, event) => total + (event.type === 'stdout' ? Buffer.byteLength(event.data) : 0),
      0
    )
    expect(delivered).toBeLessThanOrEqual(4096)
    expect(events.at(-1)).toMatchObject({ type: 'exit', outputLimitExceeded: true })
  })

  it('coalesces a byte-at-a-time writer into at most one event per flush window', async () => {
    const startedAtMs = performance.now()
    const events = await readEvents(
      await agent.startProcess({
        argv: [
          'python3',
          '-c',
          'import sys\nfor _ in range(20000):\n    sys.stdout.write("x")\n    sys.stdout.flush()',
        ],
      })
    )
    const elapsedMs = performance.now() - startedAtMs
    expect(stdoutOf(events)).toBe('x'.repeat(20_000))
    // A batch opens with its first byte and is sent 50 ms later, so however slowly the writer
    // runs, the process's lifetime (within the elapsed time) bounds the event count; one more
    // for the final flush at exit, and one for timer slack.
    const outputEvents = events.filter((event) => event.type === 'stdout').length
    expect(outputEvents).toBeLessThanOrEqual(Math.ceil(elapsedMs / 50) + 2)
  })

  it('charges each output event against the budget, not only its bytes', async () => {
    // 10 bytes fit the budget, but any event carrying them costs its overhead on top, so the
    // first one exceeds it however the writes are coalesced.
    const events = await readEvents(
      await agent.startProcess({
        argv: [
          'python3',
          '-c',
          'import sys, time\nfor _ in range(10):\n    sys.stdout.write("x")\n    sys.stdout.flush()\n    time.sleep(0.1)',
        ],
        maxOutputBytes: SANDBOX_AGENT_OUTPUT_EVENT_OVERHEAD_BYTES,
      })
    )
    expect(events.at(-1)).toMatchObject({ type: 'exit', outputLimitExceeded: true })
  })

  it('kills the whole process group on timeout, grandchildren included', async () => {
    const pidFile = path.join(agent.root, `grandchild-${generateId()}`)
    const events = await readEvents(
      await agent.startProcess({
        shell: `sleep 600 & echo $! > ${pidFile}; wait`,
        timeoutMs: 1_000,
      })
    )
    expect(events.at(-1)).toMatchObject({ type: 'exit', exitCode: 124, timedOut: true })
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim())
    await vi.waitFor(() => expect(isAlive(grandchild)).toBe(false), { timeout: 5_000 })
  })

  it('reports an exit that beat the timeout even while a background holder drains the pipe', async () => {
    // A plain (not login) shell exits at once, well inside the timeout; the background sleep keeps
    // stdout open past it, until the 2-second pipe drain grace ends the wait.
    const events = await readEvents(
      await agent.startProcess({ argv: ['/bin/bash', '-c', 'sleep 5 & exit 0'], timeoutMs: 1_500 })
    )
    expect(events.at(-1)).toEqual(expect.objectContaining({ type: 'exit', exitCode: 0 }))
    expect(events.at(-1)).not.toHaveProperty('timedOut')
  })

  it('signals the whole group on request', async () => {
    const processKey = generateId()
    const response = await agent.startProcess({ processKey, shell: 'sleep 600' })
    const signal = await agent.request(sandboxAgentProcessSignalPath(processKey), {
      method: 'POST',
      body: JSON.stringify({ signal: 'SIGKILL' }),
    })
    expect(await signal.json()).toEqual({ delivered: true })
    expect((await readEvents(response)).at(-1)).toMatchObject({ type: 'exit', exitCode: 137 })
  })
})

describe('idempotent launch and reattach', () => {
  it('never launches a processKey twice, attaching the repeat to the first run', async () => {
    const processKey = generateId()
    const marker = path.join(agent.root, `runs-${processKey}`)
    const body = { processKey, shell: `echo run >> ${marker}; sleep 0.3; echo done` }
    const [first, second] = await Promise.all([
      agent.startProcess(body).then(readEvents),
      agent.startProcess(body).then(readEvents),
    ])
    const third = await readEvents(await agent.startProcess(body))
    expect(readFileSync(marker, 'utf8')).toBe('run\n')
    expect(second).toEqual(first)
    expect(third).toEqual(first)
  })

  it('refuses a processKey reused for a different request', async () => {
    const processKey = generateId()
    await readEvents(await agent.startProcess({ processKey, shell: 'true' }))
    const conflict = await agent.startProcess({ processKey, shell: 'false' })
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({ error: { code: 'process_key_conflict' } })
  })

  it('reattaches from a sequence number, replaying only later events', async () => {
    const processKey = generateId()
    const response = await agent.startProcess({
      processKey,
      shell: 'echo one; sleep 0.5; echo two; sleep 0.5; echo three',
    })
    if (!response.body) throw new Error('No event stream')
    let firstOutput: number | undefined
    for await (const event of readProcessEvents(response.body)) {
      if (event.type === 'stdout') {
        firstOutput = event.seq
        break
      }
    }
    expect(firstOutput).toBeDefined()

    const resumed = await readEvents(
      await agent.request(
        `${sandboxAgentProcessEventsPath(processKey)}?from=${(firstOutput ?? 0) + 1}`
      )
    )
    expect(resumed[0].seq).toBe((firstOutput ?? 0) + 1)
    expect(stdoutOf(resumed)).toBe('two\nthree\n')
    expect(resumed.at(-1)).toMatchObject({ type: 'exit', exitCode: 0 })
  })

  it('answers 404 for an unknown processKey', async () => {
    const response = await agent.request(sandboxAgentProcessEventsPath(generateId()))
    expect(response.status).toBe(404)
  })

  it('answers 400 for a processKey with malformed percent-encoding', async () => {
    const response = await agent.request('/v1/processes/%E0%A4%A/events')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } })
  })
})

describe('Stop before start', () => {
  it('tombstones a signalled key so a start racing in afterwards runs nothing', async () => {
    const processKey = generateId()
    const marker = path.join(agent.root, `ran-${generateId()}`)
    const signal = await agent.request(sandboxAgentProcessSignalPath(processKey), {
      method: 'POST',
      body: JSON.stringify({ signal: 'SIGKILL' }),
    })
    expect(await signal.json()).toEqual({ delivered: false })
    const events = await readEvents(
      await agent.startProcess({ processKey, shell: `touch ${marker}` })
    )
    expect(events).toEqual([expect.objectContaining({ type: 'rejected', reason: 'cancelled' })])
    expect(existsSync(marker)).toBe(false)
  })
})

describe('session descendant cleanup', () => {
  const hasProc = existsSync('/proc')
  const skipped = hasProc ? '' : ' [skipped: needs /proc (Linux) to find escaped descendants]'
  const pidsIn = (file: string) =>
    readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number)

  it.skipIf(!hasProc)(
    `kills background, double-forked, and setsid descendants before reporting exit${skipped}`,
    async () => {
      const pidFile = path.join(agent.root, `descendants-${generateId()}`)
      const events = await readEvents(
        await agent.startProcess({
          reapDescendants: true,
          shell: [
            `sleep 600 & echo $! >> ${pidFile}`,
            `( sleep 600 & echo $! >> ${pidFile} ) &`,
            `setsid sleep 600 & echo $! >> ${pidFile}`,
            // Exits only once the subshell has recorded its pid too, giving up after 5 s.
            `for _ in $(seq 100); do [ "$(wc -l < ${pidFile})" -ge 3 ] && break; sleep 0.05; done`,
          ].join('\n'),
        })
      )
      expect(events.at(-1)).toMatchObject({ type: 'exit', exitCode: 0 })
      const pids = pidsIn(pidFile)
      expect(pids).toHaveLength(3)
      await vi.waitFor(() => expect(pids.filter(isAlive)).toEqual([]), { timeout: 5_000 })
    }
  )

  it.skipIf(!hasProc)(
    `leaves a one-shot command's background process running${skipped}`,
    async () => {
      const pidFile = path.join(agent.root, `background-${generateId()}`)
      await readEvents(
        await agent.startProcess({ shell: `setsid sleep 600 & echo $! > ${pidFile}` })
      )
      const [pid] = pidsIn(pidFile)
      expect(isAlive(pid)).toBe(true)
      process.kill(pid, 'SIGKILL')
    }
  )
})

describe('CLI verification at launch', () => {
  const sha256 = (content: string) => createHash('sha256').update(content).digest('hex')

  it('runs nothing when an artifact no longer matches its digest', async () => {
    const cli = path.join(agent.root, `cli-${generateId()}`)
    const marker = path.join(agent.root, `ran-${generateId()}`)
    writeFileSync(cli, 'current release')
    const events = await readEvents(
      await agent.startProcess({
        shell: `touch ${marker}`,
        verifyCli: { path: cli, artifacts: { [cli]: sha256('previous release') } },
      })
    )
    expect(events).toEqual([expect.objectContaining({ type: 'rejected', reason: 'cli_stale' })])
    expect(existsSync(marker)).toBe(false)
  })

  it('re-hashes an artifact rewritten in place even when its size and mtime are restored', async () => {
    const cli = path.join(agent.root, `cli-${generateId()}`)
    const pinnedTime = 1_700_000_000
    writeFileSync(cli, 'release-a')
    utimesSync(cli, pinnedTime, pinnedTime)
    // The agent never remembers a file changed in the last two seconds (timestamps are coarse).
    await vi.waitFor(() => expect(Date.now() - statSync(cli).ctimeMs).toBeGreaterThan(2_100), {
      timeout: 5_000,
      interval: 100,
    })
    const check = async () =>
      readEvents(
        await agent.startProcess({
          shell: 'true',
          verifyCli: { path: cli, artifacts: { [cli]: sha256('release-a') } },
        })
      )
    expect((await check()).at(-1)).toMatchObject({ type: 'exit', exitCode: 0 })

    writeFileSync(cli, 'release-b')
    utimesSync(cli, pinnedTime, pinnedTime)
    expect(await check()).toEqual([
      expect.objectContaining({ type: 'rejected', reason: 'cli_stale' }),
    ])
  })

  it('refuses a symlinked artifact even when its target matches', async () => {
    const directory = path.join(agent.root, `cli-dir-${generateId()}`)
    const real = path.join(agent.root, `real-${generateId()}`)
    writeFileSync(real, 'release')
    await readEvents(await agent.startProcess({ argv: ['mkdir', directory] }))
    const link = path.join(directory, 'sim-cli')
    await readEvents(await agent.startProcess({ argv: ['ln', '-s', real, link] }))
    const events = await readEvents(
      await agent.startProcess({
        shell: 'true',
        verifyCli: { path: link, artifacts: { [link]: sha256('release') } },
      })
    )
    expect(events).toEqual([expect.objectContaining({ type: 'rejected', reason: 'cli_stale' })])
  })

  it('runs the command and repairs the launcher when every artifact matches', async () => {
    const directory = path.join(agent.root, `release-${generateId()}`)
    await readEvents(await agent.startProcess({ argv: ['mkdir', directory] }))
    const cli = path.join(directory, 'sim-1.2.3')
    const upload = await agent.request(
      `${SANDBOX_AGENT_ROUTES.files}?${new URLSearchParams({ path: cli }).toString()}`,
      { method: 'PUT', body: '#!/bin/sh\necho cli\n' }
    )
    expect(upload.status).toBe(204)
    const events = await readEvents(
      await agent.startProcess({
        shell: 'echo ran',
        verifyCli: { path: cli, artifacts: { [cli]: sha256('#!/bin/sh\necho cli\n') } },
      })
    )
    expect(stdoutOf(events)).toBe('ran\n')
    expect(statSync(cli).mode & 0o7777).toBe(0o755)
    expect(lstatSync(path.join(directory, 'sim')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(path.join(directory, 'sim'))).toBe('sim-1.2.3')
  })
})

describe('identity switch', () => {
  const uid = process.getuid?.()
  const canSwitch = uid === 0

  it.skipIf(!canSwitch)(
    `runs user processes as uid 1000 and root processes as root${canSwitch ? '' : ` [skipped: switching uid needs root; this run is uid ${uid}]`}`,
    async () => {
      const asUser = stdoutOf(await readEvents(await agent.startProcess({ argv: ['id', '-u'] })))
      const asRoot = stdoutOf(
        await readEvents(await agent.startProcess({ argv: ['id', '-u'], user: 'root' }))
      )
      const groups = stdoutOf(await readEvents(await agent.startProcess({ argv: ['id', '-G'] })))
      expect(asUser.trim()).toBe('1000')
      expect(asRoot.trim()).toBe('0')
      expect(groups.trim()).toBe('1000')
    }
  )
})
