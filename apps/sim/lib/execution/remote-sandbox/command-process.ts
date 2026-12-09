/**
 * Command-run outcomes every process-backed provider reports the same way, so a command behaves
 * identically whichever provider runs it.
 */
import { SandboxLaunchIndeterminateError } from '@/lib/execution/non-retryable-error'
import {
  reportUnsettledSandboxProcess,
  settleSandboxProcess,
} from '@/lib/execution/remote-sandbox/observer'
import type { SandboxCommandResult } from '@/lib/execution/remote-sandbox/types'

/** A command its timeout stopped: exit 124, with a note when it printed nothing to stderr. */
export function timedOutCommandResult(
  output: { stdout: string; stderr: string },
  timeoutMs: number
): SandboxCommandResult {
  return {
    stdout: output.stdout,
    stderr: output.stderr || `Command timed out after ${timeoutMs}ms`,
    exitCode: 124,
    timedOut: true,
  }
}

/** A command the provider's own lifetime cap ended: a provider failure, not the program's exit. */
export function providerLimitCommandResult(message: string): SandboxCommandResult {
  return { stdout: '', stderr: message, exitCode: 1, providerFailure: 'provider_limit' }
}

/**
 * The command's launch or outcome was lost in transit. An at-most-once caller gets an
 * indeterminate failure, never a rerun; for anyone else this returns and the caller throws its
 * own error.
 */
export function throwIfLaunchIndeterminate(
  provider: string,
  error: unknown,
  atMostOnce: boolean | undefined
): void {
  if (atMostOnce) throw new SandboxLaunchIndeterminateError(provider, { cause: error })
}

/**
 * Settles a session command claimed with `recordSandboxProcess` once `confirmExit` proves its
 * process tree is gone. When that cannot be proven the process is reported unsettled and the
 * failure rethrown, since the tree may still hold the workbench.
 */
export async function settleClaimedSandboxProcess<T>(
  processId: string,
  confirmExit: () => Promise<T>
): Promise<T> {
  const receipt = await confirmExit().catch((error: unknown) => {
    reportUnsettledSandboxProcess(processId)
    throw error
  })
  await settleSandboxProcess(processId)
  return receipt
}
