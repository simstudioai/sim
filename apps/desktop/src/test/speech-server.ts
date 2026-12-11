import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

/** As ElevenLabs does: it hears sound a second at a time, once it has two, and answers each. */
const SECOND_SAMPLES = 16_000
const FIRST_SAMPLES = 2 * SECOND_SAMPLES
/** How long it stays connected to someone who sends nothing. */
const IDLE_MS = 15_000

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/** One connection, and the sound that came over it, as its PCM16 samples. */
export interface SpeechServerSession {
  samples: number[]
  closed: boolean
  send(message: Record<string, unknown>): void
  /** Cuts the connection, as a network does. */
  drop(): void
}

/**
 * A speech-to-text provider on this machine, over real sockets, so what the recorder sends meets
 * the buffers and the backpressure a real one has. It reads `bytesPerSecond` at most.
 */
export class SpeechServer {
  readonly sessions: SpeechServerSession[] = []
  bytesPerSecond = Number.POSITIVE_INFINITY
  /** Whatever it is sent goes nowhere, though the connection stays open. */
  gone = false
  private readonly sockets = new Set<Duplex>()

  private constructor(private readonly server: Server) {}

  static async listen(): Promise<SpeechServer> {
    const server = createServer()
    const speech = new SpeechServer(server)
    server.on('upgrade', (request, socket) => speech.accept(request.headers, socket))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return speech
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo
    return `ws://127.0.0.1:${port}/?keepalive_interval_ms=1000`
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    await new Promise((resolve) => this.server.close(resolve))
  }

  private accept(headers: NodeJS.Dict<string | string[]>, socket: Duplex): void {
    this.sockets.add(socket)
    const accept = createHash('sha1')
      .update(`${headers['sec-websocket-key']}${WEBSOCKET_GUID}`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    const session: SpeechServerSession = {
      samples: [],
      closed: false,
      send: (message) => socket.write(textFrame(JSON.stringify(message))),
      drop: () => socket.destroy(),
    }
    this.sessions.push(session)
    socket.on('close', () => {
      session.closed = true
      this.sockets.delete(socket)
    })
    socket.on('error', () => {})

    const idle = setTimeout(() => socket.end(), IDLE_MS)
    socket.on('close', () => clearTimeout(idle))
    let buffered = Buffer.alloc(0)
    const startedAt = performance.now()
    let bytesRead = 0
    socket.on('data', (data: Buffer) => {
      if (this.gone) return
      idle.refresh()
      buffered = Buffer.concat([buffered, data])
      for (let frame = readFrame(buffered); frame; frame = readFrame(buffered)) {
        buffered = buffered.subarray(frame.length)
        if (frame.opcode === 1) hear(session, frame.payload.toString('utf8'))
        if (frame.opcode === 8) socket.end()
      }
      bytesRead += data.length
      const aheadMs = (bytesRead / this.bytesPerSecond) * 1_000 - (performance.now() - startedAt)
      if (aheadMs > 0) {
        socket.pause()
        setTimeout(() => socket.resume(), aheadMs).unref()
      }
    })
    session.send({ message_type: 'session_started' })
  }
}

function hear(session: SpeechServerSession, text: string): void {
  const { audio_base_64: audio, commit } = JSON.parse(text)
  const bytes = Buffer.from(audio, 'base64')
  const seconds = () => Math.floor(session.samples.length / SECOND_SAMPLES)
  const before = seconds()
  for (let i = 0; i < bytes.length; i += 2) session.samples.push(bytes.readInt16LE(i))
  if (seconds() > before && session.samples.length >= FIRST_SAMPLES) {
    session.send({ message_type: 'partial_transcript', text: '' })
  }
  if (commit) session.send({ message_type: 'committed_transcript', text: '' })
}

function textFrame(text: string): Buffer {
  const payload = Buffer.from(text)
  const header =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff])
  return Buffer.concat([header, payload])
}

function readFrame(data: Buffer): { opcode: number; payload: Buffer; length: number } | null {
  if (data.length < 2) return null
  const size = data[1] & 0x7f
  const maskAt = size === 126 ? 4 : size === 127 ? 10 : 2
  if (data.length < maskAt + 4) return null
  const bodyLength =
    size === 126 ? data.readUInt16BE(2) : size === 127 ? Number(data.readBigUInt64BE(2)) : size
  const bodyAt = maskAt + 4
  if (data.length < bodyAt + bodyLength) return null
  const mask = data.subarray(maskAt, bodyAt)
  const payload = Buffer.from(data.subarray(bodyAt, bodyAt + bodyLength))
  for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4]
  return { opcode: data[0] & 0x0f, payload, length: bodyAt + bodyLength }
}
