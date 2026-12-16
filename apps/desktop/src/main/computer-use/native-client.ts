import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { ComputerUseError } from '@sim/desktop-bridge'
import {
  ComputerUseNativeReplySchema,
  type ComputerUseResult,
} from '@sim/desktop-bridge/computer-use'
import { generateId } from '@sim/utils/id'

// ComputerUse.swift bounds each request line independently of the decoded argument schema.
const MAX_REQUEST_BYTES = 128 * 1024
const MAX_FRAME_BYTES = 16 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 30_000

interface PendingRequest {
  resolve: (result: ComputerUseResult) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface ComputerUseNativeClient {
  request(method: string, params: Record<string, unknown>): Promise<ComputerUseResult>
  stop(): void
  /**
   * Stops the helper when no request is in flight, so the next request starts a fresh one, and
   * reports whether it did. macOS caches some permission checks per process, so a running helper
   * only sees a new grant after it restarts. A restart drops the helper's snapshots.
   */
  restartIfIdle(): boolean
}

/** A private stdio channel avoids an unauthenticated local control port. */
export class NativeComputerUseClient implements ComputerUseNativeClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, PendingRequest>()
  private buffer = Buffer.alloc(0)
  private stopping: Promise<void> = Promise.resolve()
  private generation = 0
  private requestsInFlight = 0

  constructor(
    private readonly executable: string,
    private readonly onReset: () => void
  ) {}

  async request(method: string, params: Record<string, unknown>): Promise<ComputerUseResult> {
    this.requestsInFlight += 1
    try {
      return await this.send(method, params)
    } finally {
      this.requestsInFlight -= 1
    }
  }

  stop(): void {
    this.stopWithError(new Error('Computer Use stopped. Observe the app again before continuing.'))
  }

  restartIfIdle(): boolean {
    if (this.requestsInFlight > 0) return false
    if (this.child) this.stopWithError(new Error('Computer Use helper restarted.'))
    return true
  }

  private async send(method: string, params: Record<string, unknown>): Promise<ComputerUseResult> {
    const generation = this.generation
    await this.stopping
    if (generation !== this.generation) throw new Error('Computer Use stopped.')
    if (this.pending.size >= 16) return Promise.reject(new Error('Computer Use is busy.'))
    const id = generateId()
    const request = JSON.stringify({ id, method, params })
    if (Buffer.byteLength(request, 'utf8') > MAX_REQUEST_BYTES)
      throw new ComputerUseError({
        code: 'invalid_request',
        message: 'Computer Use request exceeds 128 KiB.',
        dispatchState: 'not_started',
      })
    const child = this.start()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stopWithError(new Error('Computer Use timed out; inspect the app before retrying.'))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${request}\n`, (error) => {
        if (error && this.child === child)
          this.stopWithError(new Error('Computer Use helper disconnected.'))
      })
    })
  }

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child
    const child = spawn(this.executable, [], {
      stdio: 'pipe',
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    })
    this.child = child
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      this.buffer = Buffer.concat([this.buffer, chunk])
      let newline = this.buffer.indexOf(10)
      while (newline >= 0) {
        if (newline > MAX_FRAME_BYTES) {
          this.stopWithError(new Error('Computer Use returned an oversized response.'))
          return
        }
        const line = this.buffer.subarray(0, newline).toString('utf8')
        this.buffer = this.buffer.subarray(newline + 1)
        try {
          const reply = ComputerUseNativeReplySchema.parse(JSON.parse(line))
          const pending = this.pending.get(reply.id)
          if (pending) {
            clearTimeout(pending.timer)
            this.pending.delete(reply.id)
            if ('error' in reply) pending.reject(new ComputerUseError(reply.error))
            else pending.resolve(reply.result)
          }
        } catch {
          this.stopWithError(new Error('Computer Use returned an invalid response.'))
          return
        }
        newline = this.buffer.indexOf(10)
      }
      if (this.buffer.length > MAX_FRAME_BYTES)
        this.stopWithError(new Error('Computer Use returned an oversized response.'))
    })
    /** Native diagnostics must never copy app contents into application logs. */
    child.stderr.resume()
    child.stdin.on('error', () => {
      if (this.child === child) this.stopWithError(new Error('Computer Use helper disconnected.'))
    })
    child.on('error', () => {
      if (this.child === child)
        this.stopWithError(new Error('Computer Use helper could not start.'))
    })
    child.on('exit', () => {
      if (this.child === child) this.stopWithError(new Error('Computer Use helper exited.'))
    })
    return child
  }

  private stopWithError(error: Error): void {
    this.generation += 1
    const child = this.child
    this.child = null
    this.buffer = Buffer.alloc(0)
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    this.onReset()
    if (child) {
      this.stopping = new Promise((resolve) => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        const force = setTimeout(() => child.kill('SIGKILL'), 1_000)
        force.unref()
        child.once('exit', () => {
          clearTimeout(force)
          resolve()
        })
        child.once('error', () => {
          clearTimeout(force)
          resolve()
        })
        child.stdin.end()
        child.kill('SIGTERM')
      })
    }
  }
}
