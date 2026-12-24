import { AuditAction, AuditResourceType } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import {
  authorizeCredentialUseForAuth,
  CHAT_CREDENTIAL_NOT_SHARED,
} from '@/lib/auth/credential-access'
import { resolveBillingAttribution, toBillingContext } from '@/lib/billing/core/attribution'
import { checkExecutionUsageLimits } from '@/lib/billing/core/usage-gate-cache'
import { recordUsage } from '@/lib/billing/core/usage-log'
import {
  isBlockTypeAllowed,
  loadCatalogWorkspaceContext,
  resolveCatalogGate,
} from '@/lib/catalog/application/context'
import {
  resolveVisibleToolId,
  resolveVisibleToolOwners,
} from '@/lib/catalog/application/tool-scope'
import {
  admitWrittenContent,
  defineAuthorizedWorkspaceUseCase,
  isCopilotPrincipal,
  mustClassifyContent,
} from '@/lib/core/application'
import { copilotInvocationSecretAuthority } from '@/lib/core/application/copilot-workspace-invocation'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getEffectiveDecryptedEnv } from '@/lib/environment/utils'
import { durableSecretProvenanceFromRegistry } from '@/lib/execution/durable-secret-provenance'
import { principalUserId } from '@/lib/integrations/principal-scope.server'
import {
  filterSecretNamesByMountPolicy,
  type TurnSecretAuthority,
} from '@/lib/mothership/secret-mount-policy'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { TOOL_EXECUTION_DELEGATION_AUDIENCE } from '@/lib/tool-execution/application/authorization'
import { toolExecutionOperations } from '@/lib/tool-execution/application/operations'
import { isEnvVarReference } from '@/executor/constants'
import { resolveEnvVarReferences } from '@/executor/utils/reference-validation'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { executeTool as executeRegistryTool } from '@/tools'
import type { ExecutableToolConfig } from '@/tools/types'
import { getTool } from '@/tools/utils'

const logger = createLogger('ExecuteToolUseCase')

const DEFAULT_TIMEOUT_SECONDS = 120
export interface ExecuteToolInput {
  workspaceId: string
  toolId: string
  input: Record<string, unknown>
  credentialId?: string
  timeoutSeconds?: number
}

export class ToolUsageLimitExceededError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolUsageLimitExceededError'
  }
}

export interface ExecuteToolResult {
  toolId: string
  status: 'succeeded' | 'failed'
  output: Record<string, unknown> | undefined
  error: { message: string } | null
}

/**
 * The parameter Sim's hosted key would fill for this call, or `undefined`.
 *
 * Mirrors `injectHostedKeyIfNeeded`'s tests, in its order, so the two cannot
 * disagree about whether a value is coming: the tool declares `hosting`, the
 * deployment hosts keys, any `enabled` predicate accepts these params, no saved
 * credential supplies the key, and the caller has not brought a key of their
 * own — which wins where present.
 *
 * Pre-dispatch only: the required-input exemption (a parameter Sim will fill is
 * not missing) and usage admission. It is deliberately NOT the metering gate —
 * it cannot see a BYOK key, which the registry injects while reporting the call
 * as *not* hosted, so after dispatch the registry's own verdict is read instead.
 */
function hostedKeyParamFor(
  tool: ExecutableToolConfig,
  params: Record<string, unknown>
): string | undefined {
  if (!isHosted || !tool.hosting) return undefined
  if (tool.hosting.enabled && !tool.hosting.enabled(params)) return undefined
  if (
    (params.credential || params.oauthCredential) &&
    tool.oauth?.credentialSuppliedParams?.includes(tool.hosting.apiKeyParam)
  ) {
    return undefined
  }
  const supplied = params[tool.hosting.apiKeyParam]
  if (typeof supplied === 'string' && supplied.trim().length > 0) return undefined
  return tool.hosting.apiKeyParam
}

/**
 * `params` as the registry holds them when it decides on Sim's key.
 *
 * The registry resolves each whole-value `{{VAR}}` in a `user-only` parameter
 * before `injectHostedKeyIfNeeded` runs, so a reference can supply the key, or
 * the value an `enabled` predicate reads, and an empty variable leaves the key
 * for Sim's to fill. Resolved the same way here — same environment, same
 * options. A missing variable stays as written: the registry refuses the call
 * on it before any key is spent.
 */
async function resolveUserOnlyReferences(
  tool: ExecutableToolConfig,
  params: Record<string, unknown>,
  userId: string,
  workspaceId: string,
  secretAuthority: TurnSecretAuthority | undefined
): Promise<Record<string, unknown>> {
  if (secretAuthority?.secretActorUserId === null) return params
  const referenced = Object.entries(tool.params ?? {})
    .filter(([name, declaration]) => {
      const value = params[name]
      return (
        declaration?.visibility === 'user-only' &&
        typeof value === 'string' &&
        isEnvVarReference(value)
      )
    })
    .map(([name]) => name)
  if (referenced.length === 0) return params

  const available = await getEffectiveDecryptedEnv(userId, workspaceId)
  const env = Object.fromEntries(
    filterSecretNamesByMountPolicy(Object.keys(available), secretAuthority?.secretMountPolicy).map(
      (name) => [name, available[name]]
    )
  )
  const resolved = { ...params }
  for (const name of referenced) {
    resolved[name] = resolveEnvVarReferences(params[name], env, { allowEmbedded: false })
  }
  return resolved
}

/**
 * The three spellings the executor accepts for "which credential".
 *
 * Inside the executor they are interchangeable: `normalizeCopilotCredentialParams`
 * folds `credentialId` into `credential`, and `oauthCredential` is copied onto
 * `credential` before resolution. On a public contract the credential is named
 * once, at the top level, and mapped onto whichever of these the tool declares.
 */
const CREDENTIAL_SELECTORS = ['credential', 'credentialId', 'oauthCredential'] as const

/**
 * The credential-selector parameter a tool declares, if it declares one.
 *
 * Two shapes exist. A tool with an `oauth` block hides `accessToken` and lets
 * resolution fill it, declaring no selector at all. Sixty-eight others —
 * Snowflake among them — declare the selector itself as a required `user-only`
 * parameter (`oauthCredential` or `credential`) that their block fills from an
 * `oauth-input` field. Both are the same contract to a caller: a top-level
 * `credentialId`, placed where the tool expects it.
 */
function declaredCredentialSelector(tool: ExecutableToolConfig): string | undefined {
  return CREDENTIAL_SELECTORS.find((name) => tool.params?.[name] !== undefined)
}

/**
 * Refuses an input key the tool does not declare.
 *
 * Strict rather than a denylist, because the denylist was already wrong twice
 * over. `_context` carries the acting identity and `enforceCredentialAccess`;
 * the `__`-prefixed fields are the reserved transient channel, `__usingHostedKey`
 * among them, which decides whether a call bills as hosted spend; and
 * `impersonateUserEmail` is read straight out of params by the executor and
 * forwarded to credential-token resolution as an impersonation request. Naming
 * those three is guesswork about a surface that keeps growing — a declared
 * parameter list is the actual boundary, and it is what
 * `GET /api/v2/tools/{toolId}` already publishes.
 *
 * Together with the `hidden` refusal above, the accept-set is exactly the
 * publish-set: a key is taken if and only if `GET /api/v2/tools/{toolId}`
 * lists it as something the caller may send.
 *
 * Also collapses the credential spellings. The executor accepts `credential`,
 * `credentialId` and `oauthCredential` interchangeably, which is fine where one
 * caller writes one of them and wrong on a public contract: three spellings with
 * undefined precedence is a shape no client can reason about. The credential is
 * named once, at the top level.
 */
function assertNoUndeclaredInputs(
  tool: ExecutableToolConfig,
  toolId: string,
  args: Record<string, unknown>
): void {
  const params = tool.params ?? {}

  /**
   * Unconditional, and first: a tool may *declare* `oauthCredential` as a
   * parameter, and it would otherwise pass the declared-key check below and
   * bypass the top-level `credentialId` — giving credential precedence that
   * differs from one tool to the next.
   */
  const credentialAlias = Object.keys(args).find((key) =>
    (CREDENTIAL_SELECTORS as readonly string[]).includes(key)
  )
  if (credentialAlias) {
    throw new OrchestrationError(
      'validation',
      `input.${credentialAlias} is not accepted; pass the credential as the top-level credentialId field`
    )
  }

  /**
   * Declared is not the same as accepted. A `hidden` parameter is Sim's to fill
   * — a resolved credential's `accessToken`, a hosted key, a block-composed
   * shape — and `createUserToolSchema` omits it from what this endpoint and
   * Copilot publish. Accepting it anyway either lets a caller pre-empt the
   * executor's value or silently discards theirs when the executor overwrites
   * it, and both are a contract the published schema does not make.
   */
  const hidden = Object.keys(args).filter((key) => params[key]?.visibility === 'hidden')
  if (hidden.length > 0) {
    throw new OrchestrationError(
      'validation',
      `${hidden.map((key) => `input.${key}`).join(', ')} ${hidden.length === 1 ? 'is' : 'are'} supplied by Sim, not by the caller`
    )
  }

  const undeclared = Object.keys(args).filter((key) => !Object.hasOwn(params, key))
  if (undeclared.length === 0) return

  throw new OrchestrationError(
    'validation',
    `${toolId} does not accept ${undeclared.map((key) => `input.${key}`).join(', ')}`
  )
}

/**
 * Refuses a call missing a required parameter the caller was supposed to send.
 *
 * `visibility` is an editor-role concept: it says whether a value comes from a
 * human filling a block field (`user-only`), the agent block's model choosing an
 * argument (`llm-only`), either (`user-or-llm`), or neither (`hidden`). A direct
 * call has no editor and no agent block, so those roles collapse — the caller is
 * the only source there is. `createUserToolSchema`, which is what both this
 * endpoint and Copilot's `call_integration_tool` publish, already says as much
 * by omitting `hidden` and nothing else.
 *
 * So the rule here is not about roles: **Sim supplies it, or the caller must.**
 * `hidden` is skipped because Sim fills it from a resolved credential or a
 * hosted key — and `check-tool-param-reachability` is what makes that safe to
 * assume, since it fails any required `hidden` parameter without a declared
 * filler.
 *
 * Nothing else had checked these. `validateRequiredParametersAfterMerge` covers
 * `user-or-llm` alone, because on the workflow path the rest were validated
 * during serialization against the block fields holding them, and this path has
 * no serialization step. Omitting `zendesk_get_ticket`'s `subdomain` reached
 * Zendesk as `undefined` and came back a provider authentication failure — the
 * same undiagnosable shape this branch set out to remove.
 */
function assertRequiredCallerInputsPresent(
  tool: ExecutableToolConfig,
  toolId: string,
  params: Record<string, unknown>,
  resolvedParams: Record<string, unknown>,
  hasCredential: boolean
): void {
  // Which provider a call selects can hide behind a {{VAR}}, so the key gate reads resolved values.
  const hostedKeyParam = hostedKeyParamFor(tool, resolvedParams)
  // A saved credential fills these server-side; the caller does not pass them.
  const credentialSupplied = new Set(hasCredential ? tool.oauth?.credentialSuppliedParams : [])

  const missing = Object.entries(tool.params ?? {})
    .filter(([name, declaration]) => {
      if (!declaration?.required) return false
      if (declaration.visibility === 'hidden') return false
      if (name === hostedKeyParam) return false
      if (credentialSupplied.has(name)) return false
      const value = params[name]
      return value === undefined || value === null || value === ''
    })
    .map(([name]) => name)

  if (missing.length > 0) {
    throw new OrchestrationError(
      'validation',
      `${toolId} requires ${missing.map((name) => `input.${name}`).join(', ')}`
    )
  }
}

/**
 * Runs one code-defined tool for an authenticated caller.
 *
 * The public counterpart of what Copilot does through `call_integration_tool`,
 * and it cannot simply reuse that path's authorization. Copilot's gate is
 * applied when the tool *schemas* are built — `projectIntegrationToolsForViewer`
 * decides what the model is even told exists — so by the time a call reaches the
 * executor the id has already been vouched for. Here the caller types the id, so
 * the same two decisions have to be made against it, in this order:
 *
 * 1. Does a block this caller can see expose the tool at all? A tool behind an
 *    unrevealed preview or a kill-switched block answers `404`, never `403`,
 *    because a `403` would confirm it exists. This is the same predicate the
 *    catalog list and detail reads use, so a tool the catalog will not name
 *    cannot be run by naming it anyway.
 * 2. Does the workspace permit its integration? This one is `403` with
 *    `INTEGRATION_NOT_ALLOWED`: the built-in catalog is public, so the denial
 *    leaks nothing, and it is a decision an organization admin made and can
 *    reverse — which a `404` would hide.
 *
 * Everything after that is the executor's own: `@/tools` resolves the credential
 * under `enforceCredentialAccess`, injects a hosted API key where Sim supplies
 * one, applies the `deniedTools` denylist against the resolved id, and projects
 * secrets out of the result.
 *
 * Every call that dispatched is audited as `tool.executed`, reads included, so
 * an admin can answer who read a mailbox or a repository through a coding agent,
 * not only who changed something. `metadata.effect` separates reads from writes;
 * a tool without a declared effect counts as a write, as it does everywhere else.
 * A failed call is recorded too: a write the provider rejected may have partly
 * applied, and one Sim refused inside the run, such as a tool the admin denied,
 * is an attempt an admin needs to see. The error text is not kept, since a
 * provider or parser error can echo the caller's input. Inputs and outputs are
 * never copied into the entry; they can hold message bodies and secrets.
 */
export const executeToolForCaller = defineAuthorizedWorkspaceUseCase({
  operation: toolExecutionOperations.execute,
  resolveContext: ({ input }: { input: ExecuteToolInput }) =>
    loadCatalogWorkspaceContext(input.workspaceId),
  authorizationOptions: {
    delegation: { audience: TOOL_EXECUTION_DELEGATION_AUDIENCE, isWithinScope: () => true },
  },
  execute: async ({ principal, input, context }): Promise<ExecuteToolResult> => {
    const gate = await resolveCatalogGate(principal, context)

    /**
     * Resolved against an unrestricted gate so "no such tool" and "not permitted
     * here" stay separable. Reusing the caller's own gate would collapse a
     * denied integration into a 404 — the same answer an unrevealed preview
     * gets — and a member whose admin denied Slack would be told Slack does not
     * exist.
     */
    const owners = await resolveVisibleToolOwners({ ...gate, allowedIntegrations: null })
    const toolId = resolveVisibleToolId(input.toolId, owners)
    const owningBlockTypes = owners.get(toolId)
    if (!owningBlockTypes) {
      throw new OrchestrationError('not_found', 'Tool not found')
    }

    if (!owningBlockTypes.some((blockType) => isBlockTypeAllowed(blockType, gate))) {
      throw new ForbiddenOperationError(
        'INTEGRATION_NOT_ALLOWED',
        `${toolId} belongs to an integration this workspace does not permit`
      )
    }

    const tool = getTool(toolId)
    if (!tool) throw new OrchestrationError('not_found', 'Tool not found')
    assertNoUndeclaredInputs(tool, toolId, input.input)

    const selector = declaredCredentialSelector(tool)
    const requiresCredential =
      tool.oauth?.required === true || (selector !== undefined && tool.params[selector]?.required)
    if (requiresCredential && !input.credentialId) {
      throw new OrchestrationError(
        'validation',
        `credentialId is required: ${toolId} authenticates with a ${tool.oauth?.provider ?? 'connected'} credential`
      )
    }

    /**
     * What the executor will receive, minus `_context`. The credential lands
     * under the selector the tool declares, so a declared required
     * `oauthCredential` is satisfied by the top-level `credentialId` rather than
     * rejected as missing; a tool that declares none gets `credential`, which the
     * executor reads for OAuth resolution.
     */
    const callerParams: Record<string, unknown> = {
      ...input.input,
      ...(input.credentialId ? { [selector ?? 'credential']: input.credentialId } : {}),
    }
    const userId = principalUserId(principal)
    if (!userId) {
      throw new OrchestrationError('forbidden', 'Tool execution requires an acting user')
    }

    // A Copilot run's secret authority bounds every reference, as its own tools are bound.
    const secretAuthority = copilotInvocationSecretAuthority(principal)
    const resolvedCallerParams = await resolveUserOnlyReferences(
      tool,
      callerParams,
      userId,
      context.workspaceId,
      secretAuthority
    )
    assertRequiredCallerInputsPresent(
      tool,
      toolId,
      callerParams,
      resolvedCallerParams,
      Boolean(input.credentialId)
    )

    // The executor authorizes credentials with no workflow, so only this ties the credential
    // to the workspace whose allowedIntegrations and deniedTools govern the call.
    if (input.credentialId) {
      const access = await authorizeCredentialUseForAuth(
        { success: true, userId },
        {
          credentialId: input.credentialId,
          workspaceId: context.workspaceId,
          viaChat: isCopilotPrincipal(principal),
        }
      )
      if (!access.ok) {
        throw new OrchestrationError(
          'forbidden',
          access.error === CHAT_CREDENTIAL_NOT_SHARED
            ? CHAT_CREDENTIAL_NOT_SHARED
            : 'credentialId is not a credential you can use in this workspace'
        )
      }
    }

    const registry = mustClassifyContent(principal)
      ? new ResolvedSecretTraceRegistry([], { userId, workspaceId: context.workspaceId })
      : undefined

    const billingAttribution = await resolveBillingAttribution({
      actorUserId: userId,
      workspaceId: context.workspaceId,
    })

    /**
     * Admission before Sim's key is spent: metering runs only after the provider
     * has charged it. A BYOK workspace is gated too, since only the registry can
     * see that key — the same standing every workflow run is held to.
     */
    if (hostedKeyParamFor(tool, resolvedCallerParams)) {
      const usage = await checkExecutionUsageLimits(billingAttribution)
      if (usage.isExceeded) {
        throw new ToolUsageLimitExceededError(
          usage.message || 'Usage limit exceeded. Please upgrade your plan to continue.'
        )
      }
    }

    const params: Record<string, unknown> = {
      ...callerParams,
      _context: {
        userId,
        workspaceId: context.workspaceId,
        enforceCredentialAccess: true,
        /**
         * Explicit `{{VAR}}` only. The bare-name form the Copilot surface also
         * accepts reads any identifier-shaped value as a variable lookup, which
         * would silently swap a caller's literal secret for a different one.
         */
        envReferenceMode:
          secretAuthority?.secretActorUserId === null ? ('off' as const) : ('explicit' as const),
        ...(secretAuthority ? { secretMountPolicy: secretAuthority.secretMountPolicy } : {}),
        billingAttribution,
      },
    }

    /**
     * The ledger de-duplicates on `eventKey`, and the derived key is a hash of
     * actor, workspace, source and description — identical for every call to the
     * same tool. Without a per-call id `onConflictDoNothing` silently billed the
     * first hosted-key call and nothing after it. A workflow run has an
     * `executionId` to distinguish its rows; a direct call has nothing, so it
     * mints one.
     */
    const callId = generateId()

    const result = await executeRegistryTool(toolId, params, {
      resolvedSecretTraceRegistry: registry,
      signal: AbortSignal.timeout((input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000),
      operationContext: {
        /**
         * No workflow owns this call. The field is required because most
         * in-process tool operations run inside a run, and a direct API call
         * is one of the few that does not.
         */
        workflowId: '',
        callerPrincipal: principal,
        resolvedSecretTraceRegistry: registry,
        userId,
        governedUserId: userId,
        governedSubjectHoldsGrants: principalHoldsGrants(principal, userId),
        workspaceId: context.workspaceId,
        billingAttribution,
      },
    })

    /**
     * Only a successful call that spent Sim's key — and that verdict is the
     * registry's, not re-derived here.
     *
     * The registry decides whether Sim's key was used inside
     * `injectHostedKeyIfNeeded`, and a workspace or organization BYOK key is
     * one of the ways it decides *no*: the org's own key is injected and
     * `isUsingHostedKey` is false. A pre-dispatch derivation cannot see that
     * (it would need the BYOK lookup), so an earlier version of this gate
     * treated every omitted key as Sim's and was wrong for BYOK.
     *
     * The verdict does propagate, by one path: on a tool with `hosting`,
     * `output.cost` has a single writer, `applyHostedKeyCostToResult`, and it
     * runs only under `hostedKeyInfo.isUsingHostedKey && finalResult.success`.
     * So `hosting` present + success + cost present *is* "Sim's key paid".
     * `hosting` is checked because tools without it — `knowledge_upload_chunk`,
     * the enrichment runner — report their own cost in that field and are
     * metered elsewhere. That no hosted tool does the same is what
     * `check-tool-param-reachability` now pins.
     */
    if (result.success && tool.hosting) {
      await meterHostedKeySpend({
        callId,
        toolId,
        userId,
        workspaceId: context.workspaceId,
        billingAttribution,
        output: result.output,
      })
    }

    await admitWrittenContent(
      principal,
      registry
        ? [
            {
              kind: 'tool-result',
              id: callId,
              provenance: durableSecretProvenanceFromRegistry(registry, result),
              view: 'complete',
            },
          ]
        : []
    )

    return {
      toolId,
      status: result.success ? 'succeeded' : 'failed',
      output: result.output,
      error: result.success ? null : { message: result.error ?? `${toolId} did not succeed` },
    }
  },
  projectAudit: ({ input, result }) => {
    const tool = getTool(result.toolId)
    const toolName = tool?.name ?? result.toolId
    return {
      action: AuditAction.TOOL_EXECUTED,
      resourceType: AuditResourceType.TOOL,
      resourceId: result.toolId,
      resourceName: toolName,
      description: `Ran ${toolName}${result.status === 'failed' ? ' (failed)' : ''}`,
      metadata: {
        toolId: result.toolId,
        status: result.status,
        effect: tool?.effect === 'read' ? 'read' : 'write',
        ...(input.credentialId ? { credentialId: input.credentialId } : {}),
        ...(result.toolId === 'mcp_run_operation'
          ? { mcpServerId: input.input.server, mcpToolName: input.input.tool }
          : {}),
      },
    }
  },
})

/**
 * Charges hosted-key spend this call incurred.
 *
 * `@/tools` computes the cost and hands it back on `output.cost.total`, but it
 * writes no ledger row: a workflow run bills through the execution ledger and
 * Copilot bills through service receipts recorded by `recordServiceCost`, and
 * this surface is neither. Its own doc comment says so — "any new caller of
 * executeTool that is not Copilot must arrange its own metering" — and this is
 * that arrangement.
 *
 * The provider already ran and already charged Sim's key by the time this runs,
 * so a metering failure must not destroy the caller's result: it is logged for
 * reconciliation and the call still answers, the same choice
 * `applyHostedKeyCostToResult` makes one layer down.
 */
async function meterHostedKeySpend(args: {
  callId: string
  toolId: string
  userId: string
  workspaceId: string
  billingAttribution: Awaited<ReturnType<typeof resolveBillingAttribution>>
  output: Record<string, unknown> | undefined
}): Promise<void> {
  const cost = (args.output?.cost as { total?: unknown } | undefined)?.total
  if (typeof cost !== 'number' || !(cost > 0)) return

  const { billingEntity, billingPeriod } = toBillingContext(args.billingAttribution)
  try {
    await recordUsage({
      userId: args.userId,
      workspaceId: args.workspaceId,
      billingEntity,
      billingPeriod,
      entries: [
        {
          category: 'tool',
          source: 'api-tool',
          description: `Tool call: ${args.toolId}`,
          cost,
          eventKey: args.callId,
        },
      ],
    })
  } catch (error) {
    logger.error('Hosted-key metering failed; tool call succeeded unbilled', {
      toolId: args.toolId,
      workspaceId: args.workspaceId,
      cost,
      error: getErrorMessage(error),
    })
  }
}
