import { createLogger } from '@sim/logger'
import { listenOnEveryAddress } from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { resolveAccounts } from '@/accounts'
import { readAgentConfig } from '@/config'
import { FileWorker, runFileWorker } from '@/file-worker'
import { installSelf } from '@/install'
import { Lifetime } from '@/lifetime'
import { NetworkGate } from '@/network-gate'
import { ProcessTable } from '@/processes'
import { AGENT_MODES } from '@/self'
import { SANDBOX_AGENT_VERSION, startAgentServer } from '@/server'

const logger = createLogger('SandboxAgent')

/** How long a stopping agent waits for clients to read the final exit events. */
const SHUTDOWN_FLUSH_MS = 1_000

async function serve(): Promise<void> {
  const config = readAgentConfig(process.env)
  const accounts = resolveAccounts(config.userDirectories)
  const fileWorker = new FileWorker(accounts.identityFor('user'), config.baseEnvironment)
  const processes = new ProcessTable(accounts, config.baseEnvironment, fileWorker)
  let stopping = false
  const shutdown = (reason: string) => {
    if (stopping) return
    stopping = true
    logger.info('Sandbox agent stopping every process', { reason })
    processes.expireAll()
    // Attached streams get a moment to carry the final exit events before the agent is gone.
    setTimeout(() => process.exit(0), SHUTDOWN_FLUSH_MS)
  }
  const lifetime = new Lifetime(config.expiresAtMs, () => shutdown('lifetime ended'))
  // As a container's PID 1 the agent gets no default signal handling, so a pod deletion's
  // SIGTERM would otherwise wait out the whole grace period.
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
  // Listening before the agent answers at all, so a refused probe is never just a late listener.
  const networkGate = await NetworkGate.start(
    config.networkGatePort,
    config.tokenSha256,
    config.host
  )
  const listen = (host: string) =>
    startAgentServer({
      tokenSha256: config.tokenSha256,
      host,
      port: config.port,
      files: fileWorker,
      processes,
      lifetime,
      networkGate,
    })
  const server = config.host ? listen(config.host) : await listenOnEveryAddress(listen)
  if (process.pid === 1) {
    // With `shareProcessNamespace: true` the pod's pause container is PID 1 and reaps orphans;
    // the agent cannot, so as PID 1 every exited grandchild stays a zombie.
    logger.warn('Sandbox agent is PID 1; orphaned processes will not be reaped')
  }
  logger.info('Sandbox agent listening', {
    host: server.hostname,
    port: server.port,
    networkGate: networkGate.isOpen ? 'open' : 'closed',
    version: SANDBOX_AGENT_VERSION,
    privileged: accounts.privileged,
    expiresAtMs: lifetime.expiresAtMs,
  })
}

async function install(): Promise<void> {
  const destination = process.argv[3]
  if (!destination) throw new Error('Usage: sim-sandbox-agent install <destination>')
  await installSelf(destination)
  logger.info('Installed sandbox agent', { destination })
}

const mode =
  process.argv[2] === AGENT_MODES.fileWorker
    ? runFileWorker
    : process.argv[2] === 'install'
      ? install
      : serve
mode().catch((error: unknown) => {
  logger.error('Sandbox agent failed', { error: getErrorMessage(error) })
  process.exit(1)
})
