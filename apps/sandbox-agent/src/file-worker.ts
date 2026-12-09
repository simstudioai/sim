import { type ChildProcess, spawn } from 'node:child_process'
import { createLogger } from '@sim/logger'
import {
  type FileStatResponse,
  fileStatResponseSchema,
  type ListFilesResponse,
  listFilesResponseSchema,
  resolveSandboxAgentFilePath,
  type SandboxAgentCliVerification,
  sandboxAgentCliVerificationSchema,
  sandboxAgentErrorBodySchema,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import type { ProcessIdentity } from '@/accounts'
import { reapCommandProcesses } from '@/descendants'
import {
  FileOperationError,
  listDirectory,
  openFileForRead,
  removePath,
  statFile,
  writeFileAtomically,
} from '@/files'
import {
  CreditGate,
  decodeCredit,
  decodeJson,
  encodeCreditFrame,
  encodeFrame,
  encodeJsonFrame,
  FRAME_KIND,
  type Frame,
  FrameDecoder,
  InboundStream,
  pumpData,
} from '@/ipc'
import { AGENT_MODES, selfCommand } from '@/self'
import { type CliVerdict, verifyCli } from '@/verify-cli'

const logger = createLogger('SandboxAgentFileWorker')

const fileCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('stat'), path: z.string() }),
  z.object({ op: z.literal('list'), path: z.string(), depth: z.number().int().positive() }),
  z.object({ op: z.literal('remove'), path: z.string() }),
  z.object({ op: z.literal('read'), path: z.string(), maxBytes: z.number().int().optional() }),
  z.object({ op: z.literal('write'), path: z.string() }),
  z.object({
    op: z.literal('reap'),
    leaderPid: z.number().int().positive(),
    marker: z.string(),
  }),
  z.object({ op: z.literal('verifyCli'), verification: sandboxAgentCliVerificationSchema }),
])

type FileCall = z.infer<typeof fileCallSchema>

const readResultSchema = z.object({ size: z.number().int().nonnegative() })

const verifyResultSchema = z.object({ verdict: z.enum(['verified', 'stale', 'failed']) })

function errorPayload(error: unknown) {
  if (error instanceof FileOperationError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...(error.observedBytes !== undefined ? { observedBytes: error.observedBytes } : {}),
      },
    }
  }
  return { error: { code: 'internal', message: getErrorMessage(error) } }
}

/**
 * The worker side: serves file operations over stdin/stdout until stdin closes. It runs as the
 * sandbox user, so the kernel checks every path component (a symlinked parent pointing at `/etc`
 * is just a directory the user cannot write). It never logs: stdout carries frames.
 */
export async function runFileWorker(): Promise<void> {
  const decoder = new FrameDecoder()
  const send = (frame: Uint8Array) => process.stdout.write(frame)
  const uploads = new Map<number, InboundStream>()
  const downloads = new Map<number, CreditGate>()

  const settle = (id: number, value: unknown): void => {
    send(encodeJsonFrame(FRAME_KIND.result, id, value))
  }
  const fail = (id: number, error: unknown): void => {
    send(encodeJsonFrame(FRAME_KIND.error, id, errorPayload(error)))
  }

  const handle = async (id: number, call: FileCall): Promise<void> => {
    switch (call.op) {
      case 'stat':
        return settle(id, await statFile(call.path))
      case 'list':
        return settle(id, await listDirectory(call.path, call.depth))
      case 'remove':
        await removePath(call.path)
        return settle(id, {})
      case 'reap':
        await reapCommandProcesses(call.leaderPid, call.marker)
        return settle(id, {})
      case 'verifyCli':
        return settle(id, { verdict: await verifyCli(call.verification) })
      case 'read': {
        const { size, body } = await openFileForRead(call.path, call.maxBytes)
        const gate = new CreditGate()
        downloads.set(id, gate)
        settle(id, { size })
        try {
          await pumpData(body, gate, send, id)
        } finally {
          downloads.delete(id)
        }
        return
      }
      case 'write': {
        const inbound = new InboundStream(
          (bytes) => send(encodeCreditFrame(id, bytes)),
          () => {}
        )
        uploads.set(id, inbound)
        try {
          await writeFileAtomically(call.path, inbound.stream)
        } finally {
          uploads.delete(id)
        }
        return settle(id, {})
      }
    }
  }

  const dispatch = (frame: Frame) => {
    switch (frame.kind) {
      case FRAME_KIND.call: {
        const parsed = fileCallSchema.safeParse(decodeJson(frame.payload))
        if (!parsed.success) return fail(frame.id, new Error('Malformed file call'))
        void handle(frame.id, parsed.data).catch((error: unknown) => fail(frame.id, error))
        return
      }
      case FRAME_KIND.data:
        if (!uploads.get(frame.id)?.push(frame.payload)) {
          uploads.get(frame.id)?.fail(new Error('Upload overran its credit'))
        }
        return
      case FRAME_KIND.end:
        uploads.get(frame.id)?.end()
        return
      case FRAME_KIND.credit:
        downloads.get(frame.id)?.grant(decodeCredit(frame.payload))
        return
      case FRAME_KIND.cancel:
        uploads.get(frame.id)?.fail(new Error('Upload cancelled'))
        downloads.get(frame.id)?.close()
        return
    }
  }

  await new Promise<void>((resolve, reject) => {
    process.stdin.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) dispatch(frame)
      } catch (error) {
        reject(error)
      }
    })
    process.stdin.on('end', resolve)
  })
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  /** Present on a read; fed by its `data` frames and closed by its `end`. */
  download?: InboundStream
  /** Set once a read's result has arrived; only then may its stream end. */
  answered?: boolean
  /** Present on a write; gates the upload's `data` frames. */
  upload?: CreditGate
}

/**
 * The daemon side: one long-lived worker process running as `identity`, restarted on demand if
 * it dies. Every reply is validated, since the worker's uid is one sandbox code can also hold.
 * A relative path resolves against the identity's home, as E2B's `envd` resolves it against the
 * user's.
 */
export class FileWorker {
  private child?: ChildProcess
  private nextId = 1
  private readonly pending = new Map<number, PendingCall>()

  constructor(
    private readonly identity: ProcessIdentity,
    private readonly baseEnvironment: Record<string, string>
  ) {}

  async stat(path: string): Promise<FileStatResponse> {
    return fileStatResponseSchema.parse(await this.call({ op: 'stat', path: this.resolve(path) }))
  }

  async list(path: string, depth: number): Promise<ListFilesResponse> {
    return listFilesResponseSchema.parse(
      await this.call({ op: 'list', path: this.resolve(path), depth })
    )
  }

  async remove(path: string): Promise<void> {
    await this.call({ op: 'remove', path: this.resolve(path) })
  }

  /** Runs a command's descendant sweep as the sandbox user (see {@link reapCommandProcesses}). */
  async reap(leaderPid: number, marker: string): Promise<void> {
    await this.call({ op: 'reap', leaderPid, marker })
  }

  /** Runs a launch's CLI check as the sandbox user (see {@link verifyCli}). */
  async verifyCli(verification: SandboxAgentCliVerification): Promise<CliVerdict> {
    return verifyResultSchema.parse(await this.call({ op: 'verifyCli', verification })).verdict
  }

  private resolve(path: string): string {
    return resolveSandboxAgentFilePath(path, this.identity.home)
  }

  async read(
    path: string,
    maxBytes: number | undefined
  ): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
    const id = this.nextId++
    const download = new InboundStream(
      (bytes) => this.send(encodeCreditFrame(id, bytes)),
      () => {
        this.pending.delete(id)
        this.send(encodeFrame(FRAME_KIND.cancel, id))
      }
    )
    const result = readResultSchema.safeParse(
      await this.call(
        { op: 'read', path: this.resolve(path), ...(maxBytes !== undefined ? { maxBytes } : {}) },
        id,
        { download }
      )
    )
    if (!result.success) {
      // Cancelling unregisters the read and tells the worker to stop streaming it.
      await download.stream.cancel()
      throw new FileOperationError('internal', 'The file worker sent an invalid read result')
    }
    return { size: result.data.size, body: download.stream }
  }

  async write(path: string, body: ReadableStream<Uint8Array> | null): Promise<void> {
    const id = this.nextId++
    const upload = new CreditGate()
    const settled = this.call({ op: 'write', path: this.resolve(path) }, id, { upload })
    const source = body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() })
    const pumped = pumpData(source, upload, (frame) => this.send(frame), id).catch(
      (error: unknown) => {
        this.send(encodeFrame(FRAME_KIND.cancel, id))
        throw error
      }
    )
    const [, sent] = await Promise.all([settled, pumped])
    if (!sent) throw new FileOperationError('internal', 'Upload was refused mid-stream')
  }

  private call(
    call: FileCall,
    id = this.nextId++,
    streams: Pick<PendingCall, 'download' | 'upload'> = {}
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, ...streams })
      this.send(encodeJsonFrame(FRAME_KIND.call, id, call))
    })
  }

  private send(frame: Uint8Array): void {
    this.ensureStarted().stdin?.write(frame)
  }

  private ensureStarted(): ChildProcess {
    if (this.child) return this.child
    const { file, args } = selfCommand()
    const child = spawn(file, [...args, AGENT_MODES.fileWorker], {
      cwd: this.identity.home,
      env: { ...this.baseEnvironment, HOME: this.identity.home },
      stdio: ['pipe', 'pipe', 'inherit'],
      ...(this.identity.uid !== undefined
        ? { uid: this.identity.uid, gid: this.identity.gid }
        : {}),
    })
    this.child = child
    // Per child: output an exited worker still had buffered must never reach its replacement.
    const decoder = new FrameDecoder()
    child.stdin?.on('error', () => {})
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      try {
        for (const frame of decoder.push(chunk)) this.receive(frame)
      } catch (error) {
        logger.error('File worker sent a malformed frame; restarting it', {
          error: getErrorMessage(error),
        })
        child.kill('SIGKILL')
      }
    })
    const settleAll = () => {
      if (this.child !== child) return
      this.child = undefined
      const failure = new FileOperationError('internal', 'The file worker exited')
      for (const pending of this.pending.values()) {
        pending.reject(failure)
        pending.download?.fail(failure)
        pending.upload?.close()
      }
      this.pending.clear()
    }
    child.on('exit', settleAll)
    // A worker that could not be spawned emits `error` and never `exit`.
    child.on('error', (error) => {
      logger.error('File worker failed', { error: getErrorMessage(error) })
      child.kill('SIGKILL')
      settleAll()
    })
    return child
  }

  private receive(frame: Frame): void {
    const pending = this.pending.get(frame.id)
    if (!pending) return
    switch (frame.kind) {
      case FRAME_KIND.result: {
        // Decoded before the call is unregistered: a malformed reply restarts the worker, whose
        // exit must still find this call to reject it.
        const value = decodeJson(frame.payload)
        if (pending.download) pending.answered = true
        else this.pending.delete(frame.id)
        pending.resolve(value)
        return
      }
      case FRAME_KIND.error: {
        const parsed = sandboxAgentErrorBodySchema.safeParse(decodeJson(frame.payload))
        this.pending.delete(frame.id)
        const failure = parsed.success
          ? new FileOperationError(
              parsed.data.error.code,
              parsed.data.error.message,
              parsed.data.error.observedBytes
            )
          : new FileOperationError('internal', 'The file worker failed')
        pending.reject(failure)
        pending.download?.fail(failure)
        pending.upload?.close()
        return
      }
      case FRAME_KIND.data:
        if (!pending.download?.push(frame.payload)) {
          throw new Error('File worker overran its credit')
        }
        return
      case FRAME_KIND.end:
        // Only an answered read has a stream to end. Thrown, not dropped: the worker restart
        // that follows rejects the call, which would otherwise never settle.
        if (!pending.download || !pending.answered) {
          throw new Error('File worker ended a stream it had not opened')
        }
        this.pending.delete(frame.id)
        pending.download.end()
        return
      case FRAME_KIND.credit:
        pending.upload?.grant(decodeCredit(frame.payload))
        return
      default:
        throw new Error('Unexpected frame from the file worker')
    }
  }
}
