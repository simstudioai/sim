import { setEnv } from '@sim/testing/mocks/env.mock'
import { sleep } from '@sim/utils/helpers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  create,
  list,
  connect,
  pause,
  nextItems,
  getInfo,
  writeFile,
  readFile,
  setTimeout,
  runCommand,
  stopCommand,
  killSandbox,
  killPaused,
  connectCommand,
  sessionLock,
  lockState,
  NotFoundError,
} = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  connect: vi.fn(),
  pause: vi.fn(),
  nextItems: vi.fn(),
  getInfo: vi.fn(),
  writeFile: vi.fn(),
  readFile: vi.fn(),
  setTimeout: vi.fn(),
  runCommand: vi.fn(),
  stopCommand: vi.fn(),
  killSandbox: vi.fn(),
  killPaused: vi.fn(),
  connectCommand: vi.fn(),
  sessionLock: vi.fn(),
  lockState: { active: false },
  NotFoundError: class NotFoundError extends Error {},
}))
vi.mock('@e2b/code-interpreter', () => ({
  Sandbox: { create, list, connect, pause, getInfo, kill: killPaused },
  NotFoundError,
}))
vi.mock('@/lib/execution/remote-sandbox/session-lock', () => ({
  withSandboxSessionLock: sessionLock,
}))

import {
  E2B_MAX_SANDBOX_LIFETIME_MS,
  e2bProvider,
  stopE2BSessionProcess,
} from '@/lib/execution/remote-sandbox/e2b'
import { observeSandboxExecution } from '@/lib/execution/remote-sandbox/observer'
import { SessionCliStaleError } from '@/lib/execution/remote-sandbox/session-cli'

setEnv({ E2B_API_KEY: 'test', MOTHERSHIP_E2B_TEMPLATE_ID: 'mothership-template' })

/** Each test looks up its own session, so no test reconnects through a workbench an earlier one found. */
let sessionKey = ''
let sessionCount = 0
beforeEach(() => {
  sessionKey = `chat-${++sessionCount}`
})

function candidate(sandboxId: string, time: number) {
  return {
    sandboxId,
    state: 'running',
    startedAt: new Date(Date.now() - 3_600_000 + time),
    endAt: new Date(Date.now() + 3_600_000),
    metadata: { simSessionKey: 'chat', simSessionOwnership: 'tracked-v1' },
  }
}

function sessionSandbox(source: 'created' | 'reconnected') {
  if (source === 'created') return e2bProvider.create('mothership', { sessionKey: 'chat' })
  list.mockReturnValue({ nextItems, hasNext: false })
  nextItems.mockResolvedValue([candidate('retained', 10)])
  return e2bProvider.findSessionSandbox?.(sessionKey, {})
}

describe('E2B session recovery', () => {
  beforeEach(() => {
    lockState.active = false
    sessionLock.mockImplementation(
      async (
        _key: string,
        signal: AbortSignal,
        action: (signal: AbortSignal) => Promise<unknown>
      ) => {
        signal.throwIfAborted()
        lockState.active = true
        try {
          return await action(signal)
        } finally {
          lockState.active = false
        }
      }
    )
    const sandbox = {
      sandboxId: 'retained',
      getInfo,
      files: { write: writeFile, read: readFile, remove: vi.fn().mockResolvedValue(undefined) },
      setTimeout,
      commands: {
        run: (command: string, options: { background?: boolean }) =>
          options.background === false
            ? stopCommand(command, options)
            : runCommand(command, options),
        kill: vi.fn(),
        connect: connectCommand,
      },
      kill: killSandbox,
    }
    connect.mockResolvedValue(sandbox)
    create.mockResolvedValue(sandbox)
    stopCommand.mockResolvedValue({ stdout: '{"settled": true}', stderr: '', exitCode: 0 })
  })

  it.each(['0.5.7', '0.6.2', '1.0.0'])(
    'streams file writes on envd %s without a buffered fallback',
    async (envdVersion) => {
      const sandbox = await sessionSandbox('created')
      if (!sandbox?.writeFileStream) throw new Error('Missing streaming sandbox')
      const signal = new AbortController().signal
      const body = new Blob(['bytes']).stream()
      getInfo.mockResolvedValueOnce({ envdVersion })
      writeFile.mockImplementationOnce(async (_path, stream) => {
        expect(stream).toBe(body)
        expect(await new Response(stream).text()).toBe('bytes')
      })
      await sandbox.writeFileStream('/home/user/staged', body, { signal })
      expect(getInfo).toHaveBeenCalledExactlyOnceWith({ signal })
      expect(writeFile).toHaveBeenCalledExactlyOnceWith('/home/user/staged', body, {
        signal,
        useOctetStream: true,
      })
    }
  )

  it.each(['0.5.6', '0.4.10', 'unknown', undefined])(
    'refuses streaming for envd %s before consuming or uploading the body',
    async (envdVersion) => {
      const sandbox = await sessionSandbox('created')
      if (!sandbox?.writeFileStream) throw new Error('Missing streaming sandbox')
      const pull = vi.fn()
      const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
      getInfo.mockResolvedValueOnce({ envdVersion })
      await expect(
        sandbox.writeFileStream('/home/user/staged', body, {
          signal: new AbortController().signal,
        })
      ).rejects.toThrow('envd 0.5.7 or later')
      expect(pull).not.toHaveBeenCalled()
      expect(writeFile).not.toHaveBeenCalled()
      await body.cancel()
    }
  )

  it('does not start a streamed write when Stop arrives during version lookup', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox?.writeFileStream) throw new Error('Missing streaming sandbox')
    const controller = new AbortController()
    getInfo.mockImplementationOnce(async () => {
      controller.abort(new Error('Stopped'))
      return { envdVersion: '0.6.2' }
    })
    const body = new Blob(['bytes']).stream()
    await expect(
      sandbox.writeFileStream('/home/user/staged', body, { signal: controller.signal })
    ).rejects.toThrow('Stopped')
    expect(writeFile).not.toHaveBeenCalled()
    await body.cancel()
  })

  it('records command ownership before dispatch and joins the matching kernel receipt', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    let recordedId = ''
    const claimProcess = vi.fn(async (process) => {
      expect(runCommand).not.toHaveBeenCalled()
      expect(process).toMatchObject({ sandboxId: 'retained', sessionKey: 'chat' })
      recordedId = process.id
    })
    const settleProcess = vi.fn(async (id: string) => {
      expect(id).toBe(recordedId)
      expect(stopCommand).toHaveBeenCalledOnce()
    })
    runCommand.mockImplementationOnce(async (command: string) => {
      expect(command).toContain(`run ${recordedId} `)
      return { pid: 1, wait: async () => ({ stdout: 'done', stderr: '', exitCode: 0 }) }
    })
    await observeSandboxExecution(
      { hold: vi.fn(), unsettled: vi.fn(), claimProcess, settleProcess },
      () => sandbox.runCommand('work', { timeoutMs: 1000 })
    )
    expect(claimProcess).toHaveBeenCalledOnce()
    expect(settleProcess).toHaveBeenCalledOnce()
    expect(stopCommand.mock.calls[0]?.[0]).toContain(`stop ${recordedId}`)
  })

  it('preserves an untracked existing machine without silently replacing or reusing it', async () => {
    list.mockReturnValue({ nextItems, hasNext: false })
    nextItems.mockResolvedValue([
      { ...candidate('untracked', 1), metadata: { simSessionKey: 'chat' } },
    ])
    await expect(e2bProvider.findSessionSandbox?.(sessionKey, {})).rejects.toThrow(
      'requires recovery before reuse'
    )
    expect(connect).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('refuses dispatch when command ownership cannot be persisted', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    await observeSandboxExecution(
      {
        hold: vi.fn(),
        unsettled: vi.fn(),
        claimProcess: async () => {
          throw new Error('ownership unavailable')
        },
      },
      () => sandbox.runCommand('work', { timeoutMs: 1000 })
    )
    expect(runCommand).not.toHaveBeenCalled()
    expect(stopCommand).not.toHaveBeenCalled()
  })

  it('closes a recorded command if Stop arrives while its database receipt is being written', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    const controller = new AbortController()
    const settleProcess = vi.fn()
    await observeSandboxExecution(
      {
        hold: vi.fn(),
        unsettled: vi.fn(),
        settleProcess,
        claimProcess: async () => {
          controller.abort(new Error('User Stop'))
        },
      },
      () => sandbox.runCommand('work', { timeoutMs: 1000, signal: controller.signal })
    )
    expect(runCommand).not.toHaveBeenCalled()
    expect(stopCommand).toHaveBeenCalledOnce()
    expect(settleProcess).toHaveBeenCalledOnce()
  })

  const process = {
    id: '00000000-0000-4000-8000-000000000001',
    sandboxId: 'retained',
    sessionKey: 'chat',
  }

  it('recovers the exact sandbox and releases its allocation lock before stopping the command', async () => {
    getInfo.mockResolvedValueOnce({
      metadata: { simSessionKey: 'chat' },
      endAt: new Date(Date.now() + 3_600_000),
    })
    stopCommand.mockImplementationOnce(async () => {
      expect(lockState.active).toBe(false)
      return { stdout: '{"settled":true}', exitCode: 0 }
    })
    const signal = new AbortController().signal
    await stopE2BSessionProcess(process, signal)
    expect(getInfo).toHaveBeenCalledWith('retained', expect.objectContaining({ signal }))
    expect(connect).toHaveBeenCalledWith('retained', expect.objectContaining({ signal }))
    expect(connect.mock.calls[0]?.[1].timeoutMs).toBeGreaterThan(3_590_000)
    expect(list).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it.each(['lookup', 'connect'] as const)(
    'accepts sandbox expiry during %s, while other provider failures remain unresolved',
    async (stage) => {
      getInfo.mockResolvedValue({ metadata: { simSessionKey: 'chat' }, endAt: new Date() })
      const operation = stage === 'lookup' ? getInfo : connect
      operation.mockRejectedValueOnce(new NotFoundError('gone'))
      await stopE2BSessionProcess(process, new AbortController().signal)
      expect(stopCommand).not.toHaveBeenCalled()
      operation.mockRejectedValueOnce(new Error('outage'))
      await expect(stopE2BSessionProcess(process, new AbortController().signal)).rejects.toThrow(
        'outage'
      )
    }
  )

  it('refuses recovery of a sandbox belonging to another session', async () => {
    getInfo.mockResolvedValueOnce({ metadata: { simSessionKey: 'other' }, endAt: new Date() })
    await expect(stopE2BSessionProcess(process, new AbortController().signal)).rejects.toThrow(
      'scope'
    )
    expect(connect).not.toHaveBeenCalled()
    expect(stopCommand).not.toHaveBeenCalled()
  })

  it("terminates only the recorded session's sandbox, and treats an expired one as gone", async () => {
    const terminate = (sessionKey: string) =>
      e2bProvider.terminateSessionSandbox?.(
        { sandboxId: 'retained', sessionKey },
        new AbortController().signal
      )
    getInfo.mockResolvedValueOnce({ metadata: { simSessionKey: 'other' }, endAt: new Date() })
    await expect(terminate('chat')).rejects.toThrow('scope')
    expect(killPaused).not.toHaveBeenCalled()

    getInfo.mockRejectedValueOnce(new NotFoundError('gone'))
    await terminate('chat')
    expect(killPaused).not.toHaveBeenCalled()

    getInfo.mockResolvedValueOnce({ metadata: { simSessionKey: 'chat' }, endAt: new Date() })
    killPaused.mockResolvedValueOnce(true)
    await terminate('chat')
    expect(killPaused).toHaveBeenCalledExactlyOnceWith(
      'retained',
      expect.objectContaining({ apiKey: 'test' })
    )
  })

  it('propagates the recovery budget through lookup and refuses further dispatch after it expires', async () => {
    const controller = new AbortController()
    getInfo.mockImplementationOnce(async (_id, options) => {
      expect(options.signal).toBe(controller.signal)
      controller.abort(new Error('recovery budget expired'))
      return { metadata: { simSessionKey: 'chat' }, endAt: new Date() }
    })
    await expect(stopE2BSessionProcess(process, controller.signal)).rejects.toThrow(
      'budget expired'
    )
    expect(connect).not.toHaveBeenCalled()
    expect(stopCommand).not.toHaveBeenCalled()
  })

  it('searches paused workbenches and all pages before choosing the canonical session', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    let pages = 2
    list.mockReturnValue({
      nextItems,
      get hasNext() {
        return pages > 0
      },
    })
    nextItems.mockImplementation(async () =>
      --pages ? [candidate('newer', 20)] : [candidate('retained', 10)]
    )
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(list.mock.calls[0]?.[0].query.state).toEqual(['running', 'paused'])
    expect(nextItems).toHaveBeenCalledTimes(2)
    expect(connect).toHaveBeenCalledWith('retained', expect.anything())
    expect(connect.mock.calls[0]?.[1].timeoutMs).toBeGreaterThan(3_590_000)
    expect(sandbox?.sandboxId).toBe('retained')
  })

  it('distinguishes absence from lookup and reconnect outages', async () => {
    list.mockReturnValue({ nextItems, hasNext: false })
    nextItems.mockResolvedValueOnce([])
    expect(await e2bProvider.findSessionSandbox?.(sessionKey, {})).toBeNull()
    nextItems.mockRejectedValueOnce(new Error('listing unavailable'))
    await expect(e2bProvider.findSessionSandbox?.(sessionKey, {})).rejects.toThrow(
      'listing unavailable'
    )
    nextItems.mockResolvedValue([candidate('retained', 10)])
    connect.mockRejectedValueOnce(new Error('resume unavailable'))
    await expect(e2bProvider.findSessionSandbox?.(sessionKey, {})).rejects.toThrow(
      'resume unavailable'
    )
  })

  it.each(['created', 'reconnected'] as const)(
    'a %s session preserves parallel deadlines',
    async (source) => {
      const sandbox = await sessionSandbox(source)
      getInfo.mockResolvedValueOnce({ endAt: new Date(Date.now() + 3_600_000) })
      await sandbox?.extendLifetime?.(60_000)
      expect(setTimeout).not.toHaveBeenCalled()
      getInfo.mockResolvedValueOnce({ endAt: new Date(Date.now() + 1000) })
      await sandbox?.extendLifetime?.(60_000)
      expect(setTimeout).toHaveBeenCalledWith(60_000)
    }
  )
  it.each(['created', 'reconnected'] as const)('Stop preserves a %s workbench', async (source) => {
    const sandbox = await sessionSandbox(source)
    if (!sandbox) throw new Error('Missing sandbox')
    let entered!: () => void
    let cancel!: (error: Error) => void
    const waiting = new Promise<void>((resolve) => {
      entered = resolve
    })
    runCommand.mockResolvedValue({
      pid: 101,
      wait: () => {
        entered()
        return new Promise((_resolve, reject) => {
          cancel = reject
        })
      },
    })
    stopCommand.mockImplementation(async () => {
      cancel(new Error('process cancelled'))
      return { stdout: '{"settled": true}', stderr: '', exitCode: 0 }
    })
    const controller = new AbortController()
    const result = sandbox.runCommand('long job', { timeoutMs: 60_000, signal: controller.signal })
    await waiting
    controller.abort()
    await result
    expect(stopCommand).toHaveBeenCalledOnce()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it.each(['created', 'reconnected'] as const)(
    'output overflow preserves a %s workbench',
    async (source) => {
      const sandbox = await sessionSandbox(source)
      if (!sandbox) throw new Error('Missing sandbox')
      runCommand.mockImplementation(async (_command, options) => ({
        pid: 102,
        wait: async () => {
          options.onStdout('x'.repeat(32))
          return { stdout: '', stderr: '', exitCode: 0 }
        },
      }))
      await expect(
        sandbox.runCommand('too loud', { timeoutMs: 60_000, maxOutputBytes: 8 })
      ).rejects.toThrow()
      expect(stopCommand).toHaveBeenCalledOnce()
      expect(killSandbox).not.toHaveBeenCalled()
    }
  )

  it('does not launch a session command after Stop', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    await expect(
      sandbox.runCommand('late job', {
        timeoutMs: 60_000,
        signal: AbortSignal.abort(new Error('User Stop')),
      })
    ).rejects.toThrow('User Stop')
    expect(runCommand).not.toHaveBeenCalled()
  })

  it.each(['launch', 'kill'] as const)(
    'reports %s uncertainty to the owning tool independently of its error response',
    async (stage) => {
      const sandbox = await sessionSandbox('created')
      if (!sandbox) throw new Error('Missing sandbox')
      const controller = new AbortController()
      if (stage === 'launch') {
        runCommand.mockRejectedValueOnce(new Error('launch acknowledgement lost'))
        stopCommand.mockRejectedValueOnce(new Error('control unavailable'))
      } else {
        runCommand.mockResolvedValueOnce({
          pid: 109,
          wait: async () => {
            controller.abort(new Error('User Stop'))
            throw controller.signal.reason
          },
        })
        stopCommand.mockRejectedValueOnce(new Error('kill unavailable'))
      }
      const unsettled = vi.fn()
      await expect(
        observeSandboxExecution({ hold: vi.fn(), unsettled }, () =>
          sandbox.runCommand('write once', {
            timeoutMs: 60_000,
            atMostOnce: true,
            signal: controller.signal,
          })
        )
      ).rejects.toThrow()
      expect(unsettled).toHaveBeenCalledOnce()
    }
  )

  it('keeps ownership through a delayed kill acknowledgement', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    const controller = new AbortController()
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => {
      entered = resolve
    })
    let stopped!: () => void
    stopCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stopped = () => resolve({ stdout: '{"settled": true}', stderr: '', exitCode: 0 })
        })
    )
    runCommand.mockResolvedValueOnce({
      pid: 104,
      wait: () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
            once: true,
          })
          entered()
        }),
    })
    let settled = false
    const execution = sandbox
      .runCommand('long job', { timeoutMs: 60_000, signal: controller.signal })
      .finally(() => {
        settled = true
      })
    await waiting
    controller.abort(new Error('User Stop'))
    try {
      await sleep(1)
      expect(stopCommand).toHaveBeenCalledOnce()
      expect(settled).toBe(false)
    } finally {
      stopped()
      await execution
    }
    expect(settled).toBe(true)
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('does not mistake the named process exit for a namespace receipt', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    const controller = new AbortController()
    runCommand.mockResolvedValueOnce({
      pid: 110,
      wait: async () => {
        controller.abort(new Error('User Stop'))
        await sleep(1)
        return { stdout: '', stderr: '', exitCode: 0 }
      },
    })
    stopCommand.mockRejectedValueOnce(new Error('kill unavailable'))
    const unsettled = vi.fn()
    await expect(
      observeSandboxExecution({ hold: vi.fn(), unsettled }, () =>
        sandbox.runCommand('finishing job', { timeoutMs: 60_000, signal: controller.signal })
      )
    ).rejects.toThrow('kill unavailable')

    expect(stopCommand).toHaveBeenCalledOnce()
    expect(unsettled).toHaveBeenCalledOnce()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('surfaces a failed process kill instead of acknowledging cancellation', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    const controller = new AbortController()
    runCommand.mockResolvedValueOnce({
      pid: 105,
      wait: async () => {
        controller.abort(new Error('User Stop'))
        throw controller.signal.reason
      },
    })
    stopCommand.mockRejectedValueOnce(new Error('kill unavailable'))
    await expect(
      sandbox.runCommand('long job', { timeoutMs: 60_000, signal: controller.signal })
    ).rejects.toThrow('kill unavailable')
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('accepts a kernel receipt proving the command namespace is settled', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    const controller = new AbortController()
    runCommand.mockResolvedValueOnce({
      pid: 108,
      wait: async () => {
        controller.abort(new Error('User Stop'))
        throw controller.signal.reason
      },
    })
    stopCommand.mockResolvedValueOnce({ stdout: '{"settled": true}', stderr: '', exitCode: 0 })
    const result = await sandbox.runCommand('finished job', {
      timeoutMs: 60_000,
      signal: controller.signal,
    })
    expect(result).toMatchObject({ exitCode: 1, stderr: 'User Stop' })
    expect(stopCommand).toHaveBeenCalledOnce()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('reconnects an at-most-once session command to its known PID without relaunching', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    runCommand.mockResolvedValueOnce({
      pid: 106,
      wait: async () => {
        throw new Error('stream disconnected')
      },
    })
    connectCommand.mockResolvedValueOnce({
      pid: 106,
      wait: async () => ({ stdout: 'done', stderr: '', exitCode: 0 }),
    })
    const result = await sandbox.runCommand('write once', { timeoutMs: 60_000, atMostOnce: true })
    expect(result).toMatchObject({ stdout: 'done', exitCode: 0 })
    expect(runCommand).toHaveBeenCalledOnce()
    expect(connectCommand).toHaveBeenCalledWith(106, expect.anything())
    expect(stopCommand).toHaveBeenCalledOnce()
  })

  it('stops its known process when result recovery fails', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    runCommand.mockResolvedValueOnce({
      pid: 107,
      wait: async () => {
        throw new Error('stream disconnected')
      },
    })
    connectCommand.mockRejectedValueOnce(new Error('reconnect unavailable'))
    await sandbox.runCommand('long job', { timeoutMs: 60_000 })
    expect(stopCommand).toHaveBeenCalledOnce()
    expect(killSandbox).not.toHaveBeenCalled()
  })

  it('returns what a session command printed before its own timeout stopped it', async () => {
    runCommand.mockImplementation(
      async (
        _command: string,
        options: { onStdout?: (chunk: string) => void; onStderr?: (chunk: string) => void }
      ) => {
        options.onStdout?.('rendered 1 of 3\n')
        options.onStderr?.('slow frame\n')
        options.onStdout?.('rendered 2 of 3\n')
        return {
          pid: 7,
          wait: async () => {
            throw Object.assign(
              new Error("deadline_exceeded: This error is likely due to exceeding 'timeoutMs'"),
              { name: 'TimeoutError' }
            )
          },
        }
      }
    )
    const sandbox = await sessionSandbox('reconnected')
    const result = await sandbox?.runCommand('render', { timeoutMs: 1000 })
    expect(result).toMatchObject({
      timedOut: true,
      exitCode: 124,
      stdout: 'rendered 1 of 3\nrendered 2 of 3\n',
      stderr: 'slow frame\n',
    })
  })
  it('creates the output directory through the launcher and returns the listing its receipt carries', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    runCommand.mockResolvedValueOnce({
      pid: 1,
      wait: async () => ({ stdout: 'done', stderr: '', exitCode: 0 }),
    })
    stopCommand.mockResolvedValueOnce({
      stdout: JSON.stringify({ settled: true, outputs: [['report.csv', 'f', 1]] }),
      stderr: '',
      exitCode: 0,
    })
    const result = await sandbox.runCommand('work', {
      timeoutMs: 1000,
      outputDirectory: '/tmp/sim/outputs/call-x',
    })
    expect(runCommand.mock.calls[0]?.[0]).toContain(
      ` '${Buffer.from('/tmp/sim/outputs/call-x').toString('base64')}'`
    )
    expect(result).toMatchObject({ stdout: 'done', exitCode: 0 })
    expect(result.outputListing).toEqual([
      {
        path: '/tmp/sim/outputs/call-x/report.csv',
        relativePath: 'report.csv',
        kind: 'file',
        size: 1,
      },
    ])
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('refuses a root session command an output directory, which it would leave root-owned', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    await expect(
      sandbox.runCommand('work', {
        timeoutMs: 1000,
        rootUser: true,
        outputDirectory: '/tmp/sim/outputs/call-root',
      })
    ).rejects.toThrow('Only an ordinary-user session command creates its output directory')
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('fails a command whose launcher could not create its output directory', async () => {
    const sandbox = await sessionSandbox('created')
    if (!sandbox) throw new Error('Missing sandbox')
    runCommand.mockResolvedValueOnce({
      pid: 1,
      wait: async () => ({ stdout: '', stderr: '', exitCode: 125 }),
    })
    stopCommand.mockResolvedValueOnce({
      stdout: '{"settled": true, "cli": null, "output": "failed"}',
      stderr: '',
      exitCode: 0,
    })
    await expect(
      sandbox.runCommand('work', { timeoutMs: 1000, outputDirectory: '/tmp/sim/outputs/call-x' })
    ).rejects.toThrow('Failed to create the sandbox output directory')
  })

  describe('when an abort lands before E2B replies', () => {
    /** Streams one chunk, then the abort lands while the command waits on E2B. */
    function abortWhileWaiting(controller: AbortController, reason: Error): void {
      runCommand.mockImplementationOnce(
        async (_command: string, options: { onStdout?: (chunk: string) => void }) => {
          options.onStdout?.('rendered 1 of 3\n')
          return {
            pid: 8,
            wait: () =>
              new Promise((_resolve, reject) => {
                controller.signal.addEventListener(
                  'abort',
                  () => reject(new Error('stream aborted')),
                  { once: true }
                )
                controller.abort(reason)
              }),
          }
        }
      )
    }

    async function run(kind: 'code' | 'command', signal: AbortSignal, oneShot = false) {
      const sandbox = oneShot
        ? await e2bProvider.create('mothership', {})
        : await sessionSandbox('reconnected')
      if (!sandbox) throw new Error('Missing sandbox')
      return kind === 'code'
        ? sandbox.runCode('render()', { timeoutMs: 10_000, signal })
        : sandbox.runCommand('render', { timeoutMs: 10_000, signal })
    }

    it.each(['code', 'command'] as const)(
      'returns what the %s printed when its own deadline stops it',
      async (kind) => {
        const controller = new AbortController()
        abortWhileWaiting(controller, new DOMException('timeout', 'AbortError'))
        const result = await run(kind, controller.signal)
        expect(result).toMatchObject({ timedOut: true, stdout: 'rendered 1 of 3\n' })
        expect(stopCommand).toHaveBeenCalledOnce()
      }
    )

    it('keeps a Stop of running code a cancellation', async () => {
      const controller = new AbortController()
      abortWhileWaiting(controller, new Error('User Stop'))
      await expect(run('code', controller.signal)).rejects.toThrow('stream aborted')
      expect(stopCommand).toHaveBeenCalledOnce()
    })

    it('leaves a one-shot sandbox’s deadline to the caller', async () => {
      const controller = new AbortController()
      abortWhileWaiting(controller, new DOMException('timeout', 'AbortError'))
      await expect(run('code', controller.signal, true)).rejects.toThrow('stream aborted')
    })

    it('never reports a Stop of a command as its timeout', async () => {
      const controller = new AbortController()
      abortWhileWaiting(controller, new Error('User Stop'))
      const result = await run('command', controller.signal)
      expect(result.timedOut).toBeUndefined()
      expect(stopCommand).toHaveBeenCalledOnce()
    })
  })

  it.each([
    ['stale', SessionCliStaleError],
    ['failed', Error],
  ] as const)(
    'rejects a launch whose receipt reports a %s CLI, whatever its process returned',
    async (cli, expected) => {
      runCommand.mockResolvedValue({
        pid: 9,
        wait: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
      })
      stopCommand.mockResolvedValue({
        stdout: JSON.stringify({ settled: true, cli }),
        stderr: '',
        exitCode: 0,
      })
      const sandbox = await sessionSandbox('reconnected')
      const launched = sandbox?.runCommand('touch /tmp/marker', {
        timeoutMs: 1000,
        verifyCli: { path: '/home/user/.sim-cli/r/cli.mjs', artifacts: { a: 'b' } },
      })
      await expect(launched).rejects.toBeInstanceOf(expected)
      await expect(launched).rejects.toThrow(cli === 'stale' ? 'changed' : 'verification failed')
      const [command] = runCommand.mock.calls.at(-1) ?? []
      expect(command).toContain(
        Buffer.from(
          JSON.stringify({ path: '/home/user/.sim-cli/r/cli.mjs', artifacts: { a: 'b' } })
        ).toString('base64')
      )
    }
  )
})

describe('E2B session lease', () => {
  const IDLE_MS = 20 * 60_000
  const LEASE_MS = IDLE_MS + 60_000

  /** Counts control-plane requests; connect and setTimeout both set the deadline, so a caller must preserve it. */
  function controlPlane(remainingMs: number) {
    const plane = { endAtMs: Date.now() + remainingMs, requests: 0 }
    list.mockReturnValue({ nextItems, hasNext: false })
    nextItems.mockResolvedValue([{ ...candidate('retained', 10), endAt: new Date(plane.endAtMs) }])
    const sandbox = {
      sandboxId: 'retained',
      getInfo: async () => {
        plane.requests++
        return { endAt: new Date(plane.endAtMs) }
      },
      setTimeout: async (timeoutMs: number) => {
        plane.requests++
        plane.endAtMs = Date.now() + timeoutMs
      },
    }
    connect.mockImplementation(async (_id: string, options: { timeoutMs: number }) => {
      plane.requests++
      plane.endAtMs = Date.now() + options.timeoutMs
      return sandbox
    })
    create.mockImplementation(async (_template: string, options: { timeoutMs: number }) => {
      plane.requests++
      plane.endAtMs = Date.now() + options.timeoutMs
      return sandbox
    })
    return plane
  }

  it('grants a reused lease in the reconnect and keeps the idle window without more requests', async () => {
    const plane = controlPlane(5 * 60_000)
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    expect(plane.endAtMs).toBeGreaterThanOrEqual(Date.now() + LEASE_MS - 1000)
    expect(sandbox?.outlives?.(IDLE_MS, Date.now())).toBe(true)
    await sandbox?.extendLifetime?.(IDLE_MS)
    expect(plane.endAtMs).toBeGreaterThanOrEqual(Date.now() + IDLE_MS)
    expect(plane.requests).toBe(1)
  })

  it('grants a created lease at creation without reading it back', async () => {
    const plane = controlPlane(0)
    const sandbox = await e2bProvider.create('mothership', {
      sessionKey: 'chat',
      lifetimeMs: LEASE_MS,
    })
    expect(sandbox.outlives?.(IDLE_MS, Date.now())).toBe(true)
    await sandbox.extendLifetime?.(IDLE_MS)
    expect(plane.endAtMs).toBeGreaterThanOrEqual(Date.now() + LEASE_MS - 1000)
    expect(plane.requests).toBe(1)
  })

  it('keeps a later deadline another job already granted', async () => {
    const plane = controlPlane(2 * 3_600_000)
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    await sandbox?.extendLifetime?.(IDLE_MS)
    expect(plane.endAtMs).toBeGreaterThanOrEqual(Date.now() + 2 * 3_600_000 - 1000)
    expect(plane.requests).toBe(1)
  })

  it('reads back and extends a lease it did not grant itself', async () => {
    const plane = controlPlane(5 * 60_000)
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(sandbox?.outlives?.(IDLE_MS, Date.now())).toBe(false)
    await sandbox?.extendLifetime?.(LEASE_MS)
    expect(plane.endAtMs).toBeGreaterThanOrEqual(Date.now() + LEASE_MS - 1000)
    expect(plane.requests).toBe(3)
    await sandbox?.extendLifetime?.(IDLE_MS)
    expect(plane.requests).toBe(3)
  })
})

describe('E2B continuous-runtime cap', () => {
  const CAP_MS = E2B_MAX_SANDBOX_LIFETIME_MS
  const LEASE_MS = 21 * 60_000

  /** Models E2B: every timeout is clamped to the cap, and resuming a paused sandbox restarts it. */
  function cappedPlane(runningForMs: number) {
    const plane = { startedAtMs: Date.now() - runningForMs, endAtMs: 0, paused: false }
    const clampedEnd = (timeoutMs: number) =>
      Math.min(Date.now() + timeoutMs, plane.startedAtMs + CAP_MS)
    plane.endAtMs = clampedEnd(5 * 60_000)
    list.mockReturnValue({ nextItems, hasNext: false })
    nextItems.mockImplementation(async () => [
      {
        ...candidate('retained', 0),
        state: plane.paused ? 'paused' : 'running',
        startedAt: new Date(plane.startedAtMs),
        endAt: new Date(plane.endAtMs),
      },
    ])
    pause.mockImplementation(async () => {
      plane.paused = true
      return true
    })
    const sandbox = {
      sandboxId: 'retained',
      getInfo: async () => ({ endAt: new Date(plane.endAtMs) }),
      setTimeout: async (timeoutMs: number) => {
        plane.endAtMs = clampedEnd(timeoutMs)
      },
      commands: {
        run: async (_command: string, options: { background?: boolean }) => {
          if (options.background === false) {
            return { stdout: '{"settled": true}', stderr: '', exitCode: 0 }
          }
          throw Object.assign(new Error('Sandbox timeout: end of life'), { name: 'TimeoutError' })
        },
      },
    }
    connect.mockImplementation(async (_id: string, options: { timeoutMs: number }) => {
      if (plane.paused) {
        plane.paused = false
        plane.startedAtMs = Date.now()
      }
      plane.endAtMs = clampedEnd(options.timeoutMs)
      return sandbox
    })
    return plane
  }

  it('never records a reused lease past the cap when the runtime cannot be reset', async () => {
    const plane = cappedPlane(CAP_MS - 10 * 60_000)
    pause.mockRejectedValueOnce(new Error('pause unavailable'))
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    const now = Date.now()
    expect(plane.endAtMs).toBeLessThan(now + LEASE_MS)
    expect(sandbox?.outlives?.(LEASE_MS, now)).toBe(false)
    expect(sandbox?.outlives?.(plane.endAtMs - now - 1000, now)).toBe(true)
    await sandbox?.extendLifetime?.(LEASE_MS)
    expect(sandbox?.outlives?.(LEASE_MS, Date.now())).toBe(false)
  })

  it('pauses and resumes a workbench whose lease would outrun the cap', async () => {
    const plane = cappedPlane(CAP_MS - 10 * 60_000)
    const requestedAtMs = Date.now()
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    expect(plane.startedAtMs).toBeGreaterThanOrEqual(requestedAtMs)
    expect(plane.endAtMs).toBeGreaterThanOrEqual(requestedAtMs + LEASE_MS)
    expect(sandbox?.outlives?.(LEASE_MS, requestedAtMs)).toBe(true)
  })

  it('reports reaching the cap as the provider limit, not a user timeout', async () => {
    cappedPlane(CAP_MS - 30_000)
    pause.mockRejectedValueOnce(new Error('pause unavailable'))
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    const result = await sandbox?.runCommand('long job', { timeoutMs: LEASE_MS })
    expect(result?.providerFailure).toBe('provider_limit')
    expect(result?.timedOut).toBeUndefined()
  })

  it('measures the command deadline from dispatch, after a slow ownership write', async () => {
    cappedPlane(CAP_MS - 30_000)
    pause.mockRejectedValueOnce(new Error('pause unavailable'))
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    if (!sandbox) throw new Error('Missing sandbox')
    const realNow = Date.now
    let ownershipWriteMs = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ownershipWriteMs)
    try {
      const result = await observeSandboxExecution(
        {
          hold: vi.fn(),
          unsettled: vi.fn(),
          claimProcess: async () => {
            ownershipWriteMs = 2_000
          },
        },
        () => sandbox.runCommand('long job', { timeoutMs: 29_000 })
      )
      expect(result.providerFailure).toBe('provider_limit')
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps a command that reaches its own timeout near the cap a user timeout', async () => {
    cappedPlane(CAP_MS - 50_000)
    pause.mockRejectedValueOnce(new Error('pause unavailable'))
    const sandbox = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    const result = await sandbox?.runCommand('short job', { timeoutMs: 1000 })
    expect(result?.providerFailure).toBeUndefined()
    expect(result?.timedOut).toBe(true)
  })
})

describe('E2B session reconnect hint', () => {
  const LEASE_MS = 21 * 60_000

  /**
   * Models the control plane other replicas share: the listing shows the live workbenches, a
   * reconnect to one that is gone fails, and a reconnect only ever extends a running deadline.
   */
  function sharedPlane(...live: string[]) {
    const plane = {
      live,
      startedAtMs: Date.now() - 3_600_000,
      endAtMs: Date.now() + 60_000,
    }
    list.mockImplementation(() => ({ nextItems, hasNext: false }))
    nextItems.mockImplementation(async () =>
      plane.live.map((sandboxId) => ({
        ...candidate(sandboxId, 0),
        startedAt: new Date(plane.startedAtMs),
        endAt: new Date(plane.endAtMs),
      }))
    )
    connect.mockImplementation(async (sandboxId: string, options: { timeoutMs: number }) => {
      if (!plane.live.includes(sandboxId))
        throw new NotFoundError(`Paused sandbox ${sandboxId} not found`)
      plane.endAtMs = Math.max(plane.endAtMs, Date.now() + options.timeoutMs)
      return { sandboxId, getInfo: async () => ({ endAt: new Date(plane.endAtMs) }), setTimeout }
    })
    return plane
  }

  it('reconnects a reused workbench without listing it again', async () => {
    sharedPlane('retained')
    await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    const reused = await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    expect(reused?.sandboxId).toBe('retained')
    expect(list).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledTimes(2)
    expect(connect.mock.calls[1]?.[1].timeoutMs).toBeGreaterThanOrEqual(LEASE_MS)
    expect(reused?.outlives?.(LEASE_MS - 1000, Date.now())).toBe(true)
  })

  it.each([
    ['reaped', () => {}],
    ['unreachable', () => connect.mockRejectedValueOnce(new Error('gateway unavailable'))],
  ])('looks the workbench up again when the hinted one is %s', async (_state, failReconnect) => {
    const plane = sharedPlane('retained')
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    plane.live = ['replacement']
    failReconnect()
    const found = await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(found?.sandboxId).toBe('replacement')
    expect(list).toHaveBeenCalledTimes(2)
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(list).toHaveBeenCalledTimes(2)
    expect(connect.mock.calls.at(-1)?.[0]).toBe('replacement')
  })

  it('reports a session with no workbench left once the hinted one is gone', async () => {
    const plane = sharedPlane('retained')
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    plane.live = []
    expect(await e2bProvider.findSessionSandbox?.(sessionKey, {})).toBeNull()
  })

  it('looks the workbench up again when the lease would reach its runtime cap', async () => {
    const plane = sharedPlane('retained')
    plane.startedAtMs = Date.now() - E2B_MAX_SANDBOX_LIFETIME_MS + 10 * 60_000
    pause.mockResolvedValue(true)
    await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: 6 * 60_000 })
    expect(pause).not.toHaveBeenCalled()
    await e2bProvider.findSessionSandbox?.(sessionKey, { lifetimeMs: LEASE_MS })
    expect(list).toHaveBeenCalledTimes(2)
    expect(pause).toHaveBeenCalledWith('retained', expect.anything())
  })

  it('does not reconnect to a workbench the retention sweep killed', async () => {
    const plane = sharedPlane('retained')
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    getInfo.mockResolvedValueOnce({
      state: 'paused',
      metadata: { simSessionKey: sessionKey },
      endAt: new Date(Date.now() - 60_000),
    })
    killPaused.mockResolvedValueOnce(true)
    await e2bProvider.killPausedSessionSandbox?.(
      { sandboxId: 'retained', sessionKey, pausedAtMs: Date.now() - 60_000 },
      Date.now()
    )
    plane.live = ['replacement']
    connect.mockClear()
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(connect.mock.calls.map(([sandboxId]) => sandboxId)).toEqual(['replacement'])
  })
  it('does not reconnect to a workbench recovery terminated', async () => {
    const plane = sharedPlane('retained')
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    getInfo.mockResolvedValueOnce({ metadata: { simSessionKey: sessionKey }, endAt: new Date() })
    killPaused.mockResolvedValueOnce(true)
    await e2bProvider.terminateSessionSandbox?.(
      { sandboxId: 'retained', sessionKey },
      new AbortController().signal
    )
    plane.live = ['replacement']
    connect.mockClear()
    await e2bProvider.findSessionSandbox?.(sessionKey, {})
    expect(connect.mock.calls.map(([sandboxId]) => sandboxId)).toEqual(['replacement'])
  })
})
