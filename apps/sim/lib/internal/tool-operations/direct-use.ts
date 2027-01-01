import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'

/**
 * Whether a tool or model call uses its credential directly, outside a workflow: Chat's own call
 * (`copilotToolExecution`) or one through Sim's tool API (`callerPrincipal`). Direct use of an
 * OAuth connection needs its membership (`canUseCredentialDirectly`).
 */
export function isDirectCredentialUse(
  context:
    Pick<InternalToolOperationContext, 'copilotToolExecution' | 'callerPrincipal'> | undefined
): boolean {
  return context?.copilotToolExecution === true || context?.callerPrincipal !== undefined
}
