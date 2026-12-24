import { createLogger } from '@sim/logger'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { getSandboxProvider } from '@/lib/execution/remote-sandbox/provider'
import { withSandboxSessionLock } from '@/lib/execution/remote-sandbox/session-lock'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'
import type { SimToolExecutionOwner } from '@/lib/mothership/async-runs/execution-lease'
import {
  hasOtherLiveWorkbenchExecution,
  settleSimSandboxProcess,
} from '@/lib/mothership/async-runs/repository'

const logger = createLogger('MothershipSandboxRecovery')

/**
 * The provider of a receipt that names none. Receipts named no provider before Kubernetes
 * sandboxes, and until then only E2B recorded session commands, so those are E2B's whatever
 * provider is selected now.
 */
const LEGACY_RECEIPT_PROVIDER_ID = 'e2b'

type RecordedProcess = SessionProcessIdentity & { toolCallId: string }

/**
 * Stops each recorded command through the provider its receipt names, so a deployment that has
 * switched providers still reaches the one that launched it. A failed or impossible stop (a
 * provider this release does not know, or one that cannot stop commands) leaves its durable
 * ownership receipt unresolved.
 */
export async function recoverSandboxProcesses(
  processes: RecordedProcess[],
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
          error: getSafeErrorDiagnostics(error),
        })
      }
    })
  )
}

/**
 * Ends commands a stop could not confirm by deleting the sandbox that runs them, so the session's
 * next acquisition creates a fresh workbench (reported as `created`) instead of every later call
 * being refused. Runs under the session lock that every acquisition takes, and only while no other
 * execution in the chat may hold a live handle on the workbench; otherwise, or when the provider
 * cannot delete a session sandbox, the receipts stay unresolved as before.
 */
export async function terminateUnstoppableSandboxes(
  processes: RecordedProcess[],
  owner: SimToolExecutionOwner,
  signal: AbortSignal
): Promise<void> {
  const sandboxes = new Map<string, RecordedProcess[]>()
  for (const process of processes) {
    const key = `${process.providerId ?? LEGACY_RECEIPT_PROVIDER_ID}\0${process.sandboxId}`
    sandboxes.set(key, [...(sandboxes.get(key) ?? []), process])
  }
  await Promise.all(
    [...sandboxes.values()].map(async (receipts) => {
      const { sandboxId, sessionKey, providerId = LEGACY_RECEIPT_PROVIDER_ID } = receipts[0]
      try {
        const provider = getSandboxProvider(providerId)
        if (!provider?.terminateSessionSandbox) return
        const terminate = provider.terminateSessionSandbox.bind(provider)
        await withSandboxSessionLock(sessionKey, signal, async (leaseSignal) => {
          if (await hasOtherLiveWorkbenchExecution(owner)) {
            logger.warn('Sandbox left running because another tool execution may be using it', {
              sandboxId,
            })
            return
          }
          await terminate({ sandboxId, sessionKey }, leaseSignal)
          logger.warn('Terminated a sandbox whose commands could not be stopped', {
            sandboxId,
            processIds: receipts.map((receipt) => receipt.id),
          })
          // A failed settle leaves the receipt for the next access, whose stop finds the sandbox gone.
          await Promise.all(
            receipts.map((receipt) =>
              settleSimSandboxProcess(receipt.toolCallId, receipt.id).catch((error: unknown) => {
                logger.warn('Terminated sandbox command receipt could not be settled', {
                  sandboxId,
                  processId: receipt.id,
                  error: getSafeErrorDiagnostics(error),
                })
              })
            )
          )
        })
      } catch (error) {
        logger.warn('Sandbox could not be terminated; its commands remain unresolved', {
          sandboxId,
          error: getSafeErrorDiagnostics(error),
        })
      }
    })
  )
}
