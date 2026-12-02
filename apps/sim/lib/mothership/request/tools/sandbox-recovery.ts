import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getSandboxProvider } from '@/lib/execution/remote-sandbox/provider'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'
import { settleSimSandboxProcess } from '@/lib/mothership/async-runs/repository'

const logger = createLogger('MothershipSandboxRecovery')

/**
 * The provider of a receipt that names none. Receipts named no provider before Kubernetes
 * sandboxes, and until then only E2B recorded session commands, so those are E2B's whatever
 * provider is selected now.
 */
const LEGACY_RECEIPT_PROVIDER_ID = 'e2b'

/**
 * Stops each recorded command through the provider its receipt names, so a deployment that has
 * switched providers still reaches the one that launched it. A failed or impossible stop (a
 * provider this release does not know, or one that cannot stop commands) leaves its durable
 * ownership receipt unresolved.
 */
export async function recoverSandboxProcesses(
  processes: Array<SessionProcessIdentity & { toolCallId: string }>,
  signal: AbortSignal
): Promise<void> {
  await Promise.all(
    processes.map(async (process) => {
      try {
        signal.throwIfAborted()
        const providerId = process.providerId ?? LEGACY_RECEIPT_PROVIDER_ID
        const provider = getSandboxProvider(providerId)
        if (!provider?.stopSessionProcess) {
          throw new Error(`The ${providerId} sandbox provider cannot stop session commands`)
        }
        await provider.stopSessionProcess(process, signal)
        await settleSimSandboxProcess(process.toolCallId, process.id)
      } catch (error) {
        logger.warn('Sandbox command remains unresolved', {
          toolCallId: process.toolCallId,
          processId: process.id,
          error: getErrorMessage(error),
        })
      }
    })
  )
}
