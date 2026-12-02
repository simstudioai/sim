import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'
import { settleSimSandboxProcess } from '@/lib/mothership/async-runs/repository'

const logger = createLogger('MothershipSandboxRecovery')

/**
 * A failed provider call leaves its durable ownership receipt unresolved.
 *
 * Stops through the currently selected provider: `SessionProcessIdentity` records no provider
 * id, so receipts left by a provider the deployment has since switched away from stay unresolved.
 */
export async function recoverSandboxProcesses(
  processes: Array<SessionProcessIdentity & { toolCallId: string }>,
  signal: AbortSignal
): Promise<void> {
  await Promise.all(
    processes.map(async (process) => {
      try {
        signal.throwIfAborted()
        const provider = resolveProvider()
        if (!provider.stopSessionProcess) {
          throw new Error(`The ${provider.id} sandbox provider cannot stop session commands`)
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
