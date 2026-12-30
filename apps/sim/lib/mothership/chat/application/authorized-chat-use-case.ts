import type { OrganizationDelegatedPrincipal, Principal } from '@sim/auth/principal'
import {
  type AuthorizingUseCase,
  defineAuthorizedWorkspaceUseCase,
  type PrincipalForOperation,
  requireAllowedWorkspacePrincipal,
  runDeclaredContentOperation,
  type WorkspaceAuthorizationContext,
  type WorkspaceAuthorizationOptions,
  type WorkspaceOperation,
} from '@/lib/core/application'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import { recordOperationRefusal, type RefusalTarget } from '@/lib/core/application/refusal-audit'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { ChatOwnerContext } from '@/lib/mothership/chat/application/context'

function requireDelegatedChatScope(principal: Principal, context: ChatOwnerContext): void {
  if (
    principal.kind === 'organization_delegated' &&
    (principal.serviceId !== 'copilot' ||
      !('chatId' in context) ||
      principal.resourceScope.chatId !== context.chatId)
  ) {
    throw new OrchestrationError('not_found', 'Chat not found')
  }
}

type ChatPrincipal<O extends WorkspaceOperation> =
  | PrincipalForOperation<O>
  | ('delegated' extends O['principalKinds'][number] ? OrganizationDelegatedPrincipal : never)

interface ChatExecution<O extends WorkspaceOperation, I, C extends ChatOwnerContext> {
  principal: ChatPrincipal<O>
  input: I
  context: C
  request?: OrchestrationRequestContext
}

/** Binds one private-chat operation to the existing owner-specific authorization funnels. */
export function defineAuthorizedChatUseCase<
  O extends WorkspaceOperation,
  I,
  C extends ChatOwnerContext,
  R,
>(definition: {
  operation: O
  organizationOperation: OrganizationOperation
  resolveContext(args: { principal: ChatPrincipal<O>; input: I }): C | Promise<C>
  authorizationOptions: WorkspaceAuthorizationOptions<C & WorkspaceAuthorizationContext>
  execute(args: ChatExecution<O, I, C>): Promise<R>
  afterSuccess?(args: ChatExecution<O, I, C> & { result: R }): void | Promise<void>
}): AuthorizingUseCase<O, I, R> {
  if (definition.operation.id !== definition.organizationOperation.id) {
    throw new Error('Chat owner policies must declare the same semantic operation')
  }
  type WorkspaceContext = C & WorkspaceAuthorizationContext
  type WorkspaceInput = { originalInput: I; context: WorkspaceContext }
  const workspaceUseCase = defineAuthorizedWorkspaceUseCase<O, WorkspaceInput, WorkspaceContext, R>(
    {
      operation: definition.operation,
      resolveContext: ({ input }) => input.context,
      authorizationOptions: definition.authorizationOptions,
      execute: ({ principal, input, context, request }) =>
        definition.execute({ principal, input: input.originalInput, context, request }),
      afterSuccess: ({ principal, input, context, request, result }) =>
        definition.afterSuccess?.({
          principal,
          input: input.originalInput,
          context,
          request,
          result,
        }),
    }
  )
  function requirePrincipal(principal: Principal): asserts principal is ChatPrincipal<O> {
    if (principal.kind !== 'organization_delegated') {
      requireAllowedWorkspacePrincipal(principal, definition.operation)
    } else if (!definition.organizationOperation.principalKinds.includes(principal.kind)) {
      throw new OrchestrationError(
        'forbidden',
        'Organization delegation cannot perform this operation'
      )
    }
  }
  function requireWorkspace(context: C): asserts context is WorkspaceContext {
    if (!context.workspaceId) throw new OrchestrationError('not_found', 'Chat not found')
  }
  /** Only `execute` passes `onRefused`: `authorize` is a question, not an attempt. */
  async function resolve(
    principal: Principal,
    input: I,
    onRefused?: (error: unknown, target?: RefusalTarget) => void
  ) {
    try {
      requirePrincipal(principal)
    } catch (error) {
      onRefused?.(error)
      throw error
    }
    const context = await definition.resolveContext({ principal, input })
    if (context.organizationId) {
      const { organizationId } = context
      try {
        await authorizeOrganizationOperation(principal, definition.organizationOperation, {
          organizationId,
        })
      } catch (error) {
        onRefused?.(error, { workspaceId: null, organizationId })
        throw error
      }
      requireDelegatedChatScope(principal, context)
      return {
        kind: 'organization' as const,
        organizationId,
        principal,
        context,
      }
    }
    if (principal.kind === 'organization_delegated')
      throw new OrchestrationError('not_found', 'Chat not found')
    requireWorkspace(context)
    return { kind: 'workspace' as const, principal, context }
  }
  return {
    operation: definition.operation,
    async authorize({ principal, input, request }) {
      const resolved = await resolve(principal, input)
      if (resolved.kind === 'workspace')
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
        const resolved = await resolve(principal, input, recordRefusal)
        if (resolved.kind === 'workspace')
          return workspaceUseCase.execute({
            principal: resolved.principal,
            input: { originalInput: input, context: resolved.context },
            request,
          })
        const execution = {
          principal: resolved.principal,
          input,
          context: resolved.context,
          request,
        }
        const { organizationId } = resolved
        try {
          return await runWithOutboundOrganization(organizationId, () =>
            runDeclaredContentOperation(
              definition.operation,
              resolved.principal,
              () => definition.execute(execution),
              async (result) => {
                await definition.afterSuccess?.({ ...execution, result })
              }
            )
          )
        } catch (error) {
          /** A check that needs the loaded resource runs in the use case itself, and names its cause. */
          if (error instanceof ForbiddenOperationError)
            recordRefusal(error, { workspaceId: null, organizationId })
          throw error
        }
      })
    },
  }
}
