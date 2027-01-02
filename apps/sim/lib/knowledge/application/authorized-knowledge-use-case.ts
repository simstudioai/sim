import type { OrganizationDelegatedPrincipal, Principal } from '@sim/auth/principal'
import type { MemberSeatClass } from '@sim/db/schema'
import {
  admitsPersonalApiKey,
  type AuthorizingUseCase,
  defineAuthorizedWorkspaceUseCase,
  ForbiddenOperationError,
  type PrincipalForOperation,
  recordProjectedUseCaseAuditEntries,
  requireAllowedWorkspacePrincipal,
  runDeclaredContentOperation,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { recordOperationRefusal, type RefusalTarget } from '@/lib/core/application/refusal-audit'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import {
  type KnowledgeAuthorizationContext,
  knowledgeDelegationPolicy,
  type KnowledgeResourceAuthorizationContext,
} from '@/lib/knowledge/application/authorization'
import type { ScopedKnowledgeOperation } from '@/lib/knowledge/application/operations'

type KnowledgePrincipalForOperation<O extends ScopedKnowledgeOperation> =
  | PrincipalForOperation<O>
  | (O extends { readonly organizationDelegation: 'allow' }
      ? OrganizationDelegatedPrincipal
      : 'copilot' extends NonNullable<O['delegatedServices']>[number]
        ? O['minimumRole'] extends 'read'
          ? OrganizationDelegatedPrincipal
          : never
        : never)

function requireKnowledgePrincipal<O extends ScopedKnowledgeOperation>(
  principal: Principal,
  operation: O
): asserts principal is KnowledgePrincipalForOperation<O> {
  if (principal.kind !== 'organization_delegated') {
    /**
     * Which form applies is known only once the context is. A personal key that covers just the
     * organization form passes here; the funnel of the resolved form checks its scope again.
     */
    if (
      principal.kind === 'personal_api_key' &&
      operation.principalKinds.includes(principal.kind) &&
      admitsPersonalApiKey(principal, operation.organizationOperation)
    )
      return
    return requireAllowedWorkspacePrincipal(principal, operation)
  }
  if (
    !operation.organizationOperation.principalKinds.includes('organization_delegated') ||
    !operation.organizationOperation.delegatedServices?.includes(principal.serviceId)
  ) {
    throw new OrchestrationError(
      'forbidden',
      'Organization delegation cannot perform this operation'
    )
  }
}

interface AuthorizedKnowledgeUseCaseContext<
  O extends ScopedKnowledgeOperation,
  I,
  C extends KnowledgeResourceAuthorizationContext,
> {
  principal: KnowledgePrincipalForOperation<O>
  input: I
  context: C
  /** The person's seat class as authorization read it, for an organization's base only. */
  seatClass?: MemberSeatClass
  request?: OrchestrationRequestContext
}

interface AuthorizedKnowledgeUseCaseResultContext<
  O extends ScopedKnowledgeOperation,
  I,
  C extends KnowledgeResourceAuthorizationContext,
  R,
> extends AuthorizedKnowledgeUseCaseContext<O, I, C> {
  result: R
}

interface AuthorizedKnowledgeUseCaseDefinition<
  O extends ScopedKnowledgeOperation,
  I,
  C extends KnowledgeResourceAuthorizationContext,
  R,
> {
  operation: O
  resolveContext(args: { principal: KnowledgePrincipalForOperation<O>; input: I }): C | Promise<C>
  execute(args: AuthorizedKnowledgeUseCaseContext<O, I, C>): Promise<R>
  projectAudit?(
    args: AuthorizedKnowledgeUseCaseResultContext<O, I, C, R>
  ): WorkspaceUseCaseAuditEntry | WorkspaceUseCaseAuditEntry[]
  afterSuccess?(args: AuthorizedKnowledgeUseCaseResultContext<O, I, C, R>): void | Promise<void>
}

function assertWorkspaceKnowledgeContext<C extends KnowledgeResourceAuthorizationContext>(
  context: C
): asserts context is C & KnowledgeAuthorizationContext {
  if (context.workspaceId === undefined) {
    throw new Error('Expected a workspace-scoped Knowledge authorization context')
  }
}

export function defineAuthorizedKnowledgeUseCase<
  const O extends ScopedKnowledgeOperation,
  I,
  C extends KnowledgeResourceAuthorizationContext,
  R,
>(definition: AuthorizedKnowledgeUseCaseDefinition<O, I, C, R>): AuthorizingUseCase<O, I, R> {
  type WorkspaceContext = C & KnowledgeAuthorizationContext
  type WorkspaceInput = { originalInput: I; context: WorkspaceContext }
  const projectAudit = definition.projectAudit
  const afterSuccess = definition.afterSuccess

  const workspaceUseCase = defineAuthorizedWorkspaceUseCase<O, WorkspaceInput, WorkspaceContext, R>(
    {
      operation: definition.operation,
      resolveContext: ({ input }: { input: WorkspaceInput }) => input.context,
      authorizationOptions: { delegation: knowledgeDelegationPolicy },
      execute: ({ principal, input, context, request }) =>
        definition.execute({
          principal,
          input: input.originalInput,
          context,
          request,
        }),
      ...(projectAudit
        ? {
            projectAudit: ({ principal, input, context, request, result }) =>
              projectAudit({
                principal,
                input: input.originalInput,
                context,
                request,
                result,
              }),
          }
        : {}),
      ...(afterSuccess
        ? {
            afterSuccess: ({ principal, input, context, request, result }) =>
              afterSuccess({
                principal,
                input: input.originalInput,
                context,
                request,
                result,
              }),
          }
        : {}),
    }
  )

  /**
   * Resolves and authorizes the context every branch below shares, so `authorize`
   * and `execute` cannot drift apart. An organization base is fully authorized
   * here; a workspace base still owes the workspace funnel, which the returned
   * scope tells the caller to run. Only `execute` passes `onRefused`: `authorize`
   * is a question, not an attempt.
   */
  async function resolveAuthorizedContext(
    { principal, input }: { principal: Principal; input: I },
    onRefused?: (error: unknown, target?: RefusalTarget) => void
  ): Promise<
    | {
        scope: 'organization'
        principal: KnowledgePrincipalForOperation<O>
        context: C & { organizationId: string }
        seatClass: MemberSeatClass
      }
    | {
        scope: 'workspace'
        principal: KnowledgePrincipalForOperation<O>
        context: WorkspaceContext
      }
  > {
    try {
      requireKnowledgePrincipal(principal, definition.operation)
    } catch (error) {
      onRefused?.(error)
      throw error
    }
    const context = await definition.resolveContext({ principal, input })
    if (context.organizationId) {
      let seatClass: MemberSeatClass
      try {
        ;({ seatClass } = await authorizeOrganizationOperation(
          principal,
          definition.operation.organizationOperation,
          context
        ))
      } catch (error) {
        onRefused?.(error, { workspaceId: null, organizationId: context.organizationId })
        throw error
      }
      return {
        scope: 'organization',
        principal,
        context: context as C & { organizationId: string },
        seatClass,
      }
    }
    if (principal.kind === 'organization_delegated')
      throw new OrchestrationError('not_found', 'Knowledge base not found')
    assertWorkspaceKnowledgeContext(context)
    return { scope: 'workspace', principal, context }
  }

  /**
   * Records an organization base's audit. A workspace base never reaches here —
   * {@link defineAuthorizedWorkspaceUseCase} records its own — so the entries
   * carry the organization rather than a workspace id.
   */
  function recordOrganizationAudit(
    resultContext: AuthorizedKnowledgeUseCaseResultContext<O, I, C, R>,
    organizationId: string
  ): void {
    const projectedAudit = definition.projectAudit?.(resultContext)
    if (projectedAudit === undefined) return
    const auditEntries = Array.isArray(projectedAudit) ? projectedAudit : [projectedAudit]
    if (auditEntries.length === 0) return
    recordProjectedUseCaseAuditEntries(
      definition.operation,
      undefined,
      resultContext.principal,
      resultContext.request,
      auditEntries,
      organizationId
    )
  }

  return {
    operation: definition.operation,
    delegationAudience: workspaceUseCase.delegationAudience,
    async authorize({ principal, input, request }) {
      const resolved = await resolveAuthorizedContext({ principal, input })
      if (resolved.scope !== 'workspace') return
      await workspaceUseCase.authorize({
        principal: resolved.principal,
        input: { originalInput: input, context: resolved.context },
        request,
      })
    },
    async execute({ principal, input, request }) {
      return withExemptionAudit({ principal, operation: definition.operation }, async () => {
        const recordRefusal = (error: unknown, target?: RefusalTarget) =>
          recordOperationRefusal({ error, principal, operation: definition.operation, target })
        const resolved = await resolveAuthorizedContext({ principal, input }, recordRefusal)
        if (resolved.scope === 'workspace') {
          return workspaceUseCase.execute({
            principal: resolved.principal,
            input: { originalInput: input, context: resolved.context },
            request,
          })
        }
        const executionContext = {
          principal: resolved.principal,
          input,
          context: resolved.context,
          seatClass: resolved.seatClass,
          request,
        }
        const { organizationId } = resolved.context
        try {
          return await runWithOutboundOrganization(organizationId, () =>
            runDeclaredContentOperation(
              definition.operation,
              resolved.principal,
              () => definition.execute(executionContext),
              async (result) => {
                const resultContext = { ...executionContext, result }
                recordOrganizationAudit(resultContext, organizationId)
                await definition.afterSuccess?.(resultContext)
              }
            )
          )
        } catch (error) {
          /** A check that needs the loaded resource runs in the use case itself, and names its cause. */
          if (error instanceof ForbiddenOperationError) {
            recordRefusal(error, { workspaceId: null, organizationId })
          }
          throw error
        }
      })
    },
  }
}
