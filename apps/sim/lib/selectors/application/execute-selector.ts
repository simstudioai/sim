import {
  requirePrincipalSubjectUserId,
  resolvePrincipalAuditAttribution,
} from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import {
  type ExecuteSelectorRequest,
  selectorContextSchema,
  selectorRequestSchema,
} from '@/lib/api/contracts/selectors/execute'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { copilotInvocationSecretAuthority } from '@/lib/core/application/copilot-workspace-invocation'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { requireOrganizationMembership } from '@/lib/core/application/organization-authorization'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { isUnavailableFailure, OrchestrationError } from '@/lib/core/orchestration/types'
import { runHasNoCaller } from '@/lib/mothership/auth/run-authority'
import { type CredentialAuditRequest, recordCredentialAccess } from '@/lib/oauth/token-resolution'
import { IntegrationNotAllowedError } from '@/lib/permission-groups/permission-check'
import {
  SELECTOR_DELEGATION_AUDIENCE,
  selectorOperations,
} from '@/lib/selectors/application/operations'
import {
  resolveSelectorApplicationContext,
  type SelectorApplicationContext,
  type WorkspaceSelectorApplicationContext,
} from '@/lib/selectors/application/resolve-scope'
import {
  getMissingSelectorReadiness,
  isSelectorReady,
  type ServerSelectorKey,
} from '@/lib/selectors/manifest'
import { authorizeSelectorCredential } from '@/lib/selectors/server/credentials'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import {
  assertSelectorIntegrationAllowed,
  selectorIntegrationBlockTypes,
} from '@/lib/selectors/server/integration-access'
import { createSelectorProtectedValues } from '@/lib/selectors/server/protected-values'
import { resolveSelectorReferences } from '@/lib/selectors/server/references'
import { getServerSelectorAttachment } from '@/lib/selectors/server/registry'
import { sanitizeSelectorResult } from '@/lib/selectors/server/sanitize'
import type { ResolvedSelectorReference, SelectorPrincipal } from '@/lib/selectors/server/types'
import type {
  SelectorDetailsResult,
  SelectorExecutionResult,
  SelectorRequest,
} from '@/lib/selectors/types'

const logger = createLogger('ExecuteSelector')

/** Provider lookups one batched detail request runs at once. */
const DETAIL_LOOKUP_CONCURRENCY = 5

export interface ExecuteSelectorInput extends ExecuteSelectorRequest {
  signal?: AbortSignal
  auditRequest?: CredentialAuditRequest
}

type SingleSelectorInput = Omit<ExecuteSelectorInput, 'request'> & { request: SelectorRequest }

type ExecuteSelectorResult = SelectorExecutionResult | SelectorDetailsResult

function validateAuthorizedInput(
  input: ExecuteSelectorInput,
  context: SelectorApplicationContext
): void {
  const manifest = context.selectorManifest
  if (!manifest.scopeKinds.includes(input.scope.kind)) {
    throw new SelectorContextUnavailableError('scope_not_supported')
  }

  if (input.request.kind !== 'list' && !manifest.supportsDetail) {
    throw new SelectorContextUnavailableError('detail_not_supported')
  }
  if (input.request.kind === 'list') {
    if (input.request.search !== undefined && !manifest.supportsSearch) {
      throw new SelectorContextUnavailableError('search_not_supported')
    }
    if (input.request.cursor !== undefined && manifest.listMode !== 'paginated') {
      throw new SelectorContextUnavailableError('cursor_not_supported')
    }
  }

  const allowedContext = new Set<string>(manifest.context.allowed)
  const unknownFields = Object.keys(input.context).filter((field) => !allowedContext.has(field))
  if (unknownFields.length > 0) {
    throw new SelectorContextUnavailableError('context_field_not_allowed', unknownFields)
  }
  const missing = getMissingSelectorReadiness(input.selectorKey, input.context)
  if (missing.required.length > 0) {
    throw new SelectorContextUnavailableError('context_field_required', missing.required)
  }
  if (missing.oneOf.length > 0) {
    throw new SelectorContextUnavailableError('context_field_one_of_required', missing.oneOf)
  }
}

function restoreReferencedDetailValues(input: {
  originalRequest: SelectorRequest
  resolvedRequest: SelectorRequest
  result: SelectorExecutionResult
  references: ReadonlyMap<string, ResolvedSelectorReference>
}): SelectorExecutionResult {
  if (
    input.originalRequest.kind !== 'detail' ||
    input.resolvedRequest.kind !== 'detail' ||
    input.result.kind !== 'detail' ||
    !input.result.item ||
    !input.references.has('request.id')
  ) {
    return input.result
  }

  const item = input.result.item
  const resolvedId = input.resolvedRequest.id
  const originalId = input.originalRequest.id
  const meta = item.meta
    ? Object.fromEntries(
        Object.entries(item.meta).map(([key, value]) => [
          key,
          value === resolvedId ? originalId : value,
        ])
      )
    : undefined

  return {
    kind: 'detail',
    item: {
      ...item,
      id: originalId,
      label: item.label === resolvedId ? originalId : item.label,
      ...(meta ? { meta } : {}),
    },
  }
}

function getReferencedDetailResolvedId(input: {
  originalRequest: SelectorRequest
  resolvedRequest: SelectorRequest
  references: ReadonlyMap<string, ResolvedSelectorReference>
}): string | undefined {
  if (
    input.originalRequest.kind !== 'detail' ||
    input.resolvedRequest.kind !== 'detail' ||
    !input.references.has('request.id')
  ) {
    return undefined
  }
  return input.resolvedRequest.id
}

async function executeAuthorizedSelector(args: {
  principal: SelectorPrincipal
  input: SingleSelectorInput
  context: SelectorApplicationContext
}): Promise<SelectorExecutionResult> {
  const startedAt = Date.now()
  const protectedValues = createSelectorProtectedValues()

  try {
    const attachment = getServerSelectorAttachment(args.input.selectorKey as ServerSelectorKey)
    const organizationId =
      args.input.scope.kind === 'organization' ? args.input.scope.organizationId : undefined
    const resolved = await resolveSelectorReferences({
      selectorKey: args.input.selectorKey as ServerSelectorKey,
      context: args.input.context,
      request: args.input.request,
      requesterUserId: requirePrincipalSubjectUserId(args.principal),
      workspaceId: args.context.workspaceId,
      protectedValues,
    })
    const parsedContext = selectorContextSchema.safeParse(resolved.context)
    const parsedRequest = selectorRequestSchema.safeParse(resolved.request)
    if (!parsedContext.success || !parsedRequest.success) {
      throw new SelectorContextUnavailableError()
    }
    const resolvedContext = parsedContext.data
    const resolvedRequest = parsedRequest.data

    if (!isSelectorReady(args.input.selectorKey, resolvedContext)) {
      throw new SelectorContextUnavailableError()
    }

    const credential = attachment.credential
      ? {
          ...(await authorizeSelectorCredential({
            principal: args.principal,
            context: resolvedContext,
            scope: args.input.scope,
            workspaceId: args.context.workspaceId,
            organizationId,
            policy: attachment.credential,
            protectedValues,
            references: resolved.references,
          })),
          signal: args.input.signal,
        }
      : undefined

    /**
     * Enforces the permission group's `allowedIntegrations` decision, which the
     * funnel cannot apply because it never sees which integration a selector
     * reaches. Not a `permission-group-enforced:` annotation because that names
     * a capability, and this key's enforcement mechanism is `executor`, not
     * `capability`.
     *
     * Judged against the selector's own resource — the API it calls — not the
     * set of credentials it accepts, and not the bound credential's provider.
     * A selector the OAuth catalog cannot identify (raw-context credentials, an
     * API-key integration) declares its block types instead of resolving to
     * none and passing untested. Placed before the provider call so a denied
     * integration is never reached.
     */
    await assertSelectorIntegrationAllowed({
      principal: args.principal,
      workspaceId: args.context.workspaceId,
      organizationId,
      blockTypes: selectorIntegrationBlockTypes(attachment),
    })

    const credentialAccess = credential?.access
    const credentialResourceId = credential?.organization
      ? credential.suppliedId
      : (credentialAccess?.workspaceCredentialId ?? credentialAccess?.resolvedCredentialId)
    let credentialUseRecorded = false
    const recordCredentialUse =
      attachment.auditCredentialUse && credentialResourceId
        ? (providerId: string) => {
            if (credentialUseRecorded) return
            credentialUseRecorded = true
            recordCredentialAccess({
              actorId: requirePrincipalSubjectUserId(args.principal),
              attribution: resolvePrincipalAuditAttribution(args.principal),
              workspaceId: args.context.workspaceId ?? null,
              organizationId,
              resourceId: credentialResourceId,
              providerId: credential?.providerId ?? providerId,
              credentialType:
                (credential?.credentialType ?? credentialAccess?.credentialType) ===
                'service_account'
                  ? 'service_account'
                  : 'oauth',
              auditRequest: args.input.auditRequest,
            })
          }
        : undefined

    const selectorArgs = {
      selectorKey: args.input.selectorKey as ServerSelectorKey,
      context: resolvedContext,
      request: resolvedRequest,
      scope: args.input.scope,
      workspaceId: args.context.workspaceId,
      organizationId,
      principal: args.principal,
      requesterUserId: requirePrincipalSubjectUserId(args.principal),
      credential,
      references: resolved.references,
      signal: args.input.signal,
      protectedValues,
      ...(recordCredentialUse ? { recordCredentialUse } : {}),
    }
    const preparedDestination =
      attachment.destination === 'fixed'
        ? undefined
        : await attachment.destination.prepare(selectorArgs)
    const providerResult = await attachment.execute(selectorArgs, preparedDestination)
    args.input.signal?.throwIfAborted()
    if (providerResult.diagnostics?.truncated) {
      logger.warn('Selector provider result reached a configured cap', {
        selectorKey: args.input.selectorKey,
        requestKind: args.input.request.kind,
        scopeKind: args.input.scope.kind,
        workspaceId: args.context.workspaceId,
        reason: providerResult.diagnostics.truncated.reason,
        limit: providerResult.diagnostics.truncated.limit,
        pages: providerResult.diagnostics.truncated.pages,
      })
    }
    const referencedDetailResolvedId = getReferencedDetailResolvedId({
      originalRequest: args.input.request,
      resolvedRequest,
      references: resolved.references,
    })
    const sanitizedProviderResult = sanitizeSelectorResult(
      providerResult,
      protectedValues,
      referencedDetailResolvedId
        ? { allowedDetailExactProtectedValue: referencedDetailResolvedId }
        : undefined
    )
    const result = restoreReferencedDetailValues({
      originalRequest: args.input.request,
      resolvedRequest,
      result: sanitizedProviderResult,
      references: resolved.references,
    })

    logger.info('Executed selector', {
      selectorKey: args.input.selectorKey,
      requestKind: args.input.request.kind,
      scopeKind: args.input.scope.kind,
      workspaceId: args.context.workspaceId,
      workflowId: args.input.scope.kind === 'workflow' ? args.input.scope.workflowId : undefined,
      durationMs: Date.now() - startedAt,
      itemCount: result.kind === 'list' ? result.items.length : result.item ? 1 : 0,
    })
    return result
  } catch (error) {
    if (args.input.signal?.aborted) throw error
    if (
      error instanceof SelectorContextUnavailableError ||
      error instanceof SelectorConnectionUnavailableError ||
      error instanceof SelectorOptionsUnavailableError ||
      // A refusal, not a provider failure: it reaches the caller as its own 403
      // rather than being folded into "Options unavailable".
      error instanceof IntegrationNotAllowedError ||
      error instanceof OrchestrationError ||
      // Sim's own egress outage, which the route answers as 503, not a provider failure.
      isUnavailableFailure(error)
    ) {
      throw error
    }
    logger.warn('Selector provider execution failed', {
      selectorKey: args.input.selectorKey,
      requestKind: args.input.request.kind,
      scopeKind: args.input.scope.kind,
      workspaceId: args.context.workspaceId,
      durationMs: Date.now() - startedAt,
    })
    throw new SelectorOptionsUnavailableError()
  }
}

/**
 * Runs a batched detail request as one authorized `detail` lookup per id, so every id gets the
 * same reference, credential, integration, and sanitization checks a single request does. One
 * id's failure is reported for that id alone; when every id fails, the first failure is thrown
 * so a shared refusal (connection, integration, rate limit) keeps its own status.
 */
async function executeAuthorizedSelectorRequest(args: {
  principal: SelectorPrincipal
  input: ExecuteSelectorInput
  context: SelectorApplicationContext
}): Promise<ExecuteSelectorResult> {
  const { request } = args.input
  if (request.kind !== 'details') {
    return executeAuthorizedSelector({ ...args, input: { ...args.input, request } })
  }
  const ids = [...new Set(request.ids)]
  const outcomes = await mapSettledWithConcurrency(ids, DETAIL_LOOKUP_CONCURRENCY, async (id) => {
    args.input.signal?.throwIfAborted()
    const result = await executeAuthorizedSelector({
      ...args,
      input: { ...args.input, request: { kind: 'detail', id } },
    })
    if (result.kind !== 'detail') throw new Error('Selector returned an unexpected result')
    return result.item
  })
  args.input.signal?.throwIfAborted()
  const firstOutcome = outcomes[0]
  if (
    firstOutcome?.status === 'rejected' &&
    outcomes.every((outcome) => outcome.status === 'rejected')
  ) {
    throw firstOutcome.reason
  }
  return {
    kind: 'details',
    results: ids.map((id, index) => {
      const outcome = outcomes[index]
      if (outcome.status === 'fulfilled') return { id, item: outcome.value }
      return outcome.reason instanceof SelectorOptionsUnavailableError &&
        outcome.reason.status === 429
        ? { id, failed: true as const, status: 429 as const }
        : { id, failed: true as const }
    }),
  }
}

const executeWorkspaceSelector = defineAuthorizedWorkspaceUseCase<
  typeof selectorOperations.execute,
  ExecuteSelectorInput,
  WorkspaceSelectorApplicationContext,
  ExecuteSelectorResult
>({
  operation: selectorOperations.execute,
  resolveContext: async ({
    input,
  }: {
    input: ExecuteSelectorInput
  }): Promise<WorkspaceSelectorApplicationContext> => {
    const context = await resolveSelectorApplicationContext({
      selectorKey: input.selectorKey as ServerSelectorKey,
      scope: input.scope,
    })
    if (context.workspaceId === undefined) throw new SelectorContextUnavailableError()
    return context
  },
  authorizationOptions: {
    delegation: { audience: SELECTOR_DELEGATION_AUDIENCE, isWithinScope: () => true },
  },
  authorizeResource: ({ principal, input, context }) => {
    /** A selector resolves connections and secret references as the principal's user. */
    const authority = copilotInvocationSecretAuthority(principal)
    if (authority && runHasNoCaller(authority))
      throw new OrchestrationError(
        'forbidden',
        'Selectors are available only when a workspace member asks.'
      )
    validateAuthorizedInput(input, context)
  },
  execute: executeAuthorizedSelectorRequest,
})

/** Organization pickers use the admin's scoped connection without a workspace context. */
export const executeSelector: OperationUseCase<
  typeof selectorOperations.execute,
  ExecuteSelectorInput,
  ExecuteSelectorResult
> = {
  operation: selectorOperations.execute,
  delegationAudience: executeWorkspaceSelector.delegationAudience,
  async execute(args) {
    args = {
      ...args,
      input: {
        ...args.input,
        signal: args.input.signal ?? args.request?.signal,
        auditRequest: args.input.auditRequest ?? args.request,
      },
    }
    if (args.input.scope.kind !== 'organization') {
      return executeWorkspaceSelector.execute(args)
    }
    if (args.principal.kind !== 'session') throw new SelectorContextUnavailableError()
    await requireOrganizationMembership(
      args.principal,
      args.input.scope.organizationId,
      'admin',
      'knowledge.use'
    )
    const context = await resolveSelectorApplicationContext({
      selectorKey: args.input.selectorKey as ServerSelectorKey,
      scope: args.input.scope,
    })
    validateAuthorizedInput(args.input, context)
    const executionArgs = { principal: args.principal, input: args.input, context }
    return withResourceOutboundScope(context, () => executeAuthorizedSelectorRequest(executionArgs))
  },
}
