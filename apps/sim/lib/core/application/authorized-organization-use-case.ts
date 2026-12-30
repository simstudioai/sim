import type { Principal } from '@sim/auth/principal'
import {
  type AuthorizingUseCase,
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application/authorized-workspace-use-case'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  authorizeOrganizationAuthority,
  type OrganizationContextFor,
  type OrganizationMembershipContext,
  requireAllowedOrganizationPrincipal,
} from '@/lib/core/application/organization-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import { recordOperationRefusal, type RefusalTarget } from '@/lib/core/application/refusal-audit'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'

export interface OrganizationUseCaseContext<
  I,
  C extends OrganizationContextFor<OrganizationOperation> = OrganizationMembershipContext,
> {
  principal: Principal
  input: I
  context: C
  request?: OrchestrationRequestContext
}

/** The organization counterpart to the shared workspace authorization and audit lifecycle. */
export function defineAuthorizedOrganizationUseCase<
  const O extends OrganizationOperation,
  I extends { organizationId: string },
  R,
>(definition: {
  operation: O
  authorizeResource?(
    args: OrganizationUseCaseContext<I, OrganizationContextFor<O>>
  ): void | Promise<void>
  execute(args: OrganizationUseCaseContext<I, OrganizationContextFor<O>>): Promise<R>
  projectAudit?(
    args: OrganizationUseCaseContext<I, OrganizationContextFor<O>> & { result: NoInfer<R> }
  ): WorkspaceUseCaseAuditEntry | WorkspaceUseCaseAuditEntry[]
  afterSuccess?(
    args: OrganizationUseCaseContext<I, OrganizationContextFor<O>> & { result: NoInfer<R> }
  ): void | Promise<void>
}): AuthorizingUseCase<O, I, R> {
  /** `onRefused` is passed only by `execute`: `authorize` is a question, not an attempt. */
  async function authorizePhase(
    args: {
      principal: Principal
      input: I
      request?: OrchestrationRequestContext
    },
    onRefused?: (error: unknown, target?: RefusalTarget) => void
  ): Promise<OrganizationUseCaseContext<I, OrganizationContextFor<O>>> {
    try {
      requireAllowedOrganizationPrincipal(args.principal, definition.operation)
    } catch (error) {
      onRefused?.(error)
      throw error
    }
    try {
      /** Only an operation that admits organization keys can authorize one, which is what `OrganizationContextFor` states. */
      const context = (await authorizeOrganizationAuthority(
        args.principal,
        definition.operation,
        args.input
      )) as OrganizationContextFor<O>
      const executionContext = { ...args, context }
      await definition.authorizeResource?.(executionContext)
      return executionContext
    } catch (error) {
      onRefused?.(error, { workspaceId: null, organizationId: args.input.organizationId })
      throw error
    }
  }

  return {
    operation: definition.operation,
    async authorize(args) {
      await withoutExemptionListener(() => authorizePhase(args))
    },
    async execute(args) {
      return withExemptionAudit(
        { principal: args.principal, operation: definition.operation },
        async () => {
          const recordRefusal = (error: unknown, target?: RefusalTarget) =>
            recordOperationRefusal({
              error,
              principal: args.principal,
              operation: definition.operation,
              target,
            })
          const executionContext = await authorizePhase(args, recordRefusal)
          const { organizationId } = executionContext.context
          try {
            return await runWithOutboundOrganization(organizationId, async () => {
              const result = await definition.execute(executionContext)
              const resultContext = { ...executionContext, result }
              const audit = definition.projectAudit?.(resultContext)
              if (audit !== undefined) {
                recordProjectedUseCaseAuditEntries(
                  definition.operation,
                  null,
                  args.principal,
                  args.request,
                  Array.isArray(audit) ? audit : [audit],
                  organizationId
                )
              }
              await definition.afterSuccess?.(resultContext)
              return result
            })
          } catch (error) {
            /** A check that needs the loaded resource runs in the use case itself, and names its cause. */
            if (error instanceof ForbiddenOperationError) {
              recordRefusal(error, { workspaceId: null, organizationId })
            }
            throw error
          }
        }
      )
    },
  }
}
