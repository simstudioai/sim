import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { resolveAccounts } from '@/accounts'
import { readAgentConfig } from '@/config'
import { FileWorker, runFileWorker } from '@/file-worker'
import { installSelf } from '@/install'
import { Lifetime } from '@/lifetime'
import { ProcessTable } from '@/processes'
import { AGENT_MODE_ENV, AGENT_MODES } from '@/self'
import { SANDBOX_AGENT_VERSION, startAgentServer } from '@/server'
import { runCliVerifier } from '@/verify-cli'

const logger = createLogger('SandboxAgent')

/** How long a stopping agent waits for clients to read the final exit events. */
const SHUTDOWN_FLUSH_MS = 1_000

async function serve(): Promise<void> {
  const config = readAgentConfig(process.env)
  const accounts = resolveAccounts()
  const userFiles = new FileWorker(accounts.identityFor('user'), config.baseEnvironment)
  const processes = new ProcessTable(accounts, config.baseEnvironment, (leaderPid, marker) =>
    userFiles.reap(leaderPid, marker)
  )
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
  const server = startAgentServer({
    tokenSha256: config.tokenSha256,
    host: config.host,
    port: config.port,
    userFiles,
    processes,
    lifetime,
  })
  if (process.pid === 1) {
    // With `shareProcessNamespace: true` the pod's pause container is PID 1 and reaps orphans;
    // the agent cannot, so as PID 1 every exited grandchild stays a zombie.
    logger.warn('Sandbox agent is PID 1; orphaned processes will not be reaped')
  }
  logger.info('Sandbox agent listening', {
    host: config.host,
    port: server.port,
    version: SANDBOX_AGENT_VERSION,
    privileged: accounts.privileged,
    expiresAtMs: lifetime.expiresAtMs,
  })
}

async function verify(): Promise<void> {
  const input = await new Response(Bun.stdin.stream()).text()
  process.exit(await runCliVerifier(input))
}

async function install(): Promise<void> {
  const destination = process.argv[3]
  if (!destination) throw new Error('Usage: sim-sandbox-agent install <destination>')
  await installSelf(destination)
  logger.info('Installed sandbox agent', { destination })
}

const helperMode = process.env[AGENT_MODE_ENV]
const mode =
  helperMode === AGENT_MODES.verifyCli
    ? verify
    : helperMode === AGENT_MODES.fileWorker
      ? runFileWorker
      : process.argv[2] === 'install'
        ? install
        : serve
mode().catch((error: unknown) => {
  logger.error('Sandbox agent failed', { error: getErrorMessage(error) })
  process.exit(1)
})
