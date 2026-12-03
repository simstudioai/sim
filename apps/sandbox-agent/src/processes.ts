import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:os'
import { createLogger } from '@sim/logger'
import {
  type ProcessEvent,
  SANDBOX_AGENT_MAX_EVENT_DATA_BYTES,
  SANDBOX_AGENT_OUTPUT_EVENT_OVERHEAD_BYTES,
  type SandboxAgentCliVerification,
  type SandboxAgentRejectionReason,
  type StartProcessRequest,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import type { Accounts } from '@/accounts'
import { COMMAND_MARKER_ENV, reapCommandProcesses } from '@/descendants'
import type { FileWorker } from '@/file-worker'
import type { CliVerdict } from '@/verify-cli'

const logger = createLogger('SandboxAgentProcesses')

/** An event as stored and replayed; heartbeats are per-connection and never stored. */
export type RecordedEvent = Exclude<ProcessEvent, { type: 'heartbeat' }>

/** Exit status reported when the agent's own timeout stopped the process (as E2B reports it). */
const TIMEOUT_EXIT_CODE = 124

/** Exit status reported for a process the sandbox's lifetime ended (SIGKILL's shell code). */
const LIFETIME_EXIT_CODE = 137

/**
 * How long a finished process's output pipes may stay open after the process itself exited.
 * A background grandchild that kept stdout open would otherwise hold the command open until
 * its timeout; after the grace the pipes are closed and the exit is reported.
 */
const PIPE_DRAIN_GRACE_MS = 2_000

/** Longest an output byte waits before it is sent as part of a coalesced event. */
const OUTPUT_FLUSH_MS = 50

/** A finished process stays attachable this long, so a reconnecting client can read the exit. */
const FINISHED_RETENTION_MS = 10 * 60 * 1000
const MAX_RUNNING_PROCESSES = 64
const MAX_RECORDED_PROCESSES = 1024
/** Output retained across finished processes before the oldest are forgotten. */
const MAX_FINISHED_OUTPUT_BYTES = 64 * 1024 * 1024

/** A launch's CLI check that has not answered by then counts as one that could not complete. */
const VERIFY_CLI_TIMEOUT_MS = 30_000

/**
 * What the agent runs as the sandbox user on a process's behalf, in its file worker: the root
 * daemon lacks CAP_SYS_PTRACE (so cannot read another uid's `/proc/<pid>/environ`) and must not
 * follow user-planted symlinks while checking a CLI.
 */
type SandboxUserTasks = Pick<FileWorker, 'reap' | 'verifyCli'>

type ProcessState = 'launching' | 'running' | 'finished'

/** One launched (or refused) process and every event it produced. */
export class ProcessRecord {
  readonly events: RecordedEvent[] = []
  state: ProcessState = 'launching'
  finishedAtMs?: number
  outputBytes = 0
  private readonly waiters = new Set<() => void>()
  private child?: ChildProcess
  private cancelled = false

  /**
   * @param fingerprint Digest of the start request, or null for a tombstone: a key signalled
   *   before any start arrived, which any later start attaches to and finds already refused.
   * @param reapDescendants Whether the command's whole process tree dies with it (sessions).
   */
  constructor(
    readonly key: string,
    readonly fingerprint: string | null,
    readonly reapDescendants = false
  ) {}

  get pid(): number | undefined {
    return this.child?.pid
  }

  get finished(): boolean {
    return this.state === 'finished'
  }

  /** Appends the next event, numbering it, and wakes every waiting reader. */
  emit(event: DistributiveOmit<RecordedEvent, 'seq'>): void {
    if (this.finished) return
    const recorded = { ...event, seq: this.events.length } as RecordedEvent
    this.events.push(recorded)
    if (recorded.type === 'exit' || recorded.type === 'rejected') {
      this.state = 'finished'
      this.finishedAtMs = Date.now()
    }
    for (const waiter of this.waiters) waiter()
    this.waiters.clear()
  }

  /**
   * Resolves true once the record holds more than `count` events or has finished, or false after
   * `timeoutMs` with nothing new. Readers pull from {@link events} themselves, so a slow reader
   * holds a cursor rather than a copy of the output.
   */
  waitForEvents(count: number, timeoutMs: number): Promise<boolean> {
    if (this.events.length > count || this.finished) return Promise.resolve(true)
    return new Promise((resolve) => {
      const waiter = () => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        resolve(false)
      }, timeoutMs)
      this.waiters.add(waiter)
    })
  }

  attach(child: ChildProcess): void {
    this.child = child
    this.state = 'running'
  }

  /** True when a launch still in its CLI check was cancelled by a signal. */
  get wasCancelled(): boolean {
    return this.cancelled
  }

  /**
   * Signals the whole process group. Before launch, a signal cancels the launch instead, so a
   * client that gave up on a start can be sure nothing runs afterwards.
   */
  signal(signal: 'SIGTERM' | 'SIGKILL'): boolean {
    if (this.finished) return false
    if (this.state === 'launching') {
      this.cancelled = true
      return true
    }
    return killGroup(this.child?.pid, signal)
  }

  /**
   * Ends the record because the sandbox's lifetime ran out: kills its processes and reports a
   * final `exit` flagged `lifetimeExpired` (or, before launch, a `cancelled` refusal) right away,
   * so attached clients learn the outcome before the agent exits.
   */
  expire(asUser: SandboxUserTasks): void {
    if (this.finished) return
    if (this.state === 'launching') {
      this.cancelled = true
      this.emit({ type: 'rejected', reason: 'cancelled' })
      return
    }
    killGroup(this.child?.pid, 'SIGKILL')
    if (this.reapDescendants && this.child?.pid !== undefined) {
      void reapSessionDescendants(this.child.pid, this.key, asUser)
    }
    this.emit({ type: 'exit', exitCode: LIFETIME_EXIT_CODE, lifetimeExpired: true })
  }
}

/**
 * Kills a session command's escaped descendants, found by its marker. The daemon's sweep and the
 * sandbox user's see different processes' environments, so they run side by side; a failed sweep
 * is logged rather than thrown, since the command itself is already ending.
 */
function reapSessionDescendants(
  leaderPid: number,
  key: string,
  asUser: SandboxUserTasks
): Promise<void> {
  return Promise.all([
    reapCommandProcesses(leaderPid, key).catch((error: unknown) => {
      logger.warn('Descendant sweep failed', { error: getErrorMessage(error) })
    }),
    asUser.reap(leaderPid, key).catch((error: unknown) => {
      logger.warn('Sandbox-user descendant sweep failed', { error: getErrorMessage(error) })
    }),
  ]).then(() => {})
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * Sends `signal` to every process in the group led by `pid`; false when none remain.
 *
 * Accepted gap: a descendant that starts its own session (`setsid`) or process group leaves this
 * group and survives a timeout or Stop. The agent has no PID namespace (that needs
 * CAP_SYS_ADMIN), and killing every uid-1000 process would also kill a session's deliberate
 * background work. Such a process is bounded by the sandbox's lifetime, when the agent kills
 * what it can and exits, and by pod deletion, which ends every process in the pod.
 */
function killGroup(pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (pid === undefined) return false
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

function fingerprintOf(request: StartProcessRequest): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex')
}

/**
 * Login shell, as E2B's `commands.run` invokes it (`/bin/bash -l -c`), so profile scripts the
 * image installs apply exactly as they do there.
 */
const SHELL = ['/bin/bash', '-l', '-c'] as const

export type StartOutcome =
  | { record: ProcessRecord }
  | { error: 'process_key_conflict' | 'too_many_processes' }

/**
 * Every process the agent launched, keyed by the client's idempotency key. A key launches at most
 * once: a repeated start with the same request attaches to the existing record instead.
 */
export class ProcessTable {
  private readonly records = new Map<string, ProcessRecord>()
  /** Set by {@link expireAll}; a start arriving afterwards is refused instead of launched. */
  private expired = false

  /**
   * @param asUser Checks a launch's CLI, and repeats a command's descendant sweep, as the sandbox
   *   user. The sandbox user can read its own processes' environments, which is how a `setsid`
   *   escapee running as the user is still found by its marker.
   */
  constructor(
    private readonly accounts: Accounts,
    private readonly baseEnvironment: Record<string, string>,
    private readonly asUser: SandboxUserTasks
  ) {}

  get(key: string): ProcessRecord | undefined {
    return this.records.get(key)
  }

  start(request: StartProcessRequest): StartOutcome {
    const fingerprint = fingerprintOf(request)
    const existing = this.records.get(request.processKey)
    if (existing) {
      return existing.fingerprint === fingerprint || existing.fingerprint === null
        ? { record: existing }
        : { error: 'process_key_conflict' }
    }
    this.evictFinished()
    const active = [...this.records.values()].filter((record) => !record.finished).length
    if (active >= MAX_RUNNING_PROCESSES || this.records.size >= MAX_RECORDED_PROCESSES) {
      return { error: 'too_many_processes' }
    }
    const record = new ProcessRecord(
      request.processKey,
      fingerprint,
      request.reapDescendants === true
    )
    this.records.set(request.processKey, record)
    if (this.expired) {
      record.expire(this.asUser)
      return { record }
    }
    void this.launch(record, request).catch((error: unknown) => {
      logger.error('Process launch failed', { error: getErrorMessage(error) })
      record.emit({ type: 'rejected', reason: 'spawn_failed', message: getErrorMessage(error) })
    })
    return { record }
  }

  /**
   * Signals a process by key. A key no start has named yet gets a tombstone: a finished record
   * refused as `cancelled`, which a start racing in afterwards attaches to instead of launching,
   * so a Stop that overtakes its own start still prevents the run. Returns whether a live process
   * (or pending launch) was signalled.
   */
  signal(key: string, signal: 'SIGTERM' | 'SIGKILL'): boolean {
    const record = this.records.get(key)
    if (record) return record.signal(signal)
    this.evictFinished()
    const tombstone = new ProcessRecord(key, null)
    tombstone.emit({ type: 'rejected', reason: 'cancelled' })
    this.records.set(key, tombstone)
    return false
  }

  /**
   * Ends every live record and refuses every later start; used when the sandbox's lifetime ends
   * or the pod is stopping, so nothing launched during the shutdown flush outlives the agent.
   */
  expireAll(): void {
    this.expired = true
    for (const record of this.records.values()) record.expire(this.asUser)
  }

  private evictFinished(): void {
    const now = Date.now()
    const finished = [...this.records.values()]
      .filter((record) => record.finished)
      .sort((left, right) => (left.finishedAtMs ?? 0) - (right.finishedAtMs ?? 0))
    let retainedBytes = finished.reduce((total, record) => total + record.outputBytes, 0)
    let count = this.records.size
    for (const record of finished) {
      const expired = now - (record.finishedAtMs ?? now) > FINISHED_RETENTION_MS
      if (!expired && retainedBytes <= MAX_FINISHED_OUTPUT_BYTES && count < MAX_RECORDED_PROCESSES)
        break
      this.records.delete(record.key)
      retainedBytes -= record.outputBytes
      count -= 1
    }
  }

  private reject(record: ProcessRecord, reason: SandboxAgentRejectionReason, message?: string) {
    record.emit({ type: 'rejected', reason, ...(message ? { message } : {}) })
  }

  private async launch(record: ProcessRecord, request: StartProcessRequest): Promise<void> {
    const identity = this.accounts.identityFor(request.user)
    if (request.verifyCli) {
      const verdict = await this.verifyCli(request.verifyCli)
      if (record.wasCancelled) return this.reject(record, 'cancelled')
      if (verdict === 'stale') return this.reject(record, 'cli_stale')
      if (verdict === 'failed') return this.reject(record, 'cli_check_failed')
    }
    if (record.wasCancelled) return this.reject(record, 'cancelled')

    const [file, ...args] = request.argv ?? [...SHELL, request.shell ?? '']
    const child = spawn(file, args, {
      cwd: request.cwd ?? identity.home,
      env: {
        ...this.baseEnvironment,
        HOME: identity.home,
        USER: identity.name,
        LOGNAME: identity.name,
        ...request.envs,
        ...(request.reapDescendants ? { [COMMAND_MARKER_ENV]: request.processKey } : {}),
      },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(identity.uid !== undefined ? { uid: identity.uid, gid: identity.gid } : {}),
    })
    const pid = child.pid
    if (pid === undefined) {
      const failure = await new Promise<string>((resolve) => {
        child.once('error', (error) => resolve(getErrorMessage(error)))
      })
      return this.reject(record, 'spawn_failed', failure)
    }
    record.attach(child)
    record.emit({ type: 'started', pid })
    superviseProcess(record, child, pid, request, this.asUser)
  }

  /** The CLI check's verdict; a worker failure or a check past its timeout is `failed`. */
  private async verifyCli(verification: SandboxAgentCliVerification): Promise<CliVerdict> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'failed'>((resolve) => {
      timer = setTimeout(() => resolve('failed'), VERIFY_CLI_TIMEOUT_MS)
    })
    try {
      return await Promise.race([
        this.asUser.verifyCli(verification).catch((error: unknown) => {
          logger.warn('CLI check failed in the file worker', { error: getErrorMessage(error) })
          return 'failed' as const
        }),
        timedOut,
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Streams output into events, enforces the timeout and output budget, and reports the exit. */
function superviseProcess(
  record: ProcessRecord,
  child: ChildProcess,
  pid: number,
  request: StartProcessRequest,
  asUser: SandboxUserTasks
): void {
  let timedOut = false
  /** Settles once a reaped command's descendants are gone; the exit is reported after it. */
  let reaped: Promise<void> = Promise.resolve()
  let outputLimitExceeded = false
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  let drainTimer: ReturnType<typeof setTimeout> | undefined

  const timeoutTimer = setTimeout(() => {
    timedOut = true
    killGroup(pid, 'SIGKILL')
  }, request.timeoutMs)

  /** Charges `bytes` against the budget, stopping the process group once it is exceeded. */
  const charge = (bytes: number): boolean => {
    if (outputLimitExceeded) return false
    if (record.outputBytes + bytes > request.maxOutputBytes) {
      outputLimitExceeded = true
      killGroup(pid, 'SIGKILL')
      return false
    }
    record.outputBytes += bytes
    return true
  }

  /**
   * Coalesces one stream's output: chunks accumulate until
   * {@link SANDBOX_AGENT_MAX_EVENT_DATA_BYTES} or {@link OUTPUT_FLUSH_MS} pass, so a program
   * writing a byte at a time produces a few events a second rather than one per write. Each
   * event is also charged a fixed overhead, which bounds the event count (and its JSON framing)
   * by the same budget as the bytes.
   */
  const forward = (stream: NodeJS.ReadableStream | null, type: 'stdout' | 'stderr') => {
    const decoder = new TextDecoder('utf-8')
    let pending: Buffer[] = []
    let pendingBytes = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      if (pendingBytes === 0) return
      const bytes = Buffer.concat(pending, pendingBytes)
      pending = []
      pendingBytes = 0
      for (
        let offset = 0;
        offset < bytes.byteLength;
        offset += SANDBOX_AGENT_MAX_EVENT_DATA_BYTES
      ) {
        if (!charge(SANDBOX_AGENT_OUTPUT_EVENT_OVERHEAD_BYTES)) return
        const data = decoder.decode(
          bytes.subarray(offset, offset + SANDBOX_AGENT_MAX_EVENT_DATA_BYTES),
          { stream: true }
        )
        if (data) record.emit({ type, data })
      }
    }
    stream?.on('data', (chunk: Buffer) => {
      if (!charge(chunk.byteLength)) return
      pending.push(chunk)
      pendingBytes += chunk.byteLength
      if (pendingBytes >= SANDBOX_AGENT_MAX_EVENT_DATA_BYTES) flush()
      else timer ??= setTimeout(flush, OUTPUT_FLUSH_MS)
    })
    stream?.on('end', () => {
      flush()
      const tail = decoder.decode()
      if (tail && !outputLimitExceeded) record.emit({ type, data: tail })
    })
    return flush
  }
  const flushStdout = forward(child.stdout, 'stdout')
  const flushStderr = forward(child.stderr, 'stderr')

  const finish = async () => {
    if (record.finished || !exit) return
    await reaped
    if (record.finished) return
    flushStdout()
    flushStderr()
    clearTimeout(timeoutTimer)
    clearTimeout(drainTimer)
    const signalNumber = exit.signal ? constants.signals[exit.signal] : undefined
    const exitCode = timedOut
      ? TIMEOUT_EXIT_CODE
      : (exit.code ?? (signalNumber !== undefined ? 128 + signalNumber : 1))
    record.emit({
      type: 'exit',
      exitCode,
      ...(timedOut ? { timedOut: true } : {}),
      ...(outputLimitExceeded ? { outputLimitExceeded: true } : {}),
    })
  }

  child.on('exit', (code, signal) => {
    exit = { code, signal }
    // Exited in time: the descendant sweep and pipe drain must not turn it into a timeout.
    clearTimeout(timeoutTimer)
    if (record.reapDescendants) {
      killGroup(pid, 'SIGKILL')
      // The exit is reported once the descendants are gone.
      reaped = reapSessionDescendants(pid, record.key, asUser)
    }
    drainTimer = setTimeout(() => {
      child.stdout?.destroy()
      child.stderr?.destroy()
      void finish()
    }, PIPE_DRAIN_GRACE_MS)
  })
  child.on('close', () => void finish())
}
