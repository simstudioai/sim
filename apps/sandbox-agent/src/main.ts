import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { resolveAccounts } from '@/accounts'
import { readAgentConfig } from '@/config'
import { installSelf } from '@/install'
import { Lifetime } from '@/lifetime'
import { ProcessTable } from '@/processes'
import { SANDBOX_AGENT_VERSION, startAgentServer } from '@/server'
import { runCliVerifier, VERIFY_CLI_MODE, VERIFY_CLI_MODE_ENV } from '@/verify-cli'

const logger = createLogger('SandboxAgent')

async function serve(): Promise<void> {
  const config = readAgentConfig(process.env)
  const accounts = resolveAccounts()
  const processes = new ProcessTable(accounts, config.baseEnvironment)
  const shutdown = (reason: string) => {
    logger.info('Sandbox agent stopping every process', { reason })
    processes.killAll()
    process.exit(0)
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
    accounts,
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

const mode =
  process.env[VERIFY_CLI_MODE_ENV] === VERIFY_CLI_MODE
    ? verify
    : process.argv[2] === 'install'
      ? install
      : serve
mode().catch((error: unknown) => {
  logger.error('Sandbox agent failed', { error: getErrorMessage(error) })
  process.exit(1)
})
