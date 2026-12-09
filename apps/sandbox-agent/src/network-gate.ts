import type { Server } from 'node:net'
import { createLogger } from '@sim/logger'
import {
  createNetworkGateServer,
  exchangeOnce,
  listenNetworkGate,
  listenOnEveryAddress,
  type NetworkGateRequest,
  networkGateProof,
  SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS,
} from '@sim/sandbox-agent-protocol'

const logger = createLogger('SandboxNetworkGate')

/**
 * The latch that keeps a new sandbox from running anything until Sim has seen its NetworkPolicy
 * enforced. It lives here rather than in Sim so that no Sim replica can skip it. While closed it
 * answers probes on its own port, which closes for good when the gate opens.
 */
export class NetworkGate {
  private constructor(private listener: Server | null) {}

  /** Closed and listening when `port` is set; otherwise already open. */
  static async start(
    port: number | undefined,
    tokenSha256: Buffer,
    host?: string
  ): Promise<NetworkGate> {
    if (port === undefined) return new NetworkGate(null)
    const digest = tokenSha256.toString('hex')
    const listen = async (address: string) => {
      const server = createNetworkGateServer((nonce) => networkGateProof(digest, nonce))
      await listenNetworkGate(server, port, address)
      return server
    }
    return new NetworkGate(await (host ? listen(host) : listenOnEveryAddress(listen)))
  }

  get isOpen(): boolean {
    return this.listener === null
  }

  async handle({ dial, open }: NetworkGateRequest): Promise<{ open: boolean }> {
    if (dial && !this.isOpen) {
      await Promise.all(
        dial.targets.map((target) =>
          exchangeOnce(target, `${dial.nonce}\n`, {
            timeoutMs: SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS,
          })
        )
      )
    }
    if (open && this.listener) {
      this.listener.close()
      this.listener = null
      logger.info('Sandbox network gate opened')
    }
    return { open: this.isOpen }
  }
}
