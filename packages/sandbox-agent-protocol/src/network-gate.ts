import { createHmac } from 'node:crypto'
import { connect, createServer, type Server, type Socket } from 'node:net'

/** One probe's nonce: 128 random bits in hex. */
export const SANDBOX_NETWORK_GATE_NONCE = /^[0-9a-f]{32}$/

/** A nonce and its newline; a longer line is not a probe. */
const MAX_LINE_BYTES = 33
/** Longest a connection to a gate listener lives, whatever it sends. */
const CONNECTION_LIFETIME_MS = 2_000
const MAX_CONNECTIONS = 128

/**
 * What the agent's gate listener answers a nonce with, keyed by the pod's token digest, so a proxy
 * that accepts the connection in the agent's place cannot produce it.
 */
export function networkGateProof(tokenSha256Hex: string, nonce: string): string {
  return createHmac('sha256', tokenSha256Hex).update(nonce).digest('hex')
}

/**
 * A listener for gate probes, for peers that may be hostile: it reads one short line, passes a
 * well-formed nonce to `onNonce`, sends back what that returns, and closes. At the connection cap
 * the oldest connection is dropped rather than the newest refused, so holding connections open
 * cannot hide a real probe and make an open network look blocked.
 */
export function createNetworkGateServer(onNonce: (nonce: string) => string): Server {
  const connections = new Set<Socket>()
  const server = createServer((socket) => {
    const [oldest] = connections
    if (oldest && connections.size >= MAX_CONNECTIONS) {
      connections.delete(oldest)
      oldest.destroy()
    }
    connections.add(socket)
    const lifetime = setTimeout(() => socket.destroy(), CONNECTION_LIFETIME_MS)
    lifetime.unref()
    let line = ''
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clearTimeout(lifetime)
      connections.delete(socket)
    })
    socket.on('data', (chunk) => {
      line += chunk.toString('latin1', 0, MAX_LINE_BYTES)
      const end = line.indexOf('\n')
      if (end === -1 && line.length < MAX_LINE_BYTES) return
      socket.removeAllListeners('data')
      const nonce = line.slice(0, Math.max(end, 0))
      if (SANDBOX_NETWORK_GATE_NONCE.test(nonce)) socket.end(onNonce(nonce))
      else socket.destroy()
    })
  })
  return server
}

/**
 * Runs `listen` on every IPv6 and IPv4 address, or on IPv4 alone where the kernel has no IPv6. A
 * port already in use is never retried on IPv4: half the addresses would go unserved.
 */
export async function listenOnEveryAddress<T>(
  listen: (host: string) => T | Promise<T>
): Promise<T> {
  try {
    return await listen('::')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') throw error
    return listen('0.0.0.0')
  }
}

/** Resolves once `server` listens, or rejects with why it cannot. */
export function listenNetworkGate(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ port, host }, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/** What came back from {@link exchangeOnce}, and the address this end dialed from. */
export interface SocketExchange {
  reply: string
  localAddress?: string
}

/**
 * Opens a new TCP connection, sends `payload`, and collects the reply until the peer closes, the
 * time runs out, or `signal` aborts. Never rejects: a connection that fails has an empty reply.
 * A raw socket, so it is never pooled or sent through an HTTP proxy.
 */
export function exchangeOnce(
  target: { host: string; port: number },
  payload: string,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<SocketExchange> {
  return new Promise((resolve) => {
    const result: SocketExchange = { reply: '' }
    if (options.signal?.aborted) return resolve(result)
    const socket = connect(target)
    const finish = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', finish)
      socket.destroy()
      resolve(result)
    }
    const timer = setTimeout(finish, options.timeoutMs)
    options.signal?.addEventListener('abort', finish, { once: true })
    socket.on('connect', () => {
      result.localAddress = socket.localAddress
      socket.write(payload)
    })
    socket.on('data', (chunk) => {
      result.reply += chunk.toString('latin1')
      if (result.reply.length > 4096) finish()
    })
    socket.on('error', finish)
    socket.on('end', finish)
    socket.on('close', finish)
  })
}
