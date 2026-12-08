import { randomBytes } from 'node:crypto'
import type { Server } from 'node:net'
import {
  createNetworkGateServer,
  listenNetworkGate,
  listenOnEveryAddress,
  SANDBOX_NETWORK_GATE_PORT,
} from '@sim/sandbox-agent-protocol'

interface GateListenerState {
  listening: Promise<Server> | null
  /** How often each live nonce has arrived. */
  arrivals: Map<string, number>
}

/** On `globalThis`, because Next bundles a module once per entry and the port binds only once. */
const g = globalThis as typeof globalThis & { _sandboxGateListener?: GateListenerState }

function state(): GateListenerState {
  g._sandboxGateListener ??= { listening: null, arrivals: new Map() }
  return g._sandboxGateListener
}

/**
 * Listens on the network gate port, once per process. A failed bind is not kept, so the next call
 * tries again. Also called at boot: the port is in the ephemeral range, so an outbound connection
 * opened before the first sandbox could otherwise be holding it.
 */
export async function startGateListener(): Promise<void> {
  const shared = state()
  shared.listening ??= listenOnEveryAddress(async (host) => {
    const server = createNetworkGateServer((nonce) => {
      const arrived = shared.arrivals.get(nonce)
      if (arrived !== undefined) shared.arrivals.set(nonce, arrived + 1)
      return ''
    })
    await listenNetworkGate(server, SANDBOX_NETWORK_GATE_PORT, host)
    server.on('error', () => {})
    server.unref()
    return server
  })
  const { listening } = shared
  try {
    await listening
  } catch (error) {
    if (shared.listening === listening) shared.listening = null
    throw error
  }
}

/** A nonce this process listens for, until released. */
export interface AwaitedNonce {
  nonce: string
  /** Port the sandbox should send the nonce to. */
  port: number
  arrivals(): number
  release(): void
}

/** Starts listening for a fresh nonce. Rejects when the gate port cannot be bound. */
export async function awaitNonce(): Promise<AwaitedNonce> {
  await startGateListener()
  const { arrivals } = state()
  const nonce = randomBytes(16).toString('hex')
  arrivals.set(nonce, 0)
  return {
    nonce,
    port: SANDBOX_NETWORK_GATE_PORT,
    arrivals: () => arrivals.get(nonce) ?? 0,
    release: () => arrivals.delete(nonce),
  }
}
