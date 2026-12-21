/**
 * A Mac recording meetings: the desktop app's own recorder in a process of its own, talking to
 * Sim's own route handlers over HTTP. Hours pass only as they are told to, on both sides at once.
 */
import { type ChildProcess, execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateId } from '@sim/utils/id'
import { NextRequest } from 'next/server'
import { vi } from 'vitest'
import type { MeetingConflict, TranscriptLine } from '@/lib/api/contracts/meetings'
import { endAbandonedRecordings } from '@/lib/meetings/recording'

const DESKTOP = path.resolve(import.meta.dirname, '../../../desktop')
const STEP_MS = 5_000
const SWEEP_MS = 60_000

/** Answers a request the way Next would, given who is asking. */
export type RouteHandler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

export interface Route {
  method: string
  /** A path pattern, whose named groups are the route's params. */
  path: RegExp
  handler: RouteHandler
}

/** What happens to a request on its way: nothing, or it never arrives, or its answer never does. */
type Fate = 'passes' | 'never_arrives' | 'loses_its_answer'

export interface RequestSeen {
  action: string
  status: number
  body: unknown
}

/** The recorder's own account of what it is recording. */
interface MacRecording {
  meetingId: string
  phase: 'recording' | 'paused' | 'saving' | 'stopped'
  elapsedMs: number
  capture: number
  connection: 'online' | 'reconnecting'
  unsentLines: number
  notice: string | null
  resumableUntil: string | null
}

type ActionResult =
  { ok: true } | { ok: false; reason: string; activeMeeting?: MeetingConflict['activeMeeting'] }

/** A line as it was said, to compare with what Sim has of it. */
export type Spoken = Pick<TranscriptLine, 'text' | 'track' | 'kind' | 'startMs' | 'endMs'> & {
  speaker: string | null
}

let hostDir: string | null = null

/** Builds the recorder once for the whole file. */
export function buildRecorder(): void {
  hostDir = mkdtempSync(path.join(tmpdir(), 'sim-recorder-'))
  execFileSync('bun', [path.join(DESKTOP, 'e2e/recorder-host/build.ts'), hostPath()], {
    cwd: DESKTOP,
    stdio: ['ignore', 'inherit', 'inherit'],
  })
}

export function removeRecorder(): void {
  if (hostDir) rmSync(hostDir, { recursive: true, force: true })
}

function hostPath(): string {
  if (!hostDir) throw new Error('Build the recorder first')
  return path.join(hostDir, 'host.cjs')
}

const macs = new Set<Mac>()
let nowMs = 0
let sweptAt = 0

/** Starts a test's clock, on Sim's side. */
export function startClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  nowMs = Date.now()
  sweptAt = nowMs
}

/** Lets time pass for Sim, which looks for abandoned recordings every minute, and every Mac. */
export async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= STEP_MS) {
    const step = Math.min(left, STEP_MS)
    nowMs += step
    vi.setSystemTime(nowMs)
    await Promise.all([...macs].map((mac) => mac.pass(step)))
    if (nowMs - sweptAt < SWEEP_MS) continue
    sweptAt = nowMs
    await endAbandonedRecordings()
  }
}

/** Ends every Mac a test started. */
export async function removeMacs(): Promise<void> {
  for (const mac of [...macs]) await mac.remove()
  vi.useRealTimers()
}

interface MacOptions {
  routes: readonly Route[]
  organizationId: string
  cookie: string
  /** Runs a handler as the request's own. */
  within: (headers: Headers, run: () => Promise<Response>) => Promise<Response>
  /** How far this Mac's clock is from the right time. */
  clockOffMs?: number
}

export class Mac {
  /** Decides what happens to each request this Mac makes. */
  fate: (action: string) => Fate = () => 'passes'
  /** Called once Sim has dealt with a request, and before this Mac can hear of it. */
  beforeAnswer: ((action: string) => void) | null = null
  readonly seen: RequestSeen[] = []
  /** Everything said to it, in order. */
  readonly spoken: Spoken[] = []

  private readonly userDataPath = mkdtempSync(path.join(tmpdir(), 'sim-mac-'))
  /** Requests Sim is still dealing with, as it goes on doing when the Mac that sent them dies. */
  private readonly answering = new Set<Promise<void>>()
  private child: ChildProcess | null = null
  private server: Server | null = null
  private nextId = 0

  private constructor(private readonly options: MacOptions) {
    macs.add(this)
  }

  static async start(options: MacOptions): Promise<Mac> {
    const mac = new Mac(options)
    mac.server = createServer((request, response) => {
      const answering: Promise<void> = mac
        .answer(request, response)
        .catch((error: unknown) => {
          response.writeHead(599).end(String(error))
        })
        .finally(() => mac.answering.delete(answering))
      mac.answering.add(answering)
    })
    mac.server.listen(0, '127.0.0.1')
    await once(mac.server, 'listening')
    await mac.launch()
    return mac
  }

  /** Opens the app as whoever's cookie it is, with whatever its last run left on the disk. */
  async launch(cookie = this.options.cookie): Promise<void> {
    if (!this.server) throw new Error('the fake Sim server is not running')
    const { port } = this.server.address() as AddressInfo
    // Not the test runner's own flags, which a plain process does not take.
    this.child = fork(hostPath(), { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    this.child.setMaxListeners(0)
    await this.run('open', {
      origin: `http://127.0.0.1:${port}`,
      cookie,
      userDataPath: this.userDataPath,
      nowMs: nowMs + (this.options.clockOffMs ?? 0),
    })
    await this.run('settle')
    await this.pass(1)
  }

  /** The process dies, at once and without a word. */
  async kill(): Promise<void> {
    const { child } = this
    this.child = null
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGKILL')
    await once(child, 'exit')
  }

  async remove(): Promise<void> {
    macs.delete(this)
    await this.kill()
    this.server?.closeAllConnections()
    this.server?.close()
    rmSync(this.userDataPath, { recursive: true, force: true })
  }

  async pass(ms: number): Promise<void> {
    if (this.child) await this.run('advance', ms)
    await Promise.all(this.answering)
  }

  record(takeover = false): Promise<ActionResult> {
    return this.run('record', this.options.organizationId, takeover)
  }

  pause = () => this.run('pause')
  resume = (): Promise<ActionResult> => this.run('resume')
  stop = () => this.run('stop')
  isListening = (): Promise<boolean> => this.run('isListening')
  recording = (): Promise<MacRecording | null> => this.run('recording')
  openSpeechSession = (
    track: 'me' | 'others'
  ): Promise<{ url?: string; retryAfterMs?: number | null }> => this.run('openSpeechSession', track)

  /** Something is said. `speaker` is who speech-to-text then says it was. */
  async say(
    text: string,
    {
      track = 'me',
      speaker,
    }: { track?: 'me' | 'others'; speaker?: { name: string; is: string } } = {}
  ): Promise<void> {
    const recording = await this.recording()
    if (!recording) throw new Error('Nothing is being recorded')
    const startMs = recording.elapsedMs
    const line = { track, kind: 'speech' as const, text, startMs, endMs: startMs + 800 }
    const ref = `${track}:session:${this.spoken.length}`
    await this.run('hear', { type: 'line', line: { ...line, ref } })
    if (speaker) {
      const session = `${track}:session`
      await this.run('hear', { type: 'speaker', ref, session, speaker: speaker.name })
    }
    this.spoken.push({ ...line, speaker: speaker?.is ?? null })
  }

  /** Speech-to-text finds that two people it told apart are one. */
  merge = (track: 'me' | 'others', from: string, to: string) =>
    this.run('hear', { type: 'speakers-merged', session: `${track}:session`, from, to })

  private run<Result>(command: string, ...args: unknown[]): Promise<Result> {
    const { child } = this
    if (!child) return Promise.reject(new Error('The app is not open'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const done = () => {
        child.off('message', onMessage)
        child.off('exit', onExit)
      }
      const onExit = () => {
        done()
        reject(new Error('The app died'))
      }
      const onMessage = (message: { id: number; result: Result; error?: string }) => {
        if (message.id !== id) return
        done()
        if (message.error) reject(new Error(message.error))
        else resolve(message.result)
      }
      child.on('message', onMessage)
      child.on('exit', onExit)
      child.send({ id, command, args })
    })
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method = 'GET', url = '/' } = request
    const { pathname } = new URL(url, 'http://localhost:3000')
    const action = pathname.split('/').at(-1) ?? ''
    const fate = this.fate(action)
    if (fate === 'never_arrives') {
      request.socket.destroy()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const route = this.options.routes.find(
      (candidate) => candidate.method === method && candidate.path.test(pathname)
    )
    if (!route) {
      response.writeHead(404).end()
      return
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value)
    }
    const params = { ...route.path.exec(pathname)?.groups }
    const answer = await this.options.within(headers, () =>
      route.handler(
        new NextRequest(new URL(url, 'http://localhost:3000'), {
          method,
          headers,
          ...(body ? { body } : {}),
        }),
        { params: Promise.resolve(params) }
      )
    )
    const text = await answer.text()
    this.seen.push({ action, status: answer.status, body: body ? JSON.parse(body) : null })
    this.beforeAnswer?.(action)
    if (fate === 'loses_its_answer') {
      request.socket.destroy()
      return
    }
    // Node's own would be the real time, which is not the test's.
    response.setHeader('date', new Date().toUTCString())
    response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(text)
  }
}

/** A password nobody has, for people who sign in. */
export const PASSWORD = `${generateId()}-Aa1!`
