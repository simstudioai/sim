import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { isLoopbackIp, unwrapIpv6Brackets } from '@sim/security/ssrf'
import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { describeError, getErrorMessage, toError } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { filterUndefined, isPlainRecord, isRecordLike, toRecord } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { getBYOKKey } from '@/lib/api-key/byok'
import type { FunctionExecuteBody } from '@/lib/api/contracts'
import type { InternalSandboxProfile } from '@/lib/auth/internal'
import {
  BILLING_ATTRIBUTION_HEADER,
  type BillingAttributionSnapshot,
  serializeBillingAttributionHeader,
} from '@/lib/billing/core/attribution'
import {
  HostedKeyRequiresPaidPlanError,
  mayUseHostedKey,
} from '@/lib/billing/core/hosted-key-access'
import { isHosted } from '@/lib/core/config/env-flags'
import {
  findDatabaseQueryError,
  getUserFacingErrorMessage,
} from '@/lib/core/errors/database-query-error'
import {
  classifyFailure,
  failureLogLevel,
  inheritFailureMarks,
  logFailureOnce,
  markFailureKind,
  markFailureLogged,
} from '@/lib/core/errors/failure-log'
import { isRetryableNetworkError } from '@/lib/core/errors/retryable-infrastructure'
import {
  createTimeoutAbortController,
  DEFAULT_EXECUTION_TIMEOUT_MS,
  getMaxExecutionTimeout,
} from '@/lib/core/execution-limits'
import { getHostedKeyRateLimiter } from '@/lib/core/rate-limiter'
import {
  secureFetchWithPinnedIP,
  validateAndPinProxyUrl,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { REDACTED_MARKER } from '@/lib/core/security/redaction'
import { PlatformEvents } from '@/lib/core/telemetry'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { HttpError } from '@/lib/core/utils/http-error'
import { generateRequestId } from '@/lib/core/utils/request'
import {
  isPayloadSizeLimitError,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { getBaseUrl, getInternalApiBaseUrl } from '@/lib/core/utils/urls'
import { collectUserFilesById, isUserFile } from '@/lib/core/utils/user-file'
import { isSameOrigin } from '@/lib/core/utils/validation'
import { REJECTED_TOKEN_MINIMUM_AGE_MS } from '@/lib/credentials/token-request-resilience'
import { serializeCallChain, SIM_VIA_HEADER } from '@/lib/execution/call-chain'
import {
  INTERNAL_EXECUTION_DEADLINE_HEADER,
  serializeExecutionDeadlineHeader,
} from '@/lib/execution/deadline-header'
import { trackInFlightWork } from '@/lib/execution/in-flight-work'
import {
  addModelInputProvenanceToRequest,
  createModelInputProvenanceRequestMetadata,
  createPrivateSecretProvenanceRequestMetadata,
  markModelInputProjected,
} from '@/lib/execution/model-input-provenance'
import { isNonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import {
  inspectPrivateToolMetadataEnvelope,
  inspectPrivateToolMetadataResponseCapability,
  MAX_PRIVATE_TOOL_METADATA_OVERHEAD_BYTES,
  PRIVATE_SECRET_PROVENANCE_BUNDLE_V1,
  PRIVATE_SECRET_PROVENANCE_FIELD,
  PRIVATE_SECRET_PROVENANCE_HEADER,
  PRIVATE_TOOL_METADATA_REQUEST_HEADER,
  PRIVATE_TOOL_METADATA_RESPONSE_HEADER,
  type PrivateToolMetadataType,
  RESOLVED_SECRET_NAMES_DURABLE_FILES_METADATA_V2,
  RESOLVED_SECRET_NAMES_FIELD,
  RESOLVED_SECRET_NAMES_METADATA_V1,
  RESOLVED_SECRET_PROVENANCE_FIELD,
  RESOLVED_SECRET_PROVENANCE_METADATA_V1,
} from '@/lib/execution/private-tool-metadata'
import { executeFunctionTool } from '@/lib/internal/function/execute'
import { DEFAULT_GEMINI_STT_MODEL } from '@/lib/internal/stt/schema'
import { isDirectCredentialUse } from '@/lib/internal/tool-operations/direct-use'
import { createInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import {
  presentInternalToolOperationResult,
  storeInternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result.server'
import { getInternalToolOperationHandler } from '@/lib/internal/tool-operations/registry.server'
import { MAX_TOOL_RESPONSE_BODY_BYTES } from '@/lib/internal/tool-operations/response-limits'
import {
  type AuthorizedServiceAccountCredential,
  internalToolHoldsGrants,
  type InternalToolOperationContext,
} from '@/lib/internal/tool-operations/types'
import { DEFAULT_VISION_MODEL } from '@/lib/internal/vision/schema'
import {
  getRetryAfterMs,
  type HeaderReader,
  resolveRetryDelayMs,
} from '@/lib/knowledge/documents/utils'
import { hostedKeyMetrics } from '@/lib/monitoring/metrics'
import {
  assistantConnectedAccountTokenParam,
  projectAssistantConnectedAccountTool,
} from '@/lib/mothership/assistant/connected-account-tool'
import {
  recordServiceCost,
  recordServiceMeteringFailure,
} from '@/lib/mothership/billing/service-observer'
import {
  applySecretMountPolicy,
  filterSecretNamesByMountPolicy,
  type SecretMountPolicy,
} from '@/lib/mothership/secret-mount-policy'
import { SOURCE_READ_TOOLS } from '@/lib/mothership/sources/read-tools'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import type { CredentialTokenPayload } from '@/lib/oauth/token-resolution'
import {
  type ExemptionUse,
  withExemptionListener,
} from '@/lib/permission-groups/exemption-use.server'
import {
  governedSubjectHoldsGrants,
  governedSubjectUserId,
} from '@/lib/permission-groups/governed-subject'
import { asModelVendorId } from '@/lib/permission-groups/model-vendors'
import { assertPermissionsAllowed } from '@/lib/permission-groups/permission-check'
import type { SentToolWrite } from '@/lib/tool-execution/audit'
import { type FalAICostMetadata, isFalAICostSource } from '@/lib/tools/falai-pricing'
import { billUndeliveredFalAICost, scheduleFalAICostSettlement } from '@/lib/tools/falai-settlement'
import { resolveWorkspaceFileReference } from '@/lib/uploads/contexts/workspace/file-manager'
import { markWorkspaceFileSecretProvenanceUnknown } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import { getBlockTypesByToolName } from '@/blocks/registry'
import { isCustomTool, isMcpTool } from '@/executor/constants'
import { resolveSkillContent } from '@/executor/handlers/agent/skills-resolver'
import type { ExecutionContext, UserFile } from '@/executor/types'
import { resolveEnvVarReferences } from '@/executor/utils/reference-validation'
import { projectResolvedSecretDiagnosticContent } from '@/executor/utils/resolved-secret-content-projection'
import {
  isResolvedSecretTraceProvenanceV1,
  type ResolvedSecretTraceProvenanceV1,
  type ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'
import type { ErrorInfo } from '@/tools/error-extractors'
import { extractErrorMessage, redactErrorData } from '@/tools/error-extractors'
import { HostedKeyRateLimitedError, HostedKeyUnavailableError } from '@/tools/errors'
import { mcpRunOperationTool } from '@/tools/mcp/run-operation'
import {
  getOwnEnumerableDataEntries,
  prepareToolRequest,
  projectToolModelInputParams,
  readRequestedDeadline,
} from '@/tools/request-transport'
import { AWS_CREDENTIAL_OAUTH, AWS_SESSION_SIGNED_TOOL_IDS } from '@/tools/shared/saved-credentials'
import {
  answerCheckedMcpCall,
  answerUnsentCall,
  type CodeNetwork,
  codeNetworkFor,
  describeMcpToolRequest,
  describeToolRequest,
  unsentReadFor,
  unsentWriteFor,
} from '@/tools/side-effects'
import type {
  BYOKProviderId,
  CredentialParamSource,
  ExecutableToolConfig,
  InternalToolConfig,
  ToolConfig,
  ToolDefinition,
  ToolHostingPricing,
  ToolResponse,
  ToolRetryConfig,
} from '@/tools/types'
import { isInternalToolConfig } from '@/tools/types'
import { getTool, validateRequiredParametersAfterMerge } from '@/tools/utils'
import { getToolAsync } from '@/tools/utils.server'

const logger = createLogger('Tools')
const PRIVATE_TOOL_METADATA_ERROR_MESSAGE = 'Internal tool response metadata could not be verified'
const INTERNAL_DATABASE_ERROR_MESSAGE =
  'An internal error occurred while executing the tool. Please try again.'

function projectToolLogMetadata(
  metadata: Record<string, unknown>,
  registry: ResolvedSecretTraceRegistry | undefined,
  structuralFallback: Record<string, unknown>,
  structuralOnly = false
): Record<string, unknown> {
  if (structuralOnly) return { ...structuralFallback, redacted: true }
  if (!registry) return metadata

  const projection = projectResolvedSecretDiagnosticContent(metadata, registry)
  return projection.safe && isPlainRecord(projection.value)
    ? projection.value
    : { ...structuralFallback, redacted: true }
}

/**
 * Which environment-variable reference forms a caller's `user-only` params may use.
 *
 * Split out of `copilotToolExecution` because the two questions are not the same
 * one. `explicit-and-bare` also reads a bare identifier as a variable name when a
 * variable by that name exists, which is right for a model that improvises
 * reference syntax and wrong for a caller that types the value: a real credential
 * matching the identifier pattern and colliding with a variable name would be
 * silently swapped for a different secret. A surface picks the form it can
 * defend rather than inheriting the model's.
 */
export type ToolEnvReferenceMode = 'off' | 'explicit' | 'explicit-and-bare'

interface ToolExecutionScope {
  workspaceId?: string
  workflowId?: string
  userId?: string
  executionId?: string
  callChain?: string[]
  isDeployedContext?: boolean
  enforceCredentialAccess?: boolean
  copilotToolExecution?: boolean
  envReferenceMode?: ToolEnvReferenceMode
  /** A Copilot turn's secret allowlist; names outside it never resolve into a param. */
  secretMountPolicy?: SecretMountPolicy
  billingAttribution?: BillingAttributionSnapshot
}

function resolveToolScope(
  params: Record<string, unknown>,
  executionContext?: ExecutionContext
): ToolExecutionScope {
  const ctx = params._context as Record<string, unknown> | undefined
  return {
    workspaceId: (executionContext?.workspaceId ?? ctx?.workspaceId) as string | undefined,
    workflowId: (executionContext?.workflowId ?? ctx?.workflowId) as string | undefined,
    userId: (executionContext?.userId ?? ctx?.userId) as string | undefined,
    executionId: (executionContext?.executionId ?? ctx?.executionId) as string | undefined,
    callChain: (executionContext?.callChain ?? ctx?.callChain) as string[] | undefined,
    isDeployedContext: (executionContext?.isDeployedContext ?? ctx?.isDeployedContext) as
      boolean | undefined,
    enforceCredentialAccess: (executionContext?.enforceCredentialAccess ??
      ctx?.enforceCredentialAccess) as boolean | undefined,
    copilotToolExecution: (executionContext?.copilotToolExecution ?? ctx?.copilotToolExecution) as
      boolean | undefined,
    /**
     * Defaults to what the surface's other flag already implied, so every
     * existing caller keeps its behavior: Copilot resolves both forms, and a
     * workflow run resolves neither because the executor substitutes variables
     * before a tool ever sees them.
     */
    envReferenceMode:
      (ctx?.envReferenceMode as ToolEnvReferenceMode | undefined) ??
      ((executionContext?.copilotToolExecution ?? ctx?.copilotToolExecution)
        ? 'explicit-and-bare'
        : 'off'),
    secretMountPolicy: ctx?.secretMountPolicy as SecretMountPolicy | undefined,
    billingAttribution: (executionContext?.metadata.billingAttribution ??
      ctx?.billingAttribution) as BillingAttributionSnapshot | undefined,
  }
}

function createInternalToolOperationContext(
  context: ExecutionContext
): InternalToolOperationContext {
  const governed = governedSubjectUserId(context.userId, context)
  return {
    workflowId: context.workflowId,
    workspaceId: context.workspaceId,
    executionId: context.executionId,
    userId: context.userId,
    governedUserId: governed ?? null,
    governedSubjectHoldsGrants: governed
      ? governedSubjectHoldsGrants(governed, context, false)
      : false,
    executorDelegationOrigin: context.executorDelegationOrigin,
    mcpBlockId: context.mcpBlockId,
    copilotToolExecution: context.copilotToolExecution,
    billingAttribution: context.metadata.billingAttribution,
    callChain: context.callChain,
    resolvedSecretTraceRegistry: context.resolvedSecretTraceRegistry,
    largeValueExecutionIds: context.largeValueExecutionIds,
    largeValueKeys: context.largeValueKeys,
    fileKeys: context.fileKeys,
    allowLargeValueWorkflowScope: context.allowLargeValueWorkflowScope,
  }
}

/**
 * The operation context of an MCP call a run's side-effect policy holds back: authorized and
 * checked against the server's tools as a live call is, then answered without being sent.
 */
function checkOnlyContext(
  context: InternalToolOperationContext | undefined
): InternalToolOperationContext {
  return { ...(context ?? { workflowId: '' }), checkOnly: true }
}

function toUserFileFromWorkspaceRecord(record: {
  id: string
  name: string
  path: string
  url?: string
  size: number
  type: string
  key: string
  currentVersion?: number
}): UserFile {
  return {
    id: record.id,
    name: record.name,
    url: record.url ?? record.path,
    size: record.size,
    type: record.type,
    key: record.key,
    context: 'workspace',
    // Only a record read together with its version carries one; see resolveWorkspaceFileReference.
    ...(record.currentVersion === undefined ? {} : { version: record.currentVersion }),
  }
}

/**
 * Files this execution has already produced or consumed, indexed by id.
 *
 * Seeded from prior block outputs and extended as each tool result is processed,
 * so a file an agent saw earlier in the same turn resolves even though it exists
 * in no block state and no workspace row.
 */
function getExecutionFileIndex(executionContext?: ExecutionContext): Map<string, UserFile> {
  if (!executionContext) return new Map()
  if (!executionContext.executionFilesById) {
    executionContext.executionFilesById = collectUserFilesById(
      Object.fromEntries(executionContext.blockStates ?? new Map())
    )
  }
  return executionContext.executionFilesById
}

/** Registers files a tool just produced so a later call can name them by id. */
function recordExecutionFiles(
  executionContext: ExecutionContext | undefined,
  value: unknown
): void {
  if (!executionContext) return
  const index = getExecutionFileIndex(executionContext)
  for (const [id, file] of collectUserFilesById(value)) {
    // First occurrence wins, matching collectUserFilesById, so a file echoed
    // through several results keeps one record.
    if (!index.has(id)) index.set(id, file)
  }
}

async function resolveFileReference(
  value: unknown,
  scope: ToolExecutionScope,
  paramId: string,
  executionContext?: ExecutionContext
): Promise<UserFile | unknown> {
  if (isUserFile(value)) {
    return value
  }

  const referenceId =
    typeof value === 'string'
      ? value
      : value &&
          typeof value === 'object' &&
          typeof (value as Record<string, unknown>).id === 'string'
        ? ((value as Record<string, unknown>).id as string)
        : null

  if (!referenceId) {
    return value
  }

  // Tried before the workspace lookup because an execution-scoped file — a tool
  // result from earlier in this run — has no workspace row to find.
  const executionFile = getExecutionFileIndex(executionContext).get(referenceId)
  if (executionFile) {
    return executionFile
  }

  if (!scope.workspaceId) {
    throw new Error(`Missing workspaceId while resolving file parameter "${paramId}"`)
  }

  const fileRecord = await resolveWorkspaceFileReference(scope.workspaceId, referenceId)
  if (!fileRecord) {
    throw new Error(
      `Could not resolve file reference "${referenceId}" for parameter "${paramId}". Pass a file id from an earlier tool result, or a canonical workspace file id.`
    )
  }

  const resolvedFile = toUserFileFromWorkspaceRecord(fileRecord)
  if (!value || typeof value !== 'object') {
    return resolvedFile
  }

  const candidate = value as Record<string, unknown>
  return {
    ...resolvedFile,
    context: typeof candidate.context === 'string' ? candidate.context : resolvedFile.context,
    base64: typeof candidate.base64 === 'string' ? candidate.base64 : undefined,
  }
}

/**
 * Hydrates file params supplied by reference into full file objects.
 *
 * Runs on every surface, not just Copilot: a model cannot synthesize the `key`
 * and `url` a file object carries, so by-reference is the only way any model can
 * pass one. Resolution merely selects a file — the read itself is still
 * authorized downstream, so naming an id grants nothing on its own.
 */
async function normalizeFileParams(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  scope: ToolExecutionScope,
  executionContext?: ExecutionContext
): Promise<void> {
  for (const [paramId, paramDef] of Object.entries(tool.params || {})) {
    const paramType = paramDef?.type
    const currentValue = params[paramId]
    if (currentValue === undefined || currentValue === null) {
      continue
    }

    if (paramType === 'file') {
      params[paramId] = await resolveFileReference(currentValue, scope, paramId, executionContext)
      continue
    }

    if (paramType === 'file[]') {
      const values = Array.isArray(currentValue) ? currentValue : [currentValue]
      params[paramId] = await Promise.all(
        values.map((item) => resolveFileReference(item, scope, paramId, executionContext))
      )
    }
  }
}

/**
 * Resolves whole-value {{ENV_VAR}} references in user-only params, for the
 * surfaces whose {@link ToolEnvReferenceMode} asks for it.
 *
 * Neither surface that uses it should be holding the secret. Chat agents never
 * see secret values (the workspace VFS exposes env var names only), and an API
 * caller writing a tool call into a script or a CI step would otherwise put a
 * live credential on the command line. Workflow runs resolve these in the
 * executor, and this is the equivalent step for direct tool calls, delegating
 * to the executor's resolver so every path shares one set of reference
 * semantics. Resolution is deliberately restricted to params declared
 * `visibility: 'user-only'` (API keys and other operator-supplied secrets) and
 * to values that are exactly one reference, so LLM-writable params (URLs,
 * headers, bodies) can never be used to extract secret values.
 *
 * Mutates only the given params object — callers pass the per-execution copy,
 * never the copilot-side tool-call state, so decrypted values cannot leak
 * into failure logs or persisted chat state.
 */
async function resolveToolEnvReferences(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  scope: ToolExecutionScope,
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
): Promise<void> {
  const mode = scope.envReferenceMode ?? 'off'
  if (mode === 'off') {
    return
  }

  // `{{NAME}}` is the one explicit reference form, so a missing variable is a
  // hard error. Anything else is a literal and goes upstream verbatim, which is
  // what lets a caller pass a real secret in the same field.
  //
  // Models improvise reference syntax: after `{{NAME}}`, the bare variable name
  // is the common fallback, and sent upstream as the literal credential it
  // fails with an undiagnosable 401. So under
  // `explicit-and-bare` a bare name is a reference too, but only when a variable
  // by that exact name exists (`soft`), since plenty of real API keys match the
  // identifier pattern. `$NAME` is deliberately NOT a reference — real
  // credentials can start with `$`, and a secret must never be reinterpreted as
  // a lookup.
  const pending: Array<{ paramId: string; value: string; soft?: boolean }> = []
  for (const [paramId, paramDef] of Object.entries(tool.params || {})) {
    if (paramDef?.visibility !== 'user-only') continue
    const value = params[paramId]
    if (typeof value !== 'string') continue
    if (value.startsWith('{{') && value.endsWith('}}')) {
      pending.push({ paramId, value })
      continue
    }
    if (mode === 'explicit-and-bare' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
      pending.push({ paramId, value: `{{${value}}}`, soft: true })
    }
  }

  if (pending.length === 0) {
    return
  }

  if (!scope.userId) {
    throw new Error(
      `Cannot resolve environment variable reference in parameter "${pending[0].paramId}" without an authenticated user context.`
    )
  }

  const completePendingActivation = resolvedSecretTraceRegistry?.beginPendingActivation()
  try {
    const environmentScope = { userId: scope.userId, workspaceId: scope.workspaceId }
    const { getEffectiveEnvironmentSnapshot } = await import('@/lib/environment/utils')
    const environment = await getEffectiveEnvironmentSnapshot(scope.userId, scope.workspaceId)
    const availableEnvVars = {
      ...environment.personalDecrypted,
      ...environment.workspaceDecrypted,
    }
    const envVars = Object.fromEntries(
      filterSecretNamesByMountPolicy(Object.keys(availableEnvVars), scope.secretMountPolicy).map(
        (name) => [name, availableEnvVars[name]]
      )
    )

    for (const { paramId, value, soft } of pending) {
      const missingKeys: string[] = []
      const resolved = resolveEnvVarReferences(value, envVars, {
        allowEmbedded: false,
        missingKeys,
        onResolved: (name, resolvedValue) => {
          resolvedSecretTraceRegistry?.recordResolvedFromEnvironment(
            name,
            resolvedValue,
            { ...environment, scope: environmentScope },
            { path: [paramId], propagated: true }
          )
        },
      })
      if (missingKeys.length > 0) {
        // A bare name that matches no variable is treated as the literal
        // credential it probably is; only explicit reference forms error.
        if (soft) continue
        if (Object.hasOwn(availableEnvVars, missingKeys[0])) {
          applySecretMountPolicy(missingKeys, scope.secretMountPolicy)
        }
        const scopeHint = scope.workspaceId
          ? ''
          : ' (no workspace context — only personal variables are available here)'
        throw new Error(
          `Environment variable "${missingKeys[0]}" referenced by parameter "${paramId}" was not found${scopeHint}. ` +
            `Check environment/variables.json for available variable names.`
        )
      }
      params[paramId] = resolved as string
      resolvedSecretTraceRegistry?.recordResolvedInputProjection(
        [paramId],
        resolved as string,
        value
      )
    }
  } finally {
    completePendingActivation?.()
  }
}

function readExplicitCredentialSelector(params: Record<string, unknown>): string | undefined {
  for (const key of ['credentialId', 'oauthCredential', 'credential'] as const) {
    const value = params[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return undefined
}

function normalizeCopilotCredentialParams(params: Record<string, unknown>): void {
  const credentialId = typeof params.credentialId === 'string' ? params.credentialId.trim() : ''
  if (credentialId && !params.credential && !params.oauthCredential) {
    params.credential = credentialId
  }
}

/**
 * Whether this deployment and these params let Sim's hosted key fill
 * `tool.hosting.apiKeyParam`, the gate {@link injectHostedKeyIfNeeded} opens with.
 */
function hostedKeyMayFill(tool: ToolDefinition, params: Record<string, unknown>): boolean {
  if (!isHosted || !tool.hosting) return false
  return !tool.hosting.enabled || tool.hosting.enabled(params)
}

function enforceCopilotCredentialSelection(
  toolId: string,
  tool: ToolDefinition,
  params: Record<string, unknown>,
  scope: ToolExecutionScope
): void {
  if (!scope.copilotToolExecution || !tool.oauth) {
    return
  }

  if (readExplicitCredentialSelector(params)) {
    return
  }

  const toolLabel = tool.name || toolId
  if (!tool.oauth.required) {
    // Copilot's schema lets credentialId stand in for these, so it no longer requires them.
    const missing = (tool.oauth.credentialSuppliedParams ?? []).filter(
      (paramId) =>
        tool.params[paramId]?.required &&
        !(paramId === tool.hosting?.apiKeyParam && hostedKeyMayFill(tool, params)) &&
        (params[paramId] === undefined || params[paramId] === null || params[paramId] === '')
    )
    if (missing.length > 0) {
      throw new Error(
        `${toolLabel} needs credentialId (a saved ${tool.oauth.provider} credential) or ${missing.join(', ')}.`
      )
    }
    return
  }

  throw new Error(
    `Copilot must pass credentialId for ${toolLabel}. Run \`credentials list\` and pass the exact credentialId for provider "${tool.oauth.provider}".`
  )
}

/**
 * One ciphertext per account secret for the life of a run, keyed by the run's registry lineage
 * and the secret's digest so no plaintext is held. Encryption is randomized and a registry keys
 * entries by ciphertext, so re-encrypting a token in every block or tool call's fork would add an
 * entry per call until a long run hit its provenance capacity. Held weakly, the ciphertexts go
 * with the run.
 */
const credentialSecretCiphertexts = new WeakMap<object, Map<string, Promise<string>>>()

/** Encrypts account secrets into a provenance envelope a registry can import. */
async function credentialSecretProvenance(
  tokens: readonly (string | undefined)[],
  registry: ResolvedSecretTraceRegistry
): Promise<ResolvedSecretTraceProvenanceV1> {
  const { encryptSecret } = await import('@/lib/core/security/encryption')
  const ciphertexts = credentialSecretCiphertexts.get(registry.lineage) ?? new Map()
  credentialSecretCiphertexts.set(registry.lineage, ciphertexts)
  const secrets = [...new Set(tokens.filter((token): token is string => Boolean(token)))]
  const entries = await Promise.all(
    secrets.map(async (token) => {
      const digest = sha256Hex(token)
      let ciphertext = ciphertexts.get(digest)
      if (!ciphertext) {
        ciphertext = encryptSecret(token).then(({ encrypted }) => encrypted)
        ciphertexts.set(digest, ciphertext)
        ciphertext.catch(() => ciphertexts.delete(digest))
      }
      return { encryptedValue: await ciphertext }
    })
  )
  return { version: 1, complete: true, entries }
}

/** Protects only the account secrets resolved for this Assistant call, including provider reflections. */
async function registerAssistantCredentialSecrets(
  registry: ResolvedSecretTraceRegistry | undefined,
  tokens: readonly (string | undefined)[]
): Promise<void> {
  if (typeof window !== 'undefined' || !registry) {
    throw new Error('Assistant credential use requires a trusted secret projection registry')
  }
  const provenance = await credentialSecretProvenance(tokens, registry)
  const imported = await registry.importProvenance(provenance, {
    trusted: true,
    anonymous: true,
    origin: 'tools.assistantCredentials',
  })
  if (!imported || !registry.isComplete()) {
    throw new Error('Assistant account secrets could not be protected before execution')
  }
}

/**
 * Protects the account secrets a workflow run's tool call resolved, so a provider that echoes
 * them back is masked in model input, logs and outputs like the run's other secrets.
 *
 * Unlike the Assistant's, a failure does not fail the tool call: it latches the registry, which
 * makes every later model call refuse, so an untracked token still never reaches a model. A
 * registry already latched is refusing for the same reason and is left as it is.
 */
async function registerRunCredentialSecrets(
  registry: ResolvedSecretTraceRegistry | undefined,
  tokens: readonly (string | undefined)[]
): Promise<void> {
  if (!registry || registry.isPermanentlyIncomplete()) return
  let imported = false
  try {
    const provenance = await credentialSecretProvenance(tokens, registry)
    imported = await registry.tryImportProvenance([provenance], {
      trusted: true,
      anonymous: true,
      origin: 'tools.runCredentials',
    })
  } catch {}
  if (!imported) {
    registry.markIncomplete('credential-secret-registration-failed', {
      origin: 'tools.runCredentials',
    })
  }
}

/** Result from hosted key injection */
interface HostedKeyInjectionResult {
  isUsingHostedKey: boolean
  envVarName?: string
}

const CREDENTIAL_FIELD_LABELS: Record<CredentialParamSource, string> = {
  accessToken: 'a token',
  domain: 'a host',
  providerWorkspaceId: 'a workspace ID',
  applicationKey: 'an application key',
}

/**
 * Fills the params a saved credential supplies (`oauth.credentialParams`) from
 * the resolved credential. Runs only after authorization, overwrites any value
 * the caller or model supplied, and fails closed when the credential lacks a
 * mapped field rather than sending a request without it, unless the policy
 * names that param optional, which is then cleared instead.
 */
function applyCredentialParams(
  tool: ToolDefinition,
  credential: CredentialTokenPayload,
  params: Record<string, unknown>
): void {
  for (const [param, source] of Object.entries(tool.oauth?.credentialParams ?? {})) {
    const value = credential[source]
    if (typeof value !== 'string' || value.length === 0) {
      if (tool.oauth?.optionalCredentialParams?.includes(param)) {
        params[param] = undefined
        continue
      }
      throw new Error(
        `${tool.name} needs a saved credential with ${CREDENTIAL_FIELD_LABELS[source]}`
      )
    }
    params[param] = value
  }
}

/**
 * Inject hosted API key if tool supports it and user didn't provide one.
 * Checks BYOK workspace keys first, refuses Sim's key to a payer without paid access, then uses the
 * HostedKeyRateLimiter for round-robin key selection.
 * Returns whether a hosted (billable) key was injected and which env var it came from.
 *
 * `drawKey: false` is a call that will not be sent (a run's side-effect policy answers it): it
 * passes every check a sent call does but draws no key, so it spends no rate-limit slot, and its
 * key param holds the redaction marker instead.
 */
async function injectHostedKeyIfNeeded(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  executionContext: ExecutionContext | undefined,
  requestId: string,
  signal: AbortSignal | undefined,
  { drawKey }: { drawKey: boolean }
): Promise<HostedKeyInjectionResult> {
  if (!tool.hosting || !hostedKeyMayFill(tool, params)) return { isUsingHostedKey: false }

  const { envKeyPrefix, apiKeyParam, byokProviderId, rateLimit } = tool.hosting
  // A selected saved credential supplies this key; Sim's key must never stand in for it.
  if (
    (params.credential || params.oauthCredential) &&
    tool.oauth?.credentialSuppliedParams?.includes(apiKeyParam)
  ) {
    return { isUsingHostedKey: false }
  }
  const userProvidedKey = params[apiKeyParam]
  if (typeof userProvidedKey === 'string' && userProvidedKey.trim().length > 0) {
    return { isUsingHostedKey: false }
  }

  const { workspaceId, userId, workflowId, billingAttribution } = resolveToolScope(
    params,
    executionContext
  )

  if (byokProviderId && workspaceId) {
    const byokResult = await getBYOKKey(workspaceId, byokProviderId as BYOKProviderId, { signal })
    if (byokResult) {
      params[apiKeyParam] = byokResult.apiKey
      logger.info(`Using BYOK key for ${tool.id}`, { requestId })
      return { isUsingHostedKey: false }
    }
  }

  const { refuseTrials } = tool.hosting
  if (!(await mayUseHostedKey(workspaceId, billingAttribution, { refuseTrials }))) {
    throw new HostedKeyRequiresPaidPlanError(tool.name, { refuseTrials })
  }

  if (!drawKey) {
    params[apiKeyParam] = REDACTED_MARKER
    return { isUsingHostedKey: false }
  }

  const rateLimiter = getHostedKeyRateLimiter()
  const provider = byokProviderId || tool.id
  const billingActorId = workspaceId

  if (!billingActorId) {
    logger.error('No workspace ID available for hosted key rate limiting', { requestId })
    return { isUsingHostedKey: false }
  }

  const acquireResult = await rateLimiter.acquireKey(
    provider,
    envKeyPrefix,
    rateLimit,
    billingActorId,
    executionContext?.abortSignal
  )

  if (!acquireResult.success && acquireResult.billingActorRateLimited) {
    logger.warn(`Billing actor ${billingActorId} rate limited for ${tool.id}`, {
      requestId,
      provider,
      retryAfterMs: acquireResult.retryAfterMs,
    })

    PlatformEvents.hostedKeyUserThrottled({
      toolId: tool.id,
      reason: 'billing_actor_limit',
      provider,
      retryAfterMs: acquireResult.retryAfterMs ?? 0,
      userId,
      workspaceId,
      workflowId,
    })

    throw new HostedKeyRateLimitedError(
      acquireResult.error || `Rate limit exceeded for ${tool.id}`,
      acquireResult.retryAfterMs
    )
  }

  if (!acquireResult.success) {
    logger.error(`No hosted keys configured for ${tool.id}: ${acquireResult.error}`, { requestId })
    throw new HostedKeyUnavailableError(
      acquireResult.error || `No hosted keys configured for ${tool.id}`
    )
  }

  params[apiKeyParam] = acquireResult.key
  params.__usingHostedKey = true
  logger.info(`Using hosted key for ${tool.id} (${acquireResult.envVarName})`, {
    requestId,
    keyIndex: acquireResult.keyIndex,
    provider,
  })

  return {
    isUsingHostedKey: true,
    envVarName: acquireResult.envVarName,
  }
}

/**
 * Re-acquire a hosted key after upstream-429 retries have been exhausted. Calls
 * `acquireKey` (which now blocks on the per-workspace bucket) and re-injects the
 * fresh key into `params`. Returns false if no key could be obtained — caller
 * should re-throw the original upstream 429.
 *
 * Does not consult BYOK. We only enter this path from inside the hosted-key
 * branch of `executeTool`, so BYOK has already been ruled out for this call.
 */
async function reacquireHostedKey(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  executionContext: ExecutionContext | undefined,
  requestId: string
): Promise<string | null> {
  if (!tool.hosting) return null
  const { envKeyPrefix, apiKeyParam, byokProviderId, rateLimit } = tool.hosting
  const { workspaceId } = resolveToolScope(params, executionContext)
  if (!workspaceId) return null

  const provider = byokProviderId || tool.id
  const acquireResult = await getHostedKeyRateLimiter().acquireKey(
    provider,
    envKeyPrefix,
    rateLimit,
    workspaceId,
    executionContext?.abortSignal
  )

  if (!acquireResult.success || !acquireResult.key) {
    logger.warn(
      `Re-acquire of hosted key for ${tool.id} failed: ${acquireResult.error ?? 'unknown'}`,
      { requestId }
    )
    return null
  }

  params[apiKeyParam] = acquireResult.key
  logger.info(
    `Re-acquired hosted key for ${tool.id} (${acquireResult.envVarName}) after upstream throttling`,
    { requestId }
  )
  return acquireResult.envVarName ?? 'unknown'
}

/**
 * Check if an error is a rate limit (throttling) or quota exhaustion error.
 * Some providers (e.g. Perplexity) return 401/403 with "insufficient_quota"
 * instead of the standard 429, so we also inspect the error message.
 */
function isRateLimitError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const status = (error as { status?: number }).status
    if (status === 429 || status === 503) return true

    if (status === 401 || status === 403) {
      const message = ((error as { message?: string }).message || '').toLowerCase()
      if (message.includes('quota') || message.includes('rate limit')) {
        return true
      }
    }
  }
  return false
}

/**
 * Map a thrown tool error to a hosted-key failure reason for metrics. Mirrors
 * `isRateLimitError`: some providers signal quota/rate-limit via 401/403 with a
 * descriptive message, so those count as `rate_limited`, not `auth`.
 */
function classifyHostedKeyFailure(error: unknown): 'rate_limited' | 'auth' | 'other' {
  const status = (error as { status?: number } | null)?.status
  if (status === 429 || status === 503) return 'rate_limited'
  if (status === 401 || status === 403) {
    const message = ((error as { message?: string } | null)?.message ?? '').toLowerCase()
    if (message.includes('quota') || message.includes('rate limit')) return 'rate_limited'
    return 'auth'
  }
  return 'other'
}

/** Context for retry with rate limit tracking */
interface RetryContext {
  requestId: string
  toolId: string
  provider: string
  envVarName: string
  executionContext?: ExecutionContext
  /**
   * Optional callback invoked after the local exponential backoff has been exhausted by
   * upstream 429s. Should re-enter the per-workspace hosted-key queue (which now blocks
   * on the bucket) and return a fresh execution thunk bound to the newly acquired key.
   * If the callback returns null, we give up and re-throw the last error.
   */
  reacquireAfterRetriesExhausted?: () => Promise<(() => Promise<unknown>) | null>
}

/**
 * Execute a function with exponential backoff retry for rate limiting errors.
 * Only used for hosted key requests. Tracks rate limit events via telemetry.
 *
 * On terminal upstream 429, optionally re-enters the hosted-key queue (which waits for
 * the per-workspace bucket to refill) and retries once with a freshly acquired key.
 * This handles the case where the upstream provider's limit is tighter than ours — we
 * re-queue the call instead of surfacing the error.
 */
async function executeWithRetry<T>(
  fn: () => Promise<T>,
  context: RetryContext,
  maxRetries = 3,
  baseDelayMs = 1000
): Promise<T> {
  const {
    requestId,
    toolId,
    provider,
    envVarName,
    executionContext,
    reacquireAfterRetriesExhausted,
  } = context
  let lastError: unknown

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error

      if (!isRateLimitError(error) || attempt === maxRetries) {
        if (isRateLimitError(error) && attempt === maxRetries) {
          if (reacquireAfterRetriesExhausted) {
            try {
              const requeued = await reacquireAfterRetriesExhausted()
              if (requeued) {
                logger.warn(
                  `Upstream retries exhausted for ${toolId} (${envVarName}); re-queued and retrying once with fresh key`,
                  { requestId }
                )
                return (await requeued()) as T
              }
            } catch (requeueError) {
              logger.error(`Re-queue after exhausted upstream retries failed for ${toolId}`, {
                requestId,
                error: toError(requeueError).message,
              })
            }
          }

          PlatformEvents.hostedKeyUserThrottled({
            toolId,
            reason: 'upstream_retries_exhausted',
            provider,
            userId: executionContext?.userId,
            workspaceId: executionContext?.workspaceId,
            workflowId: executionContext?.workflowId,
          })
        }
        throw error
      }

      const delayMs = backoffWithJitter(attempt + 1, null, { baseMs: baseDelayMs })

      PlatformEvents.hostedKeyRateLimited({
        toolId,
        envVarName,
        attempt: attempt + 1,
        maxRetries,
        delayMs,
        userId: executionContext?.userId,
        workspaceId: executionContext?.workspaceId,
        workflowId: executionContext?.workflowId,
      })

      logger.warn(
        `Rate limited for ${toolId} (${envVarName}), retrying in ${delayMs}ms (attempt ${attempt + 1}/${maxRetries})`,
        { requestId }
      )
      await sleep(delayMs)
    }
  }

  throw lastError
}

/** Result from cost calculation */
interface ToolCostResult {
  cost: number
  metadata?: Record<string, unknown>
}

/**
 * Rejects a cost that cannot be billed. `NaN` would silently vanish from every
 * downstream sum and `Infinity` would poison the ledger, so a pricing bug must
 * surface as a metering failure instead of a corrupt charge.
 */
function assertBillableCost(cost: unknown, toolId: string): number {
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
    throw new Error(`Hosted-key pricing for ${toolId} produced an unusable cost: ${String(cost)}`)
  }
  return cost
}

/**
 * Calculate cost based on pricing model
 */
function calculateToolCost(
  pricing: ToolHostingPricing,
  params: Record<string, unknown>,
  response: Record<string, unknown>,
  toolId: string
): ToolCostResult {
  switch (pricing.type) {
    case 'per_request':
      return { cost: assertBillableCost(pricing.cost, toolId) }

    case 'custom': {
      const result = pricing.getCost(params, response)
      if (typeof result === 'number') {
        return { cost: assertBillableCost(result, toolId) }
      }
      return { ...result, cost: assertBillableCost(result.cost, toolId) }
    }

    default: {
      const exhaustiveCheck: never = pricing
      throw new Error(`Unknown pricing type: ${(exhaustiveCheck as ToolHostingPricing).type}`)
    }
  }
}

interface HostedKeyCostResult {
  cost: number
  metadata?: Record<string, unknown>
}

/**
 * Calculate hosted-key cost for a tool execution.
 *
 * Returns the cost and its metadata for the caller to attach to the tool
 * output. It does NOT write a usage-ledger row: the only `usageLog` insert is
 * `recordUsage` in `lib/billing/core/usage-log.ts`, which nothing on this path
 * calls. Under `copilotToolExecution`, `applyHostedKeyCostToResult` meters it
 * with `recordServiceCost` inside `withToolServiceMeter`
 * (`lib/mothership/request/tools/executor.ts`), which sends a receipt to the
 * worker's `/api/billing/services`. Any new caller of `executeTool` that is not
 * Copilot must arrange its own metering.
 */
async function processHostedKeyCost(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  response: Record<string, unknown>,
  requestId: string
): Promise<HostedKeyCostResult> {
  if (!tool.hosting?.pricing) {
    return { cost: 0 }
  }

  const { cost, metadata } = calculateToolCost(tool.hosting.pricing, params, response, tool.id)

  if (cost <= 0) return { cost: 0, metadata }

  logger.debug(`Hosted key cost for ${tool.id}: $${cost}`, metadata ? { metadata } : {}, {
    requestId,
  })

  return { cost, metadata }
}

/**
 * Report custom dimension usage after successful hosted-key tool execution.
 * Only applies to tools with `custom` rate limit mode. Fires and logs;
 * failures here do not block the response since execution already succeeded.
 */
async function reportCustomDimensionUsage(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  response: Record<string, unknown>,
  executionContext: ExecutionContext | undefined,
  requestId: string
): Promise<void> {
  if (tool.hosting?.rateLimit.mode !== 'custom') return
  const { workspaceId: billingActorId } = resolveToolScope(params, executionContext)
  if (!billingActorId) return

  const rateLimiter = getHostedKeyRateLimiter()
  const provider = tool.hosting.byokProviderId || tool.id

  try {
    const result = await rateLimiter.reportUsage(
      provider,
      billingActorId,
      tool.hosting.rateLimit,
      params,
      response
    )

    for (const dim of result.dimensions) {
      if (!dim.allowed) {
        logger.warn(`Dimension ${dim.name} overdrawn after ${tool.id} execution`, {
          requestId,
          consumed: dim.consumed,
          tokensRemaining: dim.tokensRemaining,
        })
      }
    }
  } catch (error) {
    logger.error(`Failed to report custom dimension usage for ${tool.id}:`, error, { requestId })
  }
}

/**
 * Strips internal fields (keys starting with `__`) from tool output before
 * returning to users. The double-underscore prefix is reserved for transient
 * data (e.g. `__costDollars`) and will never collide with legitimate API
 * fields like `_id`.
 */
function stripInternalFields(output: Record<string, unknown>): Record<string, unknown> {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return output
  }
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(output)) {
    if (!key.startsWith('__')) {
      result[key] = value
    }
  }
  return result
}

export function postProcessToolOutput(toolId: string, output: Record<string, unknown>) {
  return isCustomTool(toolId) ? output : stripInternalFields(output)
}

/**
 * Schedules the exact-cost settlement for a hosted charge billed before the provider recorded
 * its receipt, for a tool whose hosting declares one.
 */
async function scheduleExactCostSettlement(
  tool: ToolDefinition,
  metadata: Record<string, unknown> | undefined,
  scope: ToolExecutionScope,
  envVarName: string | undefined
): Promise<void> {
  if (tool.hosting?.exactCostSettlement !== 'falai' || !envVarName) return
  const endpointId = toStringOrNull(metadata?.endpointId)
  const falRequestId = toStringOrNull(metadata?.requestId)
  const costSource = metadata?.source
  const providerCostDollars = toNumberOrNull(metadata?.providerCostDollars)
  const markupMultiplier = toNumberOrNull(metadata?.markupMultiplier)
  if (
    !endpointId ||
    !falRequestId ||
    !isFalAICostSource(costSource) ||
    providerCostDollars === null ||
    markupMultiplier === null
  ) {
    return
  }

  await scheduleFalAICostSettlement({
    cost: {
      endpointId,
      requestId: falRequestId,
      costDollars: providerCostDollars,
      source: costSource,
    },
    envVarName,
    markupMultiplier,
    ...falAIChargeScope(scope),
  })
}

/** Who pays for a hosted fal charge, and the run it belongs to. */
function falAIChargeScope({
  billingAttribution,
  copilotToolExecution,
  workflowId,
  executionId,
}: ToolExecutionScope) {
  return {
    source: copilotToolExecution ? 'copilot' : executionId ? 'workflow' : 'api-tool',
    billingAttribution,
    workflowId,
    executionId,
  } as const
}

/**
 * Apply post-execution hosted-key cost tracking to a successful tool result.
 * Reports custom dimension usage, calculates cost, and merges it into the output.
 *
 * Billing capture differs by caller:
 * - Workflow executions bill `output.cost.total` through trace spans and the
 *   execution ledger (`recordUsage`), so the `cost` field alone suffices.
 * - Copilot tool executions have no execution ledger. Their spend is recorded
 *   by `recordServiceCost` inside `withToolServiceMeter`
 *   (`lib/mothership/request/tools/executor.ts`), which sends a receipt to the
 *   worker's `/api/billing/services` (the same path the media tools use).
 */
async function applyHostedKeyCostToResult(
  finalResult: ToolResponse,
  tool: ToolDefinition,
  params: Record<string, unknown>,
  executionContext: ExecutionContext | undefined,
  requestId: string,
  envVarName: string | undefined
): Promise<void> {
  await reportCustomDimensionUsage(tool, params, finalResult.output, executionContext, requestId)

  const provider = tool.hosting?.byokProviderId || tool.id
  const key = envVarName ?? 'unknown'

  let hostedKeyCost = 0
  let metadata: Record<string, unknown> | undefined

  try {
    ;({ cost: hostedKeyCost, metadata } = await processHostedKeyCost(
      tool,
      params,
      finalResult.output,
      requestId
    ))
  } catch (error) {
    // The provider already ran and already charged Sim's key. Failing the
    // execution here would destroy the caller's result without recovering the
    // spend, so the run stands and the gap is raised for reconciliation.
    logger.error(`Hosted-key metering failed for ${tool.id}; execution succeeded unbilled`, {
      requestId,
      provider,
      error: getErrorMessage(error),
    })
    await recordServiceMeteringFailure(`Hosted provider ${provider}: ${getErrorMessage(error)}`)
    hostedKeyMetrics.recordFailed({ provider, tool: tool.id, key, reason: 'metering' })
  }

  hostedKeyMetrics.recordUsed({ provider, tool: tool.id, key })
  hostedKeyMetrics.recordCostCharged(hostedKeyCost, { provider, tool: tool.id })

  const scope = resolveToolScope(params, executionContext)
  // A zero estimate is not proof the generation was free; settlement bills the receipt.
  await scheduleExactCostSettlement(tool, metadata, scope, envVarName)

  if (hostedKeyCost > 0) {
    // Copilot-only: workflow runs bill through the execution ledger, so a
    // service receipt for them would bill the cost twice.
    if (scope.copilotToolExecution) await recordServiceCost(provider, hostedKeyCost)
    finalResult.output = {
      ...finalResult.output,
      cost: {
        ...metadata,
        total: hostedKeyCost,
      },
    }
  }
}

import { normalizeToolId } from '@/tools/normalize'

/**
 * Maximum request body size in bytes before we warn/error about size limits.
 * Next.js 16 has a default middleware/proxy body limit of 10MB.
 */
const MAX_REQUEST_BODY_SIZE_BYTES = 10 * 1024 * 1024 // 10MB
const gzipAsync = promisify(gzip)

/**
 * User-friendly error message for body size limit exceeded
 */
const BODY_SIZE_LIMIT_ERROR_MESSAGE =
  'Request body size limit exceeded (10MB). The workflow data is too large to process. Try reducing the size of variables, inputs, or data being passed between blocks.'

const RESPONSE_SIZE_LIMIT_ERROR_MESSAGE =
  'Tool response size limit exceeded (10MB). The response is too large to keep in workflow data. Reduce the response size or return a file reference instead.'
const SAME_ORIGIN_EXTERNAL_TOOL_ERROR_MESSAGE =
  'External integration tools cannot target this Sim instance; use an internal operation'

/** The author's data is too large to send, so it is a user failure. */
function bodySizeLimitError(): Error {
  return markFailureKind(new Error(BODY_SIZE_LIMIT_ERROR_MESSAGE), 'user')
}

function validateRequestBodySize(body: string | undefined): void {
  if (body && Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BODY_SIZE_BYTES) {
    throw bodySizeLimitError()
  }
}

/**
 * Checks if an error message indicates a body size limit issue
 * @param errorMessage - The error message to check
 * @returns true if the error is related to body size limits
 */
function isBodySizeLimitError(errorMessage: string): boolean {
  const lowerMessage = errorMessage.toLowerCase()
  return (
    lowerMessage.includes('body size') ||
    lowerMessage.includes('payload too large') ||
    lowerMessage.includes('entity too large') ||
    lowerMessage.includes('request entity too large') ||
    lowerMessage.includes('body_not_allowed') ||
    lowerMessage.includes('request body larger than')
  )
}

/** Rethrows a transport-level body size rejection as the user-facing size limit error. */
function handleBodySizeLimitError(error: unknown): void {
  if (isBodySizeLimitError(toError(error).message)) throw bodySizeLimitError()
}

/** The author's request returned more than a tool response may carry; a user failure. */
function handleResponseSizeLimitError(error: unknown): void {
  if (!isPayloadSizeLimitError(error)) return
  if (error.maxBytes !== MAX_TOOL_RESPONSE_BODY_BYTES) throw error
  throw markFailureKind(new Error(RESPONSE_SIZE_LIMIT_ERROR_MESSAGE), 'user')
}

function cloneResponseHeaders(headers: Headers | HeadersInit | undefined): Headers {
  const clonedHeaders = new Headers()
  if (!headers) return clonedHeaders

  if (typeof (headers as Headers).forEach === 'function') {
    ;(headers as Headers).forEach((value, key) => {
      clonedHeaders.set(key, value)
    })
    return clonedHeaders
  }

  return new Headers(headers)
}

async function readToolResponseBody(
  response: {
    ok?: boolean
    headers?: { get(name: string): string | null }
    body?: ReadableStream<Uint8Array> | null
    arrayBuffer?: () => Promise<ArrayBuffer>
    text?: () => Promise<string>
  },
  options: {
    requestId: string
    toolId: string
    signal?: AbortSignal
    maxBytes?: number
  }
): Promise<Buffer> {
  try {
    return await readResponseToBufferWithLimit(response, {
      maxBytes: options.maxBytes ?? MAX_TOOL_RESPONSE_BODY_BYTES,
      label: `${options.toolId} response body`,
      signal: options.signal,
      allowNoBodyFallback: true,
    })
  } catch (error) {
    if (isPayloadSizeLimitError(error) || response.ok !== false) {
      throw error
    }

    logger.warn(`Failed to read non-OK response body for ${options.toolId}`, {
      requestId: options.requestId,
      errorName: toError(error).name,
    })
    return Buffer.alloc(0)
  }
}

/**
 * Upstream rejections from the external HTTP path. Only their (extractor-redacted) response body
 * is logged: an internal operation's or a Function's body carries the author's data, stdout, and
 * source lines.
 */
const externalHttpFailures = new WeakSet<object>()

function createExternalHttpFailure(errorInfo?: ErrorInfo, extractorId?: string): Error {
  const failure = createTransformedErrorFromErrorInfo(errorInfo, extractorId)
  externalHttpFailures.add(failure)
  /** An error payload on a 2xx carries no status but is still the provider refusing. */
  return errorInfo?.status === undefined ? markFailureKind(failure, 'third_party_client') : failure
}

/**
 * Attributes a failed in-process operation. Its status is Sim's own: a 4xx is the author's input
 * or code (a Function's 422) and a 5xx is Sim's fault. A 408 or 429 is the exception: it is a
 * timeout or rate limit, passed through from upstream or from a capacity limit, and worth retrying.
 */
function createInternalOperationFailure(errorInfo: ErrorInfo, extractorId?: string): Error {
  const { status } = errorInfo
  const kind =
    status === 408 || status === 429
      ? 'third_party_server'
      : status !== undefined && status < 500
        ? 'user'
        : 'internal'
  return markFailureKind(createTransformedErrorFromErrorInfo(errorInfo, extractorId), kind)
}

/**
 * The `output` of a failed tool result this layer has logged. Marked so that `adoptToolFailure`
 * carries the logged mark and attribution onto the error a block handler rebuilds from it.
 */
function loggedFailureOutput(
  error: unknown,
  output: Record<string, unknown> = {}
): Record<string, unknown> {
  markFailureLogged(output)
  markFailureKind(output, classifyFailure(error))
  return output
}

/**
 * Create an Error instance from errorInfo and attach useful context
 * Uses the error extractor registry to find the best error message
 */
function createTransformedErrorFromErrorInfo(errorInfo?: ErrorInfo, extractorId?: string): Error {
  const message = extractErrorMessage(errorInfo, extractorId)
  const transformed = new Error(message)
  Object.assign(transformed, {
    status: errorInfo?.status,
    statusText: errorInfo?.statusText,
    data: redactErrorData(errorInfo, extractorId),
  })
  return transformed
}

/**
 * Keeps what a rate-limited provider said, the wait it asked for and the limit it named, which
 * {@link ToolResponse} then carries.
 */
function withRateLimit(failure: Error, headers: HeaderReader): Error {
  return Object.assign(
    failure,
    filterUndefined({
      retryAfterMs: resolveRetryDelayMs(headers),
      rateLimitReason: headers.get('ratelimit-reason') || undefined,
    })
  )
}

/** The limit a rate-limited provider named, where {@link withRateLimit} kept one. */
const rateLimitReasonOf = (error: unknown) =>
  toStringOrNull(toRecord(error).rateLimitReason) ?? undefined

/**
 * Store declared file outputs using the trusted workflow or Copilot context.
 * Uses dynamic imports to avoid client-side bundling issues
 */
async function processFileOutputs(
  result: ToolResponse,
  tool: ToolDefinition,
  executionContext?: ExecutionContext,
  operationContext?: InternalToolOperationContext,
  signal?: AbortSignal
): Promise<ToolResponse> {
  if (!result.success) {
    return result
  }

  if (typeof window !== 'undefined') {
    return result
  }

  try {
    const { FileToolProcessor } = await import('@/executor/utils/file-tool-processor')

    if (!FileToolProcessor.hasFileOutputs(tool)) {
      return result
    }

    const context = operationContext ?? executionContext
    if (!context) throw new Error('File output requires trusted execution context')
    const processedOutput = await FileToolProcessor.processToolOutputs(
      result.output,
      tool,
      context,
      signal
    )

    /** Index stored files so later calls in the run can resolve their IDs. */
    if (executionContext) recordExecutionFiles(executionContext, processedOutput)

    return {
      ...result,
      output: processedOutput,
    }
  } catch (error) {
    const normalizedError = toError(error)
    logger.error(
      `Error processing file outputs for tool ${tool.id}:`,
      projectToolLogMetadata(
        {
          error: normalizedError.message,
          stack: error instanceof Error ? error.stack : undefined,
        },
        executionContext?.resolvedSecretTraceRegistry ??
          operationContext?.resolvedSecretTraceRegistry,
        {
          errorName: normalizedError.name,
          hasStack: Boolean(error instanceof Error && error.stack),
        },
        tool.id === 'function_execute' || isCustomTool(tool.id)
      )
    )
    /** Returning the original output would leak unstored file bytes into logs and model inputs. */
    return {
      ...result,
      success: false,
      error: `Failed to store file outputs for ${tool.id}: ${getUserFacingErrorMessage(error)}`,
      output: {},
    }
  }
}

export interface ExecuteToolOptions {
  skipPostProcess?: boolean
  executionContext?: ExecutionContext
  signal?: AbortSignal
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  /** Trusted base image claim for an internal Function execution. */
  internalSandboxProfile?: InternalSandboxProfile
  /** Trusted runtime scope for callers that execute a tool outside the workflow engine. */
  operationContext?: InternalToolOperationContext
  /**
   * The run a call is made for when its caller passes no `executionContext`: names the run in the
   * audit trail and nothing else.
   */
  auditRun?: ExecutionContext
}

interface ToolCallOptions extends ExecuteToolOptions {
  /** Told of a write by a run or a chat turn once nothing is left to stop it from being sent. */
  onWriteSent?: (write: SentToolWrite) => void
}

interface PrivateToolResponseMetadataResult {
  response: Response
}

interface PrivateToolMetadataPolicy {
  type: PrivateToolMetadataType
  incomplete: 'reject' | 'propagate'
}

type PrivateToolMetadataConsumption = 'verified' | 'incomplete' | 'invalid'

function getFunctionExportedWorkspaceFileIds(payload: Record<string, unknown>): string[] {
  const ids = new Set<string>()
  const addId = (value: unknown): void => {
    if (typeof value === 'string' && value.length > 0) ids.add(value)
  }
  const output = isPlainRecord(payload.output) ? payload.output : undefined
  const result = output && isPlainRecord(output.result) ? output.result : undefined
  if (result) {
    addId(result.fileId)
    if (Array.isArray(result.files)) {
      for (const file of result.files) {
        if (isPlainRecord(file)) addId(file.fileId)
      }
    }
  }
  if (Array.isArray(payload.resources)) {
    for (const resource of payload.resources) {
      if (isPlainRecord(resource) && resource.type === 'file') addId(resource.id)
    }
  }
  return [...ids]
}

function consumeResolvedSecretNames(
  payload: unknown,
  params: Record<string, any>,
  registry?: ResolvedSecretTraceRegistry
): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false

  const response = payload as Record<string, unknown>
  if (!Object.hasOwn(response, RESOLVED_SECRET_NAMES_FIELD)) return false

  const names = response[RESOLVED_SECRET_NAMES_FIELD]
  response[RESOLVED_SECRET_NAMES_FIELD] = undefined
  if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) {
    return false
  }

  if (names.length === 0) return true

  const envVars = params.envVars
  if (!envVars || typeof envVars !== 'object' || Array.isArray(envVars)) {
    return false
  }

  const targetRegistry = registry?.forkForToolCall()
  for (const name of names) {
    const value = (envVars as Record<string, unknown>)[name]
    if (typeof value !== 'string') return false
    if (targetRegistry && !targetRegistry.recordResolved(name, value, { propagated: true })) {
      return false
    }
  }
  if (registry && targetRegistry) registry.mergeToolCallRegistry(targetRegistry)
  return true
}

async function consumeResolvedSecretProvenance(
  payload: unknown,
  registry: ResolvedSecretTraceRegistry | undefined,
  toolId: string
): Promise<boolean> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false

  const response = payload as Record<string, unknown>
  if (!Object.hasOwn(response, RESOLVED_SECRET_PROVENANCE_FIELD)) return false

  const provenance = response[RESOLVED_SECRET_PROVENANCE_FIELD]
  response[RESOLVED_SECRET_PROVENANCE_FIELD] = undefined
  if (!isResolvedSecretTraceProvenanceV1(provenance)) return false
  if (!registry) return true

  const targetRegistry = registry.forkForToolCall()
  const imported = await targetRegistry.importCrossingProvenance(provenance, response, {
    trusted: true,
    origin: `tool.${toolId}`,
  })
  if (!imported) return false
  registry.mergeToolCallRegistry(targetRegistry)
  return true
}

function rebuildResponseWithoutPrivateToolMetadata(
  response: Response,
  payload: Record<string, unknown>
): Response {
  payload[RESOLVED_SECRET_NAMES_FIELD] = undefined
  payload[RESOLVED_SECRET_PROVENANCE_FIELD] = undefined
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete(PRIVATE_TOOL_METADATA_RESPONSE_HEADER)
  return new Response(JSON.stringify(payload), {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function rebuildSafePrivateToolResponse(response: Response): Response {
  const hasHttpErrorStatus = response.status >= 400 && response.status <= 599
  const status = hasHttpErrorStatus ? response.status : 502
  const error = hasHttpErrorStatus
    ? `Internal tool request failed (HTTP ${response.status})`
    : PRIVATE_TOOL_METADATA_ERROR_MESSAGE
  const headers = new Headers({ 'content-type': 'application/json' })
  return new Response(
    JSON.stringify({
      success: false,
      error,
    }),
    {
      status,
      ...(!hasHttpErrorStatus ? { statusText: 'Bad Gateway' } : {}),
      headers,
    }
  )
}

async function consumePrivateToolPayloadMetadata(
  payload: unknown,
  headers: Headers,
  requestedType: PrivateToolMetadataType | undefined,
  params: Record<string, any>,
  registry: ResolvedSecretTraceRegistry | undefined,
  toolId: string
): Promise<PrivateToolMetadataConsumption> {
  if (!requestedType) return 'verified'

  const inspection = inspectPrivateToolMetadataEnvelope(headers, payload, requestedType)
  const record = isRecordLike(payload) ? (payload as Record<string, unknown>) : undefined

  if (requestedType === RESOLVED_SECRET_NAMES_DURABLE_FILES_METADATA_V2 && record) {
    const capability = inspectPrivateToolMetadataResponseCapability(headers, requestedType)
    const isLegacyNamesProducer =
      capability.status === 'mismatched' &&
      capability.receivedType === RESOLVED_SECRET_NAMES_METADATA_V1
    if (capability.status === 'unsupported' || isLegacyNamesProducer) {
      if (isLegacyNamesProducer) {
        const legacyInspection = inspectPrivateToolMetadataEnvelope(
          headers,
          record,
          RESOLVED_SECRET_NAMES_METADATA_V1
        )
        if (legacyInspection.status !== 'verified') return 'invalid'
        if (!consumeResolvedSecretNames(record, params, registry)) return 'invalid'
      } else {
        if (inspection.status !== 'unsupported') return 'invalid'
      }

      const fileIds = getFunctionExportedWorkspaceFileIds(record)
      if (fileIds.length > 0) {
        const workspaceId =
          typeof params.workspaceId === 'string'
            ? params.workspaceId
            : typeof params._context?.workspaceId === 'string'
              ? params._context.workspaceId
              : undefined
        if (!workspaceId) return 'invalid'
        await markWorkspaceFileSecretProvenanceUnknown(workspaceId, fileIds)
      }
      record[RESOLVED_SECRET_NAMES_FIELD] = undefined
      return registry?.isPermanentlyIncomplete() ? 'incomplete' : 'verified'
    }
  }

  if (inspection.status === 'unsupported') {
    return 'verified'
  }

  if (inspection.status === 'invalid' || !record) {
    return 'invalid'
  }

  try {
    if (
      requestedType === RESOLVED_SECRET_NAMES_METADATA_V1 ||
      requestedType === RESOLVED_SECRET_NAMES_DURABLE_FILES_METADATA_V2
    ) {
      if (!consumeResolvedSecretNames(record, params, registry)) return 'invalid'
    } else {
      if (!(await consumeResolvedSecretProvenance(record, registry, toolId))) return 'invalid'
    }
  } catch {
    return 'invalid'
  }

  record[RESOLVED_SECRET_NAMES_FIELD] = undefined
  record[RESOLVED_SECRET_PROVENANCE_FIELD] = undefined
  return registry?.isPermanentlyIncomplete() ? 'incomplete' : 'verified'
}

async function consumePrivateToolResponseMetadata(
  response: Response,
  requestedType: PrivateToolMetadataType | undefined,
  params: Record<string, any>,
  registry: ResolvedSecretTraceRegistry | undefined,
  toolId: string
): Promise<PrivateToolResponseMetadataResult> {
  if (!requestedType) return { response }

  let payload: unknown
  try {
    payload = await response.clone().json()
  } catch {
    const inspection = inspectPrivateToolMetadataEnvelope(
      response.headers,
      undefined,
      requestedType
    )
    if (inspection.status === 'invalid') {
      return { response: rebuildSafePrivateToolResponse(response) }
    }
    return { response }
  }

  const consumption = await consumePrivateToolPayloadMetadata(
    payload,
    response.headers,
    requestedType,
    params,
    registry,
    toolId
  )
  if (consumption === 'invalid') {
    return { response: rebuildSafePrivateToolResponse(response) }
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { response }
  }
  return {
    response: rebuildResponseWithoutPrivateToolMetadata(
      response,
      payload as Record<string, unknown>
    ),
  }
}

function getPrivateToolMetadataPolicy(toolId: string): PrivateToolMetadataPolicy | undefined {
  const normalizedToolId = normalizeToolId(toolId)
  if (normalizedToolId === 'file_get_content' || isMcpTool(normalizedToolId)) {
    return { type: RESOLVED_SECRET_PROVENANCE_METADATA_V1, incomplete: 'reject' }
  }
  if (normalizedToolId === 'function_execute' || isCustomTool(normalizedToolId)) {
    return { type: RESOLVED_SECRET_NAMES_DURABLE_FILES_METADATA_V2, incomplete: 'reject' }
  }
  const configuredTool = getTool(normalizedToolId)
  const configured = configuredTool
    ? isInternalToolConfig(configuredTool)
      ? configuredTool.operation.secretProvenance?.response
      : configuredTool.request.secretProvenance?.response
    : undefined
  if (configured) {
    return { type: RESOLVED_SECRET_PROVENANCE_METADATA_V1, incomplete: configured.incomplete }
  }
  return undefined
}

/**
 * Runs private-provenance tools against an isolated registry. Unavailable authenticated lineage
 * marks the parent unknown without replacing the tool's functional result; malformed metadata is
 * rejected inside the transport consumer and never committed to the parent.
 */
/**
 * Tools that send their input straight to a catalog model, each with the model it runs when the
 * call names none. The Agent, Router, Evaluator, Translate and guardrail paths check their model
 * where they call the provider; these call it themselves, so `executeTool` checks the model they
 * will run, after references resolve and the default applies. A retired model is judged by the
 * successor it now runs on.
 */
const DIRECT_MODEL_TOOL_DEFAULTS: Readonly<Record<string, string>> = {
  vision_tool: DEFAULT_VISION_MODEL,
  vision_tool_v2: DEFAULT_VISION_MODEL,
  stt_gemini: DEFAULT_GEMINI_STT_MODEL,
  stt_gemini_v2: DEFAULT_GEMINI_STT_MODEL,
}

function getDirectToolModel(toolId: string, params: Record<string, unknown>): string | undefined {
  const fallback = DIRECT_MODEL_TOOL_DEFAULTS[toolId]
  if (!fallback) return undefined
  return typeof params.model === 'string' && params.model ? params.model : fallback
}

/**
 * Runs one tool call. A write a workflow run or a chat turn sends is audited here, once, however
 * many requests, retries and follow-up tool calls it takes.
 */
export async function executeTool(
  toolId: string,
  params: Record<string, any>,
  options: ExecuteToolOptions = {}
): Promise<ToolResponse> {
  const sent: { write?: SentToolWrite } = {}
  let succeeded = false
  try {
    const result = await runToolCall(toolId, params, {
      ...options,
      onWriteSent: (write) => {
        sent.write = write
      },
    })
    succeeded = result.success
    return result
  } finally {
    if (sent.write) await auditSentWrite(sent.write, succeeded)
  }
}

/** Loaded on use: the recorder reaches the database, which the client-bundled registry must not. */
async function auditSentWrite(write: SentToolWrite, succeeded: boolean): Promise<void> {
  try {
    const { recordSentToolWrite } = await import('@/lib/tool-execution/audit')
    recordSentToolWrite(write, succeeded ? 'succeeded' : 'failed')
  } catch (error) {
    logger.error('Failed to load the tool execution audit', { error: getErrorMessage(error) })
  }
}

/**
 * Checks a call against its caller's permission group, auditing a refusal, and each restriction only
 * an admin's exemption let it past. The recorders are loaded on use, as {@link auditSentWrite} loads
 * its own.
 */
async function assertToolCallPermitted(
  permissions: Parameters<typeof assertPermissionsAllowed>[0],
  toolId: string,
  auditContext: InternalToolOperationContext | undefined
): Promise<void> {
  const exemptionUses: ExemptionUse[] = []
  try {
    await withExemptionListener(
      (use) => exemptionUses.push(use),
      () => assertPermissionsAllowed(permissions)
    )
  } catch (error) {
    permissions.signal?.throwIfAborted()
    if (auditContext) {
      try {
        const { recordPermissionGroupRefusal } = await import('@/lib/tool-execution/refusal-audit')
        recordPermissionGroupRefusal(error, { toolId, context: auditContext })
      } catch (failure) {
        logger.error('Failed to load the tool refusal audit', { error: getErrorMessage(failure) })
      }
    }
    throw error
  }
  if (!auditContext || exemptionUses.length === 0) return
  try {
    const { recordToolExemptionUse } = await import('@/lib/tool-execution/exemption-audit')
    for (const use of exemptionUses) recordToolExemptionUse(use, { toolId, context: auditContext })
  } catch (failure) {
    logger.error('Failed to load the tool exemption audit', { error: getErrorMessage(failure) })
  }
}

async function runToolCall(
  toolId: string,
  params: Parameters<typeof executeTool>[1],
  options: ToolCallOptions = {}
): Promise<ToolResponse> {
  const parentRegistry =
    options.resolvedSecretTraceRegistry ??
    options.executionContext?.resolvedSecretTraceRegistry ??
    options.operationContext?.resolvedSecretTraceRegistry
  const privateMetadataPolicy = getPrivateToolMetadataPolicy(toolId)
  if (!parentRegistry || !privateMetadataPolicy) {
    const result = await executeToolImplementation(toolId, params, options)
    if (result.success) noteSourceRead(toolId, params, result.output)
    return result
  }
  if (privateMetadataPolicy.incomplete === 'propagate') {
    return executeToolImplementation(toolId, params, options)
  }

  const paramEntries = getOwnEnumerableDataEntries(params)
  const toolRegistry = paramEntries
    ? parentRegistry.forkForInputPaths(paramEntries.map(([key]) => [key] as const))
    : parentRegistry.forkForToolCall()
  if (!paramEntries) toolRegistry.markIncomplete('tool-input-not-enumerable')
  const executionContext = options.executionContext
    ? {
        ...options.executionContext,
        /**
         * Materialized on the source before the spread so both objects hold the
         * same `Map` instance. The index is lazily built on first access, and
         * this clone is discarded when the call returns — so letting it be
         * created here would record every file a tool produced onto a throwaway,
         * and the next call in the run would rebuild an index that never saw
         * them.
         */
        executionFilesById: getExecutionFileIndex(options.executionContext),
        resolvedSecretTraceRegistry: toolRegistry,
      }
    : undefined
  const operationContext = options.operationContext
    ? { ...options.operationContext, resolvedSecretTraceRegistry: toolRegistry }
    : undefined
  let result: ToolResponse
  try {
    result = await executeToolImplementation(toolId, params, {
      ...options,
      ...(executionContext ? { executionContext } : {}),
      ...(operationContext ? { operationContext } : {}),
      resolvedSecretTraceRegistry: toolRegistry,
    })
  } catch (error) {
    parentRegistry.mergeToolCallRegistry(toolRegistry)
    throw error
  }

  parentRegistry.mergeToolCallRegistry(toolRegistry)
  return result
}

/** Reads noted at once at most; one past that is let go, since the next listing finds it anyway. */
const MAX_SOURCE_READS_NOTED = 8
let sourceReadsNoted = 0

/**
 * Lets the assistant's sources know what a successful read showed, after the caller has its answer.
 * Only reads through a crawling-bound connection count, and nothing is kept of any other.
 */
function noteSourceRead(
  toolId: string,
  params: Record<string, unknown>,
  output: Record<string, unknown>
): void {
  if (typeof window !== 'undefined' || !Object.hasOwn(SOURCE_READ_TOOLS, toolId)) return
  const credentialId = params.oauthCredential || params.credential || params.credentialId
  if (typeof credentialId !== 'string' || sourceReadsNoted >= MAX_SOURCE_READS_NOTED) return
  sourceReadsNoted++
  void import('@/lib/mothership/sources/read-hook')
    .then(({ recordSourceRead }) => recordSourceRead({ toolId, credentialId, params, output }))
    .catch((error) =>
      logger.warn('A source read could not be recorded', { toolId, error: describeError(error) })
    )
    .finally(() => {
      sourceReadsNoted--
    })
}

/** Executes a tool through its declared in-process or external boundary. */
async function executeToolImplementation(
  toolId: string,
  params: Record<string, any>,
  options: ToolCallOptions = {}
): Promise<ToolResponse> {
  const {
    skipPostProcess = false,
    executionContext: suppliedExecutionContext,
    signal,
    resolvedSecretTraceRegistry: explicitResolvedSecretTraceRegistry,
    internalSandboxProfile,
    operationContext: suppliedOperationContext,
    auditRun,
    onWriteSent,
  } = options
  /** A nested operation cannot replace the Assistant's person with workflow execution authority. */
  const executionContext =
    suppliedOperationContext?.requestMode === 'assistant' ? undefined : suppliedExecutionContext
  const resolvedSecretTraceRegistry =
    explicitResolvedSecretTraceRegistry ??
    executionContext?.resolvedSecretTraceRegistry ??
    suppliedOperationContext?.resolvedSecretTraceRegistry
  const effectiveSignal = signal ?? executionContext?.abortSignal
  const operationContext = executionContext
    ? createInternalToolOperationContext(executionContext)
    : suppliedOperationContext
      ? { ...suppliedOperationContext, resolvedSecretTraceRegistry }
      : undefined
  /**
   * Under a run's side-effect policy, a tool's own follow-up calls (a `postProcess` that writes
   * again) run in its caller's `_context`, so the policy decides them for the same block as the
   * call that made them. Any other run passes them on as they are.
   */
  const callerContext =
    executionContext?.sideEffects && isPlainRecord(params._context) ? params._context : undefined
  const executeNestedTool: typeof executeTool = (nestedToolId, nestedParams, nestedOptions = {}) =>
    runToolCall(
      nestedToolId,
      callerContext
        ? { ...nestedParams, _context: { ...callerContext, ...toRecord(nestedParams._context) } }
        : nestedParams,
      {
        ...nestedOptions,
        ...(operationContext?.requestMode === 'assistant' ? { operationContext } : {}),
        executionContext:
          operationContext?.requestMode === 'assistant'
            ? undefined
            : (nestedOptions.executionContext ?? executionContext),
        signal: nestedOptions.signal ?? effectiveSignal,
        resolvedSecretTraceRegistry:
          nestedOptions.resolvedSecretTraceRegistry ?? resolvedSecretTraceRegistry,
      }
    )
  const startTime = new Date()
  const startTimeISO = startTime.toISOString()
  const requestId = generateRequestId()
  const normalizedToolId = normalizeToolId(toolId)
  const privateToolMetadataPolicy = resolvedSecretTraceRegistry
    ? getPrivateToolMetadataPolicy(toolId)
    : undefined
  const structuralOnlyToolLogs =
    normalizedToolId === 'function_execute' ||
    isCustomTool(toolId) ||
    privateToolMetadataPolicy !== undefined

  // Hoisted so the outer catch can attribute a thrown failure to the chosen key.
  let hostedKeyForMetrics: { provider: string; tool: string; key: string } | undefined
  let completePendingSecretActivation: (() => void) | undefined
  /** Set while fal has charged Sim's key for a job whose cost no result carries yet. */
  let billUndeliveredFalJob: (() => Promise<void>) | undefined
  let settleHostedFalCall: (() => void) | undefined
  let toolNonRetryable = false

  try {
    let tool: ExecutableToolConfig | undefined

    // Preserve direct-call compatibility with legacy resource-suffixed tool ids.
    if (internalSandboxProfile && normalizedToolId !== 'function_execute') {
      throw new Error('An internal sandbox profile may only be used with function_execute')
    }

    const scope = resolveToolScope(params, executionContext)
    if (operationContext?.requestMode === 'assistant') {
      const { assertAssistantIntegrationCall } =
        await import('@/lib/mothership/assistant/tool-policy')
      const { getToolMetadata } = await import('@/tools/metadata')
      const { _context, ...modelParams } = params
      assertAssistantIntegrationCall(getToolMetadata(toolId), modelParams)
      const { requireAssistantActionExecution } =
        await import('@/lib/assistant-actions/execution-scope')
      await requireAssistantActionExecution(operationContext, toolId, modelParams)
      scope.envReferenceMode = 'off'
      scope.userId = operationContext.userId
      scope.workspaceId = operationContext.workspaceId
      scope.copilotToolExecution = true
      scope.enforceCredentialAccess = true
    }

    const toolKind: 'skill' | 'custom' | 'mcp' | undefined =
      normalizedToolId === 'load_skill'
        ? 'skill'
        : isCustomTool(normalizedToolId)
          ? 'custom'
          : isMcpTool(normalizedToolId)
            ? 'mcp'
            : undefined
    const privateToolMetadataType = privateToolMetadataPolicy?.type

    if (resolvedSecretTraceRegistry && privateToolMetadataType) {
      completePendingSecretActivation = resolvedSecretTraceRegistry.beginPendingActivation()
    }

    /**
     * A call made under an operation context and outside a run (Chat, a direct API call) has no
     * block for the executor to have judged, so the tool is judged against the blocks that expose
     * it, and a call with no workspace by its organization's policy.
     */
    const callerWithoutBlock = !executionContext && operationContext !== undefined
    const governingOrganizationId =
      callerWithoutBlock && !scope.workspaceId ? operationContext?.organizationId : undefined
    const toolOwnerBlockTypes =
      callerWithoutBlock && !toolKind ? getBlockTypesByToolName(normalizedToolId) : undefined
    /** A run decides whose grants count; a call outside one counts its acting person's own. */
    const grantAuthority = executionContext
      ? { ctx: executionContext }
      : {
          grants: Boolean(
            operationContext &&
            scope.userId &&
            internalToolHoldsGrants(operationContext, scope.userId)
          ),
        }

    // Runs for ALL tools (not just kinded ones) so the per-tool `deniedTools`
    // denylist is enforced alongside the existing mcp/custom/skill gates. A call with no person,
    // such as an enrichment cell a workspace API key started, is held to the workspace's group and
    // grants.
    const refusalContext =
      operationContext ?? (auditRun && createInternalToolOperationContext(auditRun))
    if (scope.workspaceId || governingOrganizationId) {
      effectiveSignal?.throwIfAborted()
      await assertToolCallPermitted(
        {
          userId: scope.userId,
          workspaceId: scope.workspaceId,
          organizationId: governingOrganizationId,
          toolId: normalizedToolId,
          toolKind,
          toolOwnerBlockTypes,
          ...grantAuthority,
          signal: effectiveSignal,
        },
        normalizedToolId,
        refusalContext
      )
    }

    if (normalizedToolId === 'load_skill') {
      const skillName = params.skill_name
      if (!skillName || !scope.workspaceId) {
        return {
          success: false,
          output: { error: 'Missing skill_name or workspace context' },
          error: 'Missing skill_name or workspace context',
        }
      }
      const content = await resolveSkillContent(skillName, scope.workspaceId)
      if (!content) {
        return {
          success: false,
          output: { error: `Skill "${skillName}" not found` },
          error: `Skill "${skillName}" not found`,
        }
      }
      return {
        success: true,
        output: { content },
      }
    }

    if (isCustomTool(normalizedToolId)) {
      tool = await getToolAsync(normalizedToolId, {
        executionContext,
        operationContext,
        signal: effectiveSignal,
      })
      if (!tool) {
        logger.error(`Custom tool not found: ${normalizedToolId}`, { requestId })
      }
    } else if (isMcpTool(normalizedToolId)) {
      // An MCP tool declares no effect, so a run's side-effect policy decides every one.
      const unsentMcpCall = unsentWriteFor({ toolId: normalizedToolId, params, executionContext })
      const response = await executeMcpTool(
        normalizedToolId,
        params,
        unsentMcpCall ? checkOnlyContext(operationContext) : operationContext,
        requestId,
        startTimeISO,
        effectiveSignal
      )
      if (!unsentMcpCall) return response
      return await answerCheckedMcpCall(unsentMcpCall, response, {
        params,
        registry: resolvedSecretTraceRegistry,
        describe: describeMcpToolRequest,
      })
    } else {
      tool = getTool(normalizedToolId)
      if (!tool) {
        logger.error(`Built-in tool not found: ${normalizedToolId}`, { requestId })
      }
    }

    if (operationContext?.requestMode === 'assistant' && tool) {
      tool = projectAssistantConnectedAccountTool(tool)
    }

    const contextParams = { ...params }
    for (const paramId of tool?.oauth?.authoritativeParams ?? []) {
      contextParams[paramId] = undefined
    }
    if (scope.billingAttribution) {
      contextParams._context = {
        ...(contextParams._context as Record<string, unknown> | undefined),
        billingAttribution: scope.billingAttribution,
      }
    }

    if (!tool) {
      throw new Error(`Tool not found: ${toolId}`)
    }
    toolNonRetryable = tool.retryable === false

    try {
      validateRequiredParametersAfterMerge(toolId, tool, contextParams)
    } catch (validationError) {
      throw markFailureKind(validationError, 'user')
    }

    await normalizeFileParams(tool, contextParams, scope, executionContext)
    normalizeCopilotCredentialParams(contextParams)
    enforceCopilotCredentialSelection(toolId, tool, contextParams, scope)
    await resolveToolEnvReferences(tool, contextParams, scope, resolvedSecretTraceRegistry)

    const directModel = getDirectToolModel(normalizedToolId, contextParams)
    /** Judged after references resolve, since one can name the provider. */
    const modelVendor = asModelVendorId(
      !tool.hosting?.enabled || tool.hosting.enabled(contextParams)
        ? tool.hosting?.byokProviderId
        : undefined
    )
    if ((directModel || modelVendor) && scope.workspaceId) {
      effectiveSignal?.throwIfAborted()
      await assertToolCallPermitted(
        {
          userId: scope.userId,
          workspaceId: scope.workspaceId,
          model: directModel,
          modelVendor,
          ...grantAuthority,
          signal: effectiveSignal,
        },
        normalizedToolId,
        refusalContext
      )
    }

    /**
     * Decided before a hosted key is drawn, so a call the run's side-effect policy will not send
     * spends no rate-limit slot.
     */
    const readsOnly =
      tool.effect === 'read' ||
      Boolean(executionContext?.sideEffects && tool.readsWhen?.(contextParams))
    const unsentCall = readsOnly
      ? unsentReadFor({ tool, params: contextParams, executionContext })
      : unsentWriteFor({ toolId: normalizedToolId, params: contextParams, executionContext })

    const hostedKeyInfo = await injectHostedKeyIfNeeded(
      tool,
      contextParams,
      executionContext,
      requestId,
      effectiveSignal,
      { drawKey: !unsentCall }
    )

    if (hostedKeyInfo.isUsingHostedKey) {
      hostedKeyForMetrics = {
        provider: tool.hosting?.byokProviderId || tool.id,
        tool: tool.id,
        key: hostedKeyInfo.envVarName ?? 'unknown',
      }
    }

    if (contextParams.oauthCredential) {
      contextParams.credential = contextParams.oauthCredential
    }
    /** The credential the call uses, by the id the rest of the audit trail knows it by. */
    let auditedCredentialId = toStringOrNull(contextParams.credential) ?? undefined
    if (operationContext?.requestMode === 'assistant' && tool.personalToken) {
      if (typeof window !== 'undefined' || !operationContext.workspaceId) {
        throw new Error('Personal tokens require a trusted workspace execution context')
      }
      const [{ executeCopilotCredentialUseCase }, { resolvePersonalToken }] = await Promise.all([
        import('@/lib/mothership/application/execute-credential-use-case'),
        import('@/lib/credentials/application/resolve-personal-token'),
      ])
      const token = await executeCopilotCredentialUseCase(operationContext, resolvePersonalToken, {
        credentialId: String(contextParams.credential),
        assertedWorkspaceId: operationContext.workspaceId,
        expectedProviderId: tool.personalToken.provider,
      })
      await registerAssistantCredentialSecrets(resolvedSecretTraceRegistry, [token.accessToken])
      contextParams[tool.personalToken.tokenParam] = token.accessToken
      contextParams[tool.personalToken.hostParam] = token.instanceUrl
      contextParams.credential = undefined
      contextParams.credentialId = undefined
      contextParams.oauthCredential = undefined
    }
    let refreshCredential: ((signal: AbortSignal) => Promise<void>) | undefined
    // Set only by the credential resolution below, never from tool params.
    let authorizedServiceAccountCredential: AuthorizedServiceAccountCredential | undefined
    let connectionMissingScopes: string[] = []
    if (contextParams.credential) {
      logger.info('Resolving tool access token', { requestId, toolId: normalizedToolId })
      try {
        const workflowId = scope.workflowId
        const userId = scope.userId
        const credentialId = contextParams.credential as string
        const toolLabel = tool?.name || toolId
        const impersonateEmail = contextParams.impersonateUserEmail as string | undefined

        let providerScopes: string[] | undefined
        if (tool?.oauth?.provider) {
          const scopesForProvider =
            tool.oauth.requiredScopes ??
            (await import('@/lib/oauth/utils')).getDefaultToolScopesForProvider(tool.oauth.provider)
          if (scopesForProvider.length > 0) {
            providerScopes = scopesForProvider
          }
        }

        /**
         * The acting user asserted alongside the credential. Only asserted when the
         * run enforces credential access — it never widens access, it only pins the
         * assertion to the authenticated subject.
         */
        const enforceCredentialAccess = Boolean(contextParams._context?.enforceCredentialAccess)

        const credentialTool = tool
        const resolveCredential = async (signal?: AbortSignal): Promise<void> => {
          signal?.throwIfAborted()
          /**
           * Dynamic import for the same client-bundle reason as the workflow_executor
           * runner below: the resolver pulls the db/audit dependency graph, which must
           * never enter the client-bundled tool registry.
           */
          const { resolveExecutorCredentialToken } =
            await import('@/executor/utils/credential-token')
          const data: CredentialTokenPayload = await waitWithAbort(
            resolveExecutorCredentialToken({
              requestId,
              credentialId,
              userId,
              workflowId,
              executionId: scope.executionId,
              toolId,
              toolLabel,
              scopes: providerScopes,
              impersonateEmail,
              enforceCredentialAccess,
              direct: isDirectCredentialUse({
                copilotToolExecution: scope.copilotToolExecution,
                callerPrincipal: operationContext?.callerPrincipal,
              }),
              executorDelegationOrigin: executionContext?.executorDelegationOrigin,
              auditContext: operationContext,
              ...(operationContext?.copilotToolExecution
                ? { copilotExecutionContext: operationContext }
                : {}),
            }),
            signal
          )

          signal?.throwIfAborted()
          auditedCredentialId = data.credentialId ?? credentialId

          if (credentialTool.oauth?.credentialKind) {
            const actualCredentialKind =
              data.credentialType === 'service_account'
                ? 'service-account'
                : data.credentialType === 'oauth' || data.credentialType === 'managed_oauth'
                  ? 'oauth'
                  : null
            if (actualCredentialKind !== credentialTool.oauth.credentialKind) {
              throw new Error(
                `${credentialTool.name} requires a ${credentialTool.oauth.credentialKind} credential`
              )
            }
          }

          const credentialSecrets = [data.accessToken, data.idToken, data.applicationKey]
          if (operationContext?.requestMode === 'assistant') {
            await registerAssistantCredentialSecrets(resolvedSecretTraceRegistry, credentialSecrets)
          } else {
            await registerRunCredentialSecrets(resolvedSecretTraceRegistry, credentialSecrets)
          }
          authorizedServiceAccountCredential =
            data.credentialType === 'service_account' && credentialTool.oauth
              ? { credentialId, service: credentialTool.oauth.provider }
              : undefined
          connectionMissingScopes = data.missingScopes ?? []
          for (const paramId of credentialTool.oauth?.authoritativeParams ?? []) {
            contextParams[paramId] = undefined
          }
          contextParams.accessToken = data.accessToken
          applyCredentialParams(credentialTool, data, contextParams)
          if (operationContext?.requestMode === 'assistant') {
            const tokenParam = assistantConnectedAccountTokenParam(credentialTool)
            if (tokenParam) contextParams[tokenParam] = data.accessToken
          }
          if (
            data.credentialType &&
            credentialTool.oauth?.authoritativeParams?.includes('credentialType')
          ) {
            contextParams.credentialType = data.credentialType
          }
          if (data.idToken) {
            contextParams.idToken = data.idToken
          }
          if (
            data.providerWorkspaceId &&
            credentialTool.oauth?.authoritativeParams?.includes('providerWorkspaceId')
          ) {
            contextParams.providerWorkspaceId = data.providerWorkspaceId
          }
          // A policy that maps credential fields (`credentialParams`) is the only way they reach
          // the tool; a same-named param it leaves unmapped is the user's own data, not the host.
          if (!credentialTool.oauth?.credentialParams) {
            if (data.instanceUrl) {
              contextParams.instanceUrl = data.instanceUrl
            }
            if (data.apiDomain && !contextParams.apiDomain) {
              contextParams.apiDomain = data.apiDomain
            }
            if (data.cloudId && !contextParams.cloudId) {
              contextParams.cloudId = data.cloudId
            }
            if (data.domain && !contextParams.domain) {
              contextParams.domain = data.domain
            }
          }
          if (data.realmId && credentialTool.oauth?.authoritativeParams?.includes('realmId')) {
            contextParams.realmId = data.realmId
          }
          if (
            data.quickBooksEnvironment &&
            credentialTool.oauth?.authoritativeParams?.includes('quickBooksEnvironment')
          ) {
            contextParams.quickBooksEnvironment = data.quickBooksEnvironment
          }
          if (data.authStyle && !contextParams.authStyle) {
            contextParams.authStyle = data.authStyle
          }
        }
        await resolveCredential(effectiveSignal)
        if (
          tool.oauth?.retryOnUnauthorized &&
          tool.operation &&
          !(operationContext?.requestMode === 'assistant' && tool.effect === 'write')
        ) {
          refreshCredential = resolveCredential
        }

        logger.info(`Successfully got access token for ${toolId}`, { requestId })

        // Preserve credential for downstream transforms while removing it from request payload
        // so we don't leak it to external services.
        if (contextParams.credential) {
          ;(contextParams as any)._credentialId = contextParams.credential
        }
        if (workflowId) {
          ;(contextParams as any)._workflowId = workflowId
        }
        contextParams.credential = undefined
        contextParams.impersonateUserEmail = undefined
        if (contextParams.workflowId) contextParams.workflowId = undefined
      } catch (error: any) {
        // A revoked credential is the user's to reconnect; the resolver already logged it.
        if (!(error instanceof CredentialRevokedError)) {
          logger[failureLogLevel(error)](`Error fetching access token for ${toolId}:`, {
            requestId,
            error: toError(error).message,
          })
        }
        throw error
      }
    }

    if (
      authorizedServiceAccountCredential?.service === AWS_CREDENTIAL_OAUTH.provider &&
      !tool.operation
    ) {
      // AWS tools that sign their own HTTP request need the session keys themselves.
      if (typeof window !== 'undefined') {
        throw new Error('Saved AWS credentials can only be used on the server')
      }
      if (!AWS_SESSION_SIGNED_TOOL_IDS.has(normalizedToolId)) {
        throw new Error(`${tool.name} cannot sign with a saved AWS credential`)
      }
      const { resolveAuthorizedAwsCredential } = await import('@/lib/internal/aws/credentials')
      const session = await resolveAuthorizedAwsCredential(
        authorizedServiceAccountCredential.credentialId,
        {
          workspaceId: operationContext?.workspaceId ?? scope.workspaceId,
          organizationId: operationContext?.organizationId,
          executionId: scope.executionId,
        },
        effectiveSignal
      )
      contextParams.accessKeyId = session.accessKeyId
      contextParams.secretAccessKey = session.secretAccessKey
      contextParams.sessionToken = session.sessionToken
    }

    // After credentials resolve, so an unsent write still proves them.
    if (unsentCall) {
      const unsentTool = tool
      const unsent = {
        params: contextParams,
        registry: resolvedSecretTraceRegistry,
        describe: (maskedParams: Record<string, unknown>) =>
          describeToolRequest(unsentTool, maskedParams),
        echo: unsentTool.dryRunOutput,
      }
      if (normalizedToolId !== mcpRunOperationTool.id || !tool.operation) {
        return await answerUnsentCall(unsentCall, unsent)
      }
      // The MCP block's operation is checked like an MCP tool's; a failed check throws like a
      // failed call.
      const checked = await executeDeclaredInternalOperation({
        toolId: normalizedToolId,
        tool,
        params: contextParams,
        context: checkOnlyContext(operationContext),
        signal: effectiveSignal,
        requestId,
        privateToolMetadataType,
        resolvedSecretTraceRegistry,
        internalSandboxProfile,
        authorizedServiceAccountCredential,
      })
      return await answerCheckedMcpCall(unsentCall, checked, unsent)
    }

    // Custom blocks (deploy-as-block) run in-process through WorkflowBlockHandler.
    // The runner is dynamic-imported from a server-only module so the client-bundled
    // tool registry never pulls in the executor/db dependency graph (a static or
    // dynamic executor import in the tool descriptor itself would break the client
    // build — and with it `getTool('workflow_executor')`).
    // Workflow-as-agent-tool runs in-process through WorkflowBlockHandler —
    // the same invocation boundary canvas child workflows use — so it takes one
    // admission slot and one top-level log row, and billing/observability match
    // the canvas workflow block.
    if (normalizedToolId === 'workflow_executor') {
      logger.info(`Running workflow tool ${toolId} in-process`, { requestId })
      const { runWorkflowTool } = await import('@/executor/handlers/workflow/tool-runner')
      const result = await runWorkflowTool(
        {
          ...contextParams,
          _context: {
            ...(contextParams._context as Record<string, unknown> | undefined),
            ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
            ...(scope.workflowId ? { workflowId: scope.workflowId } : {}),
            ...(scope.userId ? { userId: scope.userId } : {}),
            ...(scope.executionId ? { executionId: scope.executionId } : {}),
            ...(scope.callChain ? { callChain: scope.callChain } : {}),
            ...(scope.isDeployedContext !== undefined
              ? { isDeployedContext: scope.isDeployedContext }
              : {}),
            ...(scope.billingAttribution ? { billingAttribution: scope.billingAttribution } : {}),
          },
        },
        {
          abortSignal: effectiveSignal,
          resolvedSecretTraceRegistry,
          executorDelegationOrigin: executionContext?.executorDelegationOrigin,
          principal: executionContext?.principal,
          unrecordedModelCost: executionContext?.unrecordedModelCost,
          // Trusted `executionContext`, never `_context` — that bag spreads
          // model-reachable `contextParams._context` first, so a model could otherwise
          // inject its own env map or disable redaction.
          // Copied, not aliased: the child holds this map for its whole run, and a
          // write through it would corrupt the parent's env and every later sibling
          // tool call. Every other consumer of `ctx.environmentVariables` already
          // copies (`normalizeStringRecord`); this boundary is the longest-lived one.
          environmentVariables: { ...executionContext?.environmentVariables },
          piiBlockOutputRedaction: executionContext?.piiBlockOutputRedaction,
          // The child runs under this run's side-effect policy, so its own writes are decided.
          sideEffects: executionContext?.sideEffects,
          largeValueExecutionIds: [...(executionContext?.largeValueExecutionIds ?? [])],
          fileKeys: executionContext?.fileKeys,
        }
      )
      const endTime = new Date()
      return {
        ...result,
        output: postProcessToolOutput(normalizedToolId, result.output ?? {}),
        timing: {
          startTime: startTimeISO,
          endTime: endTime.toISOString(),
          duration: endTime.getTime() - startTime.getTime(),
        },
      }
    }

    if (normalizedToolId === 'deployed_block_executor') {
      logger.info(`Running custom block tool ${toolId}`, { requestId })
      const { runCustomBlockTool } =
        await import('@/executor/handlers/workflow/custom-block-tool-runner')
      // Forward the INVOKING run's identifiers so the child's log correlation
      // names a real execution instead of a freshly-minted phantom id. Taken
      // from the server-resolved scope, never from model-supplied params.
      const result = await runCustomBlockTool(
        {
          ...contextParams,
          _context: {
            ...(contextParams._context as Record<string, unknown> | undefined),
            ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
            ...(scope.workflowId ? { workflowId: scope.workflowId } : {}),
            ...(scope.userId ? { userId: scope.userId } : {}),
            ...(scope.executionId ? { executionId: scope.executionId } : {}),
            ...(scope.callChain ? { callChain: scope.callChain } : {}),
            ...(scope.isDeployedContext !== undefined
              ? { isDeployedContext: scope.isDeployedContext }
              : {}),
            ...(scope.billingAttribution ? { billingAttribution: scope.billingAttribution } : {}),
            requestId,
          },
        },
        {
          abortSignal: effectiveSignal,
          resolvedSecretTraceRegistry,
          principal: executionContext?.principal,
        }
      )
      const endTime = new Date()
      return {
        ...result,
        // Strip internal `__`-prefixed fields the same way every other tool path does,
        // so child-workflow internals never reach the agent's tool result.
        output: postProcessToolOutput(normalizedToolId, result.output ?? {}),
        timing: {
          startTime: startTimeISO,
          endTime: endTime.toISOString(),
          duration: endTime.getTime() - startTime.getTime(),
        },
      }
    }

    /** A direct call is audited by the use case that authorized its caller. */
    const auditContext =
      executionContext || operationContext?.copilotToolExecution
        ? operationContext
        : auditRun && createInternalToolOperationContext(auditRun)
    if (
      onWriteSent &&
      auditContext &&
      tool.effect === 'write' &&
      !tool.readsWhen?.(contextParams)
    ) {
      onWriteSent({
        toolId: normalizedToolId,
        toolName: tool.name,
        credentialId: auditedCredentialId,
        context: auditContext,
      })
    }

    if (tool.operation) {
      const codeNetwork =
        normalizedToolId === 'function_execute'
          ? codeNetworkFor({
              executionContext,
              params: contextParams,
              registry: resolvedSecretTraceRegistry,
            })
          : undefined
      const { envVarName } = hostedKeyInfo
      const billsUndeliveredFalJob =
        tool.hosting?.exactCostSettlement === 'falai' && !scope.copilotToolExecution
      if (envVarName && billsUndeliveredFalJob) {
        // A stopped run abandons this call, so it waits for the cost to be billed.
        trackInFlightWork(
          scope.executionId,
          new Promise<void>((resolve) => {
            settleHostedFalCall = resolve
          })
        )
      }
      const result = await executeDeclaredInternalOperation({
        toolId: normalizedToolId,
        tool,
        params: contextParams,
        context: operationContext,
        signal: effectiveSignal,
        requestId,
        privateToolMetadataType,
        resolvedSecretTraceRegistry,
        internalSandboxProfile,
        refreshCredential,
        authorizedServiceAccountCredential,
        codeNetwork,
        onFalCost:
          envVarName && billsUndeliveredFalJob
            ? (cost) => {
                billUndeliveredFalJob = () =>
                  billUndeliveredFalAICost({ cost, envVarName, ...falAIChargeScope(scope) })
              }
            : undefined,
      }).catch(async (error: unknown) => {
        const hint = codeNetwork?.failureHint()
        if (hint && error instanceof Error) error.message = `${error.message} ${hint}`
        if (authorizedServiceAccountCredential) {
          throw await explainExpiredServiceAccountToken(
            error,
            authorizedServiceAccountCredential.credentialId,
            requestId
          )
        }
        if (connectionMissingScopes.length > 0)
          await explainMissingScopes(error, tool, connectionMissingScopes)
        throw error
      })

      let finalResult = result
      if (tool.postProcess && result.success && !skipPostProcess) {
        try {
          finalResult = await tool.postProcess(result, contextParams, executeNestedTool, {
            signal: effectiveSignal,
          })
        } catch (error) {
          logger.error(`Post-processing error for ${toolId}`, {
            requestId,
            errorName: toError(error).name,
          })
        }
      }
      finalResult = await processFileOutputs(
        finalResult,
        tool,
        executionContext,
        operationContext,
        effectiveSignal
      )

      if (hostedKeyInfo.isUsingHostedKey && finalResult.success) {
        await applyHostedKeyCostToResult(
          finalResult,
          tool,
          contextParams,
          executionContext,
          requestId,
          hostedKeyInfo.envVarName
        )
        billUndeliveredFalJob = undefined
      } else if (hostedKeyForMetrics) {
        hostedKeyMetrics.recordFailed({ ...hostedKeyForMetrics, reason: 'other' })
      }

      const endTime = new Date()
      return {
        ...finalResult,
        ...(!finalResult.success && tool.retryable === false ? { retryable: false } : {}),
        output: postProcessToolOutput(normalizedToolId, finalResult.output ?? {}),
        timing: {
          startTime: startTimeISO,
          endTime: endTime.toISOString(),
          duration: endTime.getTime() - startTime.getTime(),
        },
      }
    }

    const useHostedKeyRetry = hostedKeyInfo.isUsingHostedKey && tool.retryable !== false
    const result = useHostedKeyRetry
      ? await executeWithRetry(
          () =>
            executeToolRequest(
              toolId,
              tool,
              contextParams,
              operationContext,
              effectiveSignal,
              resolvedSecretTraceRegistry
            ),
          {
            requestId,
            toolId,
            provider: tool.hosting?.byokProviderId || tool.id,
            envVarName: hostedKeyInfo.envVarName!,
            executionContext,
            reacquireAfterRetriesExhausted: async () => {
              const reacquiredEnvVar = await reacquireHostedKey(
                tool,
                contextParams,
                executionContext,
                requestId
              )
              if (!reacquiredEnvVar) return null
              // Re-point metric labels at the freshly acquired key.
              hostedKeyInfo.envVarName = reacquiredEnvVar
              if (hostedKeyForMetrics) hostedKeyForMetrics.key = reacquiredEnvVar
              return () =>
                executeToolRequest(
                  toolId,
                  tool,
                  contextParams,
                  operationContext,
                  effectiveSignal,
                  resolvedSecretTraceRegistry
                )
            },
          }
        )
      : await executeToolRequest(
          toolId,
          tool,
          contextParams,
          operationContext,
          effectiveSignal,
          resolvedSecretTraceRegistry
        ).catch(async (error: unknown) => {
          if (authorizedServiceAccountCredential) {
            await expireRejectedServiceAccountToken(error, contextParams.accessToken, requestId)
            throw await explainExpiredServiceAccountToken(
              error,
              authorizedServiceAccountCredential.credentialId,
              requestId
            )
          }
          if (connectionMissingScopes.length > 0)
            await explainMissingScopes(error, tool, connectionMissingScopes)
          throw error
        })

    let finalResult = result
    if (tool.postProcess && result.success && !skipPostProcess) {
      try {
        finalResult = await tool.postProcess(result, contextParams, executeNestedTool, {
          signal: effectiveSignal,
        })
      } catch (error) {
        const normalizedError = toError(error)
        logger.error(
          `Post-processing error for ${toolId}:`,
          projectToolLogMetadata(
            { error: normalizedError.message },
            resolvedSecretTraceRegistry,
            {
              errorName: normalizedError.name,
            },
            structuralOnlyToolLogs
          ),
          { requestId }
        )
        finalResult = result
      }
    }

    /** Persist declared file outputs before returning the tool result. */
    finalResult = await processFileOutputs(
      finalResult,
      tool,
      executionContext,
      operationContext,
      effectiveSignal
    )

    const endTime = new Date()
    const endTimeISO = endTime.toISOString()
    const duration = endTime.getTime() - startTime.getTime()

    if (hostedKeyInfo.isUsingHostedKey && finalResult.success) {
      await applyHostedKeyCostToResult(
        finalResult,
        tool,
        contextParams,
        executionContext,
        requestId,
        hostedKeyInfo.envVarName
      )
    } else if (hostedKeyForMetrics) {
      hostedKeyMetrics.recordFailed({ ...hostedKeyForMetrics, reason: 'other' })
    }

    const strippedOutput = postProcessToolOutput(normalizedToolId, finalResult.output ?? {})

    return {
      ...finalResult,
      ...(!finalResult.success && tool.retryable === false ? { retryable: false } : {}),
      output: strippedOutput,
      timing: {
        startTime: startTimeISO,
        endTime: endTimeISO,
        duration,
      },
    }
  } catch (error: any) {
    const normalizedError = toError(error)
    const databaseQueryError = findDatabaseQueryError(error)
    const databaseErrorCause = databaseQueryError ? describeError(error) : undefined
    const upstreamStatus: unknown = error?.status
    const hostedKeyFailure = hostedKeyForMetrics ? classifyHostedKeyFailure(error) : undefined
    /** Sim's own hosted key being refused or throttled is Sim's fault and Sim's capacity. */
    if (hostedKeyFailure && hostedKeyFailure !== 'other') markFailureKind(error, 'internal')
    const toolContext = toRecord(params._context)
    logFailureOnce(logger, 'Error executing tool', error, {
      metadata: () => ({
        requestId,
        toolId,
        workflowId: executionContext?.workflowId ?? undefined,
        executionId: executionContext?.executionId,
        blockId: typeof toolContext.blockId === 'string' ? toolContext.blockId : undefined,
        ...(typeof upstreamStatus === 'number' ? { status: upstreamStatus } : {}),
        ...projectToolLogMetadata(
          {
            ...(databaseErrorCause
              ? { cause: databaseErrorCause }
              : {
                  error: normalizedError.message,
                  stack: error instanceof Error ? error.stack : undefined,
                  ...(externalHttpFailures.has(error) ? { errorData: error.data } : {}),
                }),
          },
          resolvedSecretTraceRegistry,
          {
            errorName: normalizedError.name,
            hasStack: !databaseErrorCause && Boolean(error instanceof Error && error.stack),
            ...(databaseErrorCause ? { cause: databaseErrorCause } : {}),
          },
          structuralOnlyToolLogs
        ),
      }),
    })

    if (hostedKeyForMetrics && hostedKeyFailure) {
      hostedKeyMetrics.recordFailed({ ...hostedKeyForMetrics, reason: hostedKeyFailure })
    }

    let errorMessage = 'Unknown error occurred'
    let errorDetails = {}

    if (error instanceof Error) {
      errorMessage = databaseQueryError
        ? INTERNAL_DATABASE_ERROR_MESSAGE
        : error.message || `Error executing tool ${toolId}`
      // HTTP errors are thrown as Error instances carrying `status`/`statusText`/
      // `data` (see createTransformedErrorFromErrorInfo). Surface them on the
      // output so callers can branch on the status (e.g. treat 404 as a clean
      // no-match) — the object branch below only ran for non-Error throws.
      const httpStatus = (error as { status?: unknown }).status
      if (typeof httpStatus === 'number') {
        errorDetails = {
          status: httpStatus,
          statusText: (error as { statusText?: string }).statusText,
          data: (error as { data?: unknown }).data,
        }
      }
    } else if (typeof error === 'string') {
      errorMessage = error
    } else if (error && typeof error === 'object') {
      if (error.status) {
        errorMessage = `HTTP ${error.status}: ${error.statusText || 'Request failed'}`

        if (error.data) {
          if (typeof error.data === 'string') {
            errorMessage = `${errorMessage} - ${error.data}`
          } else if (error.data.message) {
            errorMessage = `${errorMessage} - ${error.data.message}`
          } else if (error.data.error) {
            errorMessage = `${errorMessage} - ${
              typeof error.data.error === 'string'
                ? error.data.error
                : JSON.stringify(error.data.error)
            }`
          }
        }

        errorDetails = {
          status: error.status,
          statusText: error.statusText,
          data: error.data,
        }
      } else if (error.message) {
        // Don't pass along "undefined (undefined)" messages
        if (error.message === 'undefined (undefined)') {
          errorMessage = `Error executing tool ${toolId}`
          if (error.status) {
            errorMessage += ` (Status: ${error.status})`
          }
        } else {
          errorMessage = error.message
        }

        if ((error as any).cause) {
          errorMessage = `${errorMessage} (${(error as any).cause})`
        }
      }
    }

    const endTime = new Date()
    const endTimeISO = endTime.toISOString()
    const duration = endTime.getTime() - startTime.getTime()
    const rawResponseData =
      error instanceof Error && 'data' in error ? (error as { data?: unknown }).data : undefined
    const responseData = isRecordLike(rawResponseData) ? rawResponseData : undefined
    const functionSandboxCost =
      normalizedToolId === 'function_execute' ? readFunctionSandboxCost(responseData) : undefined
    const functionErrorMessage =
      normalizedToolId === 'function_execute' ? readResponseErrorMessage(responseData) : undefined
    return {
      success: false,
      output: loggedFailureOutput(error, {
        ...errorDetails,
        ...(functionSandboxCost ? { cost: functionSandboxCost } : {}),
        ...(functionErrorMessage ? { errorMessage: functionErrorMessage } : {}),
      }),
      error: errorMessage,
      ...(toolNonRetryable ||
      responseData?.retryable === false ||
      isNonRetryableExecutionError(error)
        ? { retryable: false }
        : {}),
      ...filterUndefined({
        retryAfterMs: getRetryAfterMs(error),
        rateLimitReason: rateLimitReasonOf(error),
      }),
      // Sim's own status (hosted-key 429/503) survives the flattening from a
      // thrown error into a result object; an upstream provider's status stays
      // on `output` where it cannot be mistaken for ours.
      ...(error instanceof HttpError ? { statusCode: error.statusCode } : {}),
      timing: {
        startTime: startTimeISO,
        endTime: endTimeISO,
        duration,
      },
    }
  } finally {
    completePendingSecretActivation?.()
    await billUndeliveredFalJob?.()
    settleHostedFalCall?.()
  }
}

/**
 * Determines if a response or result represents an error condition
 */
function isErrorResponse(
  response: Response | any,
  data?: any
): { isError: boolean; errorInfo?: { status?: number; statusText?: string; data?: any } } {
  if (response && typeof response === 'object' && 'ok' in response) {
    if (!response.ok) {
      return {
        isError: true,
        errorInfo: {
          status: response.status,
          statusText: response.statusText,
          data: data,
        },
      }
    }
    return { isError: false }
  }

  if (response && typeof response === 'object' && 'success' in response) {
    return {
      isError: !response.success,
      errorInfo: response.success ? undefined : { data: response },
    }
  }

  if (data && typeof data === 'object') {
    if (data.error || data.success === false) {
      return {
        isError: true,
        errorInfo: { data: data },
      }
    }
  }

  return { isError: false }
}

/**
 * Checks whether a fully resolved URL points back to this Sim instance.
 * Loopback aliases are equivalent when protocol and port match because they
 * address the same self-hosted listener even when their origin strings differ.
 * Used to propagate cycle-detection headers on API blocks that target
 * the platform's own workflow execution endpoints via absolute URL.
 */
function isSelfOriginUrl(url: string): boolean {
  return [getBaseUrl(), getInternalApiBaseUrl()].some((baseUrl) => {
    if (isSameOrigin(url, baseUrl)) return true

    try {
      const target = new URL(url)
      const base = new URL(baseUrl)
      if (target.protocol !== base.protocol || target.port !== base.port) return false

      const targetHostname = unwrapIpv6Brackets(target.hostname.toLowerCase())
      const baseHostname = unwrapIpv6Brackets(base.hostname.toLowerCase())
      const targetIsLoopback = targetHostname === 'localhost' || isLoopbackIp(targetHostname)
      const baseIsLoopback = baseHostname === 'localhost' || isLoopbackIp(baseHostname)
      return targetIsLoopback && baseIsLoopback
    } catch {
      return false
    }
  })
}

interface ResolvedRetryConfig {
  maxRetries: number
  initialDelayMs: number
  maxDelayMs: number
}

function getRetryConfig(
  retry: ToolRetryConfig | undefined,
  params: Record<string, any>,
  method: string
): ResolvedRetryConfig | null {
  if (!retry?.enabled) return null

  const isIdempotent = ['GET', 'HEAD', 'PUT', 'DELETE'].includes(method.toUpperCase())
  if (retry.retryIdempotentOnly && !isIdempotent && !params.retryNonIdempotent) {
    return null
  }

  const maxRetries = Math.min(10, Math.max(0, Number(params.retries) || retry.maxRetries || 0))
  if (maxRetries === 0) return null

  return {
    maxRetries,
    initialDelayMs: Number(params.retryDelayMs) || retry.initialDelayMs || 500,
    maxDelayMs: Number(params.retryMaxDelayMs) || retry.maxDelayMs || 30000,
  }
}

function isRetryableFailure(error: unknown, status?: number): boolean {
  if (status === 429 || (status && status >= 500 && status <= 599)) return true
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ECONNABORTED') {
      return true
    }
    const msg = error.message.toLowerCase()
    if (isBodySizeLimitError(msg)) return false
    return msg.includes('timeout') || msg.includes('timed out')
  }
  return false
}

function shouldRetryWithoutReadingBody(
  status: number,
  headers: { get(name: string): string | null },
  retryConfig: ResolvedRetryConfig | null | undefined,
  isLastAttempt: boolean
): boolean {
  if (!retryConfig || isLastAttempt || !isRetryableFailure(null, status)) {
    return false
  }
  return (
    (parseRetryAfter(headers.get('retry-after'), Number.POSITIVE_INFINITY) ?? 0) <=
    retryConfig.maxDelayMs
  )
}

interface ExecuteDeclaredInternalOperationInput {
  toolId: string
  tool: InternalToolConfig
  params: Record<string, any>
  context?: InternalToolOperationContext
  signal?: AbortSignal
  requestId: string
  privateToolMetadataType?: PrivateToolMetadataType
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  internalSandboxProfile?: InternalSandboxProfile
  refreshCredential?: (signal: AbortSignal) => Promise<void>
  /** Service-account credential the executor authorized for this call (never from tool params). */
  authorizedServiceAccountCredential?: AuthorizedServiceAccountCredential
  /** The run's side-effect policy for a Function's code (never from tool params). */
  codeNetwork?: CodeNetwork
  onFalCost?: (cost: FalAICostMetadata) => void
}

function isFunctionExecuteBody(value: unknown): value is FunctionExecuteBody {
  return isPlainRecord(value) && typeof value.code === 'string'
}

interface FunctionSandboxCost {
  input: number
  output: number
  total: number
}

function readFunctionSandboxCost(value: unknown): FunctionSandboxCost | undefined {
  if (!isRecordLike(value) || !isRecordLike(value.output) || !isRecordLike(value.output.cost)) {
    return undefined
  }
  const { input, output, total } = value.output.cost
  if (
    typeof input !== 'number' ||
    !Number.isFinite(input) ||
    input < 0 ||
    typeof output !== 'number' ||
    !Number.isFinite(output) ||
    output < 0 ||
    typeof total !== 'number' ||
    !Number.isFinite(total) ||
    total < 0
  ) {
    return undefined
  }
  return { input, output, total }
}

/** A failed Function's thrown message alone, without the line and code its `error` carries. */
function readResponseErrorMessage(value: unknown): string | undefined {
  return isRecordLike(value) && typeof value.errorMessage === 'string'
    ? value.errorMessage
    : undefined
}

function isToolResponse(value: unknown): value is ToolResponse {
  return isRecordLike(value) && typeof value.success === 'boolean' && isRecordLike(value.output)
}

async function executeDeclaredInternalOperation({
  toolId,
  tool,
  params,
  context,
  signal,
  requestId,
  privateToolMetadataType,
  resolvedSecretTraceRegistry,
  internalSandboxProfile,
  refreshCredential,
  authorizedServiceAccountCredential,
  codeNetwork,
  onFalCost,
}: ExecuteDeclaredInternalOperationInput): Promise<ToolResponse> {
  const organizationScratch =
    toolId === 'function_execute' &&
    internalSandboxProfile === 'mothership' &&
    context?.copilotToolExecution === true &&
    (context.requestMode === 'agent' || context.requestMode === 'plan') &&
    Boolean(context.organizationId && context.chatId && context.userId) &&
    !context.workspaceId &&
    !context.workflowId
  const organizationAssistantIntegration =
    context?.copilotToolExecution === true &&
    context.requestMode === 'assistant' &&
    Boolean(context.organizationId && context.chatId && context.toolCallId && context.userId) &&
    !context.workspaceId &&
    !context.workflowId &&
    Boolean(tool.assistant && tool.oauth?.required)
  const organizationSourceRead =
    context?.organizationSourceRead === true &&
    Boolean(context.organizationId && context.userId) &&
    !context.workspaceId &&
    !context.workflowId &&
    tool.effect === 'read'
  if (
    !context ||
    (!context.workspaceId &&
      !organizationScratch &&
      !organizationAssistantIntegration &&
      !organizationSourceRead) ||
    (!context.executorDelegationOrigin && !context.userId && !context.copilotToolExecution)
  ) {
    throw new Error('Internal tool execution requires trusted execution scope')
  }

  const operationParams = projectToolModelInputParams(tool, params, resolvedSecretTraceRegistry)
  let operationInput = tool.operation.input(operationParams)
  const isRegisteredCustomTool = isCustomTool(toolId)
  const isFunctionOperation = toolId === 'function_execute' || isRegisteredCustomTool
  if (isFunctionOperation) {
    if (!isFunctionExecuteBody(operationInput)) {
      throw new Error('Function operation input must be an object')
    }
    operationInput = { ...operationInput, isCustomTool: isRegisteredCustomTool }
  }
  if (
    isRegisteredCustomTool &&
    isFunctionExecuteBody(operationInput) &&
    'schema' in operationInput &&
    'params' in operationInput
  ) {
    try {
      validateClientSideParams(
        operationInput.params as Record<string, any>,
        operationInput.schema as {
          type: string
          properties: Record<string, any>
          required?: string[]
        }
      )
    } catch (validationError) {
      throw markFailureKind(validationError, 'user')
    }
  }

  const headers = new Headers()
  const modelInput = tool.operation.modelInput
  const selectedModelInputPaths =
    modelInput?.mode === 'private-provenance'
      ? modelInput.inputPaths(operationParams)
      : modelInput?.mode === 'project'
        ? modelInput.privateInputPaths?.(operationParams)
        : undefined
  const modelInputMetadata = selectedModelInputPaths
    ? createModelInputProvenanceRequestMetadata(
        resolvedSecretTraceRegistry,
        selectedModelInputPaths
      )
    : undefined
  const secretProvenanceMetadata = tool.operation.secretProvenance?.request
    ? createPrivateSecretProvenanceRequestMetadata(
        resolvedSecretTraceRegistry,
        tool.operation.secretProvenance.request(operationParams)
      )
    : undefined
  if (modelInputMetadata || secretProvenanceMetadata) {
    if (!isPlainRecord(operationInput)) {
      throw new Error('Internal operation provenance requires an object input')
    }
    operationInput = addModelInputProvenanceToRequest(
      addModelInputProvenanceToRequest(operationInput, headers, modelInputMetadata),
      headers,
      secretProvenanceMetadata
    )
    if (modelInputMetadata && modelInput?.mode === 'project') {
      markModelInputProjected(headers)
    }
  }
  if (isPlainRecord(operationInput) && operationInput[PRIVATE_SECRET_PROVENANCE_FIELD]) {
    headers.set(PRIVATE_SECRET_PROVENANCE_HEADER, PRIVATE_SECRET_PROVENANCE_BUNDLE_V1)
  }
  if (privateToolMetadataType) {
    headers.set(PRIVATE_TOOL_METADATA_REQUEST_HEADER, privateToolMetadataType)
  }
  validateRequestBodySize(JSON.stringify(operationInput))
  const deadline = serializeExecutionDeadlineHeader(signal)
  if (deadline) headers.set(INTERNAL_EXECUTION_DEADLINE_HEADER, deadline)
  const billingAttribution = context.billingAttribution
  if (billingAttribution) {
    headers.set(BILLING_ATTRIBUTION_HEADER, serializeBillingAttributionHeader(billingAttribution))
  }
  if (context.callChain?.length) {
    headers.set(SIM_VIA_HEADER, serializeCallChain(context.callChain))
  }

  let response: Response
  if (isFunctionOperation) {
    if (!isFunctionExecuteBody(operationInput)) {
      throw new Error('Function operation input must be an object')
    }
    response = await executeFunctionTool({
      body: operationInput,
      headers,
      context: {
        ...context,
        userId: context.userId,
        workspaceId: context.workspaceId,
      },
      requestId,
      ...(signal ? { signal } : {}),
      ...(internalSandboxProfile ? { sandboxProfile: internalSandboxProfile } : {}),
      ...(codeNetwork ? { codeNetwork } : {}),
    })
  } else {
    const handler = await getInternalToolOperationHandler(toolId)
    if (!handler) throw new Error(`No internal operation registered for ${toolId}`)
    const requestedTimeout = Number(readRequestedDeadline(tool, params))
    const operationTimeout =
      Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(requestedTimeout, getMaxExecutionTimeout())
        : signal
          ? getMaxExecutionTimeout()
          : DEFAULT_EXECUTION_TIMEOUT_MS
    const operationController = createTimeoutAbortController(operationTimeout, signal)
    try {
      const result = await handler({
        toolId,
        input: operationInput,
        headers,
        // Always written, so only this executor's authorization can set it.
        context: { ...context, authorizedServiceAccountCredential },
        requestId,
        signal: operationController.signal,
        onFalCost,
      })
      if (
        result instanceof Response &&
        (result.status === 401 || result.status === 403) &&
        authorizedServiceAccountCredential &&
        typeof params.accessToken === 'string'
      ) {
        await forgetRefusedServiceAccountToken(
          params.accessToken,
          requestId,
          result.status === 403 ? REJECTED_TOKEN_MINIMUM_AGE_MS : undefined
        )
        await expireRefusedCoordinatedToken(params.accessToken, requestId)
      }
      if (result instanceof Response && result.status === 401 && refreshCredential) {
        await result.body?.cancel()
        operationController.signal.throwIfAborted()
        await refreshCredential(operationController.signal)
        operationController.signal.throwIfAborted()
        return await executeDeclaredInternalOperation({
          toolId,
          tool,
          params,
          context,
          signal: operationController.signal,
          requestId,
          privateToolMetadataType,
          resolvedSecretTraceRegistry,
          internalSandboxProfile,
          authorizedServiceAccountCredential,
          onFalCost,
        })
      }
      response = await presentInternalToolOperationResult(
        result,
        context,
        operationController.signal
      )
    } finally {
      operationController.cleanup()
    }
  }

  const responseBody = await readToolResponseBody(response, {
    requestId,
    toolId,
    signal,
    ...(privateToolMetadataType
      ? { maxBytes: MAX_TOOL_RESPONSE_BODY_BYTES + MAX_PRIVATE_TOOL_METADATA_OVERHEAD_BYTES }
      : {}),
  })
  response = new Response(new Uint8Array(responseBody), {
    status: response.status,
    statusText: response.statusText,
    headers: cloneResponseHeaders(response.headers),
  })

  const privateMetadata = await consumePrivateToolResponseMetadata(
    response,
    privateToolMetadataType,
    params,
    resolvedSecretTraceRegistry,
    toolId
  )
  response = privateMetadata.response

  if (!response.ok) {
    let errorData: unknown
    const errorText = await response.text()
    try {
      errorData = JSON.parse(errorText)
    } catch {
      errorData = errorText
    }
    throw withRateLimit(
      createInternalOperationFailure(
        { status: response.status, statusText: response.statusText, data: errorData },
        tool.errorExtractor
      ),
      response.headers
    )
  }

  if (tool.transformResponse) return tool.transformResponse(response, params, { signal })
  const responseData = await response.json()
  if (isToolResponse(responseData)) return responseData
  return {
    success: true,
    output:
      isRecordLike(responseData) && isRecordLike(responseData.output)
        ? responseData.output
        : (responseData as Record<string, any>),
  }
}

/**
 * A 401 whose body blames the scope rather than the token: Atlassian's gateway answers
 * `Unauthorized; scope does not match` for a valid token, and RFC 6750 names `insufficient_scope`.
 */
const SCOPE_REFUSAL_PATTERN = /scope does not match|insufficient_scope/i

function reportsScopeRefusal(error: Error): boolean {
  const data = 'data' in error ? error.data : undefined
  if (typeof data === 'string') return SCOPE_REFUSAL_PATTERN.test(data)
  if (data === undefined || data === null) return false
  try {
    return SCOPE_REFUSAL_PATTERN.test(JSON.stringify(data))
  } catch {
    return false
  }
}

/**
 * A 401 means the provider no longer accepts the token a saved service-account credential
 * resolved to. The rejected token is dropped from whichever cache holds it: a token coordinated
 * across workers is expired at once, and a token cached on this instance is forgotten, so the
 * next call mints a replacement rather than re-sending it. A 401 that only reports a missing scope
 * leaves the token in service, since a replacement would carry the same scopes. A pasted token
 * matches no cached token and is left alone.
 */
async function expireRejectedServiceAccountToken(
  error: unknown,
  accessToken: unknown,
  requestId: string
): Promise<void> {
  if (!(error instanceof Error) || !('status' in error) || error.status !== 401) return
  if (typeof accessToken !== 'string' || !accessToken || reportsScopeRefusal(error)) return
  await forgetRefusedServiceAccountToken(accessToken, requestId)
  await expireRefusedCoordinatedToken(accessToken, requestId)
}

/**
 * Expires a refused token coordinated across workers (a client-credentials grant's shared token),
 * so the next call on any worker mints a replacement. A token minted within
 * {@link REJECTED_TOKEN_MINIMUM_AGE_MS} is kept, since the refusal may come from the endpoint.
 */
async function expireRefusedCoordinatedToken(
  accessToken: string,
  requestId: string
): Promise<void> {
  try {
    const { invalidateCoordinatedClientToken } =
      await import('@/lib/credentials/coordinated-client-token')
    await invalidateCoordinatedClientToken(accessToken, {
      minimumAgeMs: REJECTED_TOKEN_MINIMUM_AGE_MS,
    })
  } catch (invalidationError) {
    logger.warn('Could not expire a service-account token the provider rejected', {
      requestId,
      error: toError(invalidationError).message,
    })
  }
}

/**
 * A 401 for a saved service-account token past the expiry its vendor stated when it was saved
 * becomes an error that says so and asks for a new token, keeping the provider's status and body
 * and the refusal's log attribution and logged response body. Any other failure, or one whose
 * expiry cannot be read, is returned unchanged.
 */
async function explainExpiredServiceAccountToken(
  error: unknown,
  credentialId: string,
  requestId: string
): Promise<unknown> {
  if (!(error instanceof Error) || !('status' in error) || error.status !== 401) return error
  try {
    const { explainExpiredSavedToken } = await import('@/lib/credentials/saved-token-expiry')
    const explained = await explainExpiredSavedToken(credentialId, {
      status: error.status,
      statusText: 'statusText' in error ? error.statusText : undefined,
      data: 'data' in error ? error.data : undefined,
    })
    if (!explained) return error
    if (externalHttpFailures.has(error)) externalHttpFailures.add(explained)
    return inheritFailureMarks(explained, error)
  } catch (lookupError) {
    logger.warn('Could not check whether a refused saved token had expired', {
      requestId,
      error: toError(lookupError).message,
    })
    return error
  }
}

/**
 * Makes a 401 or 403 for a connection that lacks scopes the tool needs name them and ask for a
 * reconnect. The error is edited in place, so it keeps the provider's status and body and its log
 * attribution. Any other failure is left unchanged.
 */
async function explainMissingScopes(
  error: unknown,
  tool: ToolDefinition,
  missingScopes: string[]
): Promise<void> {
  if (!(error instanceof Error) || !('status' in error) || !tool.oauth) return
  if (error.status !== 401 && error.status !== 403) return
  const { getServiceConfigByProviderId } = await import('@/lib/oauth/utils')
  const { provider } = tool.oauth
  const name = getServiceConfigByProviderId(provider)?.name ?? provider
  const one = missingScopes.length === 1
  const them = one ? 'it' : 'them'
  error.message = `This ${name} account was connected without ${one ? 'a permission' : 'permissions'} this action needs: ${missingScopes.join(', ')}. Reconnect ${name} to grant ${them}, or ask your admin if your organization blocks ${them}. ${name} answered: ${error.message}`
}

/**
 * Drops a refused service-account token from this instance's client-credential cache: an internal
 * operation answers 401 or 403, and an external request 401, when the provider refused it. The
 * next call mints a replacement: providers such as CrowdStrike Falcon and SailPoint fix a token's
 * scopes when it is minted, so a scope granted since then only reaches a new token. A 403 can also
 * come from Sim's own file-access refusal or a per-record permission, so the internal-operation
 * path passes `minimumAgeMs` for it and a token minted within that window is kept.
 */
async function forgetRefusedServiceAccountToken(
  accessToken: string,
  requestId: string,
  minimumAgeMs?: number
): Promise<void> {
  try {
    const { forgetRejectedClientCredentialToken } = await import('@/lib/oauth/credential-service')
    if (minimumAgeMs === undefined) forgetRejectedClientCredentialToken(accessToken)
    else forgetRejectedClientCredentialToken(accessToken, { minimumAgeMs })
  } catch (error) {
    logger.warn('Could not drop a service-account token the provider refused', {
      requestId,
      error: toError(error).message,
    })
  }
}

/** A tool or proxy URL the author configured that Sim refuses to call; the author's to fix. */
function invalidToolTarget(message: string): Error {
  return markFailureKind(new Error(message), 'user')
}

/** Executes one external tool request with DNS validation and IP pinning. */
async function executeToolRequest(
  toolId: string,
  tool: ToolConfig,
  params: Record<string, any>,
  context: InternalToolOperationContext | undefined,
  signal?: AbortSignal,
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
): Promise<ToolResponse> {
  const requestId = generateRequestId()
  try {
    const requestParams = prepareToolRequest(tool, params, resolvedSecretTraceRegistry)
    const { headers } = requestParams
    const fullUrl = new URL(requestParams.url).toString()
    const targetsThisSimInstance = isSelfOriginUrl(fullUrl)

    if (targetsThisSimInstance && tool.request.allowSameOrigin !== true) {
      throw invalidToolTarget(SAME_ORIGIN_EXTERNAL_TOOL_ERROR_MESSAGE)
    }

    if (targetsThisSimInstance) {
      const callChain = params._context?.callChain as string[] | undefined
      if (callChain && callChain.length > 0) {
        headers.set(SIM_VIA_HEADER, serializeCallChain(callChain))
      }
    }

    validateRequestBodySize(requestParams.body)
    const wireBody =
      requestParams.body && requestParams.bodyEncoding === 'gzip'
        ? await gzipAsync(requestParams.body)
        : requestParams.body

    const headersRecord: Record<string, string> = {}
    headers.forEach((value, key) => {
      headersRecord[key] = value
    })

    const retryConfig =
      tool.retryable === false || (context?.requestMode === 'assistant' && tool.effect === 'write')
        ? null
        : getRetryConfig(tool.request.retry, params, requestParams.method)
    const maxAttempts = retryConfig ? 1 + retryConfig.maxRetries : 1

    let response: Response | undefined
    let lastError: unknown
    const maxResponseBytes =
      tool.request.responseType === 'binary' ? MAX_FILE_SIZE : MAX_TOOL_RESPONSE_BODY_BYTES
    const nullBodyStatuses = new Set([101, 204, 205, 304])

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const isLastAttempt = attempt === maxAttempts - 1

      try {
        const urlValidation = await validateUrlWithDNS(fullUrl, 'toolUrl', 'requestTarget')
        if (!urlValidation.isValid) {
          throw invalidToolTarget(`Invalid tool URL: ${urlValidation.error}`)
        }

        let proxyOption: string | undefined
        if (requestParams.proxyUrl) {
          const proxyValidation = await validateAndPinProxyUrl(requestParams.proxyUrl)
          if (!proxyValidation.isValid) {
            throw invalidToolTarget(`Invalid proxy URL: ${proxyValidation.error}`)
          }
          proxyOption = proxyValidation.pinnedProxyUrl
        }

        const secureResponse = await secureFetchWithPinnedIP(fullUrl, urlValidation.resolvedIP, {
          profile: 'requestTarget',
          method: requestParams.method,
          headers: headersRecord,
          body: wireBody ?? undefined,
          timeout: requestParams.timeout,
          maxResponseBytes,
          signal,
          proxyUrl: proxyOption,
          stripAuthOnRedirect: requestParams.stripAuthOnRedirect,
          redirectPolicy: requestParams.redirectPolicy,
          assertRedirectTarget:
            tool.request.allowSameOrigin === true
              ? undefined
              : (redirectUrl) => {
                  if (isSelfOriginUrl(redirectUrl)) {
                    throw invalidToolTarget(SAME_ORIGIN_EXTERNAL_TOOL_ERROR_MESSAGE)
                  }
                },
        })

        const responseHeaders = new Headers(secureResponse.headers.toRecord())

        if (
          nullBodyStatuses.has(secureResponse.status) ||
          shouldRetryWithoutReadingBody(
            secureResponse.status,
            responseHeaders,
            retryConfig,
            isLastAttempt
          )
        ) {
          secureResponse.body?.cancel().catch(() => {})
          response = new Response(null, {
            status: secureResponse.status,
            statusText: secureResponse.statusText,
            headers: responseHeaders,
          })
        } else {
          const bodyBuffer = await readToolResponseBody(secureResponse, {
            requestId,
            toolId,
            signal,
            maxBytes: secureResponse.ok ? maxResponseBytes : MAX_TOOL_RESPONSE_BODY_BYTES,
          })
          response = new Response(new Uint8Array(bodyBuffer), {
            status: secureResponse.status,
            statusText: secureResponse.statusText,
            headers: responseHeaders,
          })
        }
      } catch (error) {
        lastError = error
        if (signal?.aborted || !retryConfig || isLastAttempt || !isRetryableFailure(error)) {
          throw error
        }
        const delayMs = backoffWithJitter(attempt + 1, null, {
          baseMs: retryConfig.initialDelayMs,
          maxMs: retryConfig.maxDelayMs,
        })
        logger.warn(`Retrying ${toolId} after error (attempt ${attempt + 1}/${maxAttempts})`, {
          requestId,
          delayMs,
        })
        await sleep(delayMs)
        continue
      }

      if (
        retryConfig &&
        !isLastAttempt &&
        response &&
        !response.ok &&
        isRetryableFailure(null, response.status)
      ) {
        const retryAfterMs = parseRetryAfter(
          response.headers.get('retry-after'),
          Number.POSITIVE_INFINITY
        )
        if (retryAfterMs !== null && retryAfterMs > retryConfig.maxDelayMs) {
          logger.warn(
            `Retry-After (${retryAfterMs}ms) exceeds maxDelayMs (${retryConfig.maxDelayMs}ms), skipping retry`,
            { requestId }
          )
          break
        }
        try {
          await response.arrayBuffer()
        } catch {
          // Ignore errors when consuming body
        }
        const delayMs = backoffWithJitter(attempt + 1, retryAfterMs, {
          baseMs: retryConfig.initialDelayMs,
          maxMs: retryConfig.maxDelayMs,
        })
        logger.warn(
          `Retrying ${toolId} after HTTP ${response.status} (attempt ${attempt + 1}/${maxAttempts})`,
          { requestId, delayMs }
        )
        await sleep(delayMs)
        continue
      }

      break
    }

    if (!response) {
      throw lastError ?? new Error(`Request failed for ${toolId}`)
    }

    if (!response.ok) {
      let errorData: any
      try {
        const errorText = await response.text()
        try {
          errorData = JSON.parse(errorText)
        } catch {
          errorData = errorText
        }
      } catch {
        logger.error(`Failed to read response body for ${toolId}`, { requestId })
        errorData = null
      }

      const errorInfo: ErrorInfo = {
        status: response.status,
        statusText: response.statusText,
        data: errorData,
      }

      const errorToTransform = withRateLimit(
        createExternalHttpFailure(errorInfo, tool.errorExtractor),
        response.headers
      )
      const hasStructuredErrorPayload =
        isRecordLike(errorData) && ('error' in errorData || 'message' in errorData)

      if (response.status === 413 && !hasStructuredErrorPayload) {
        throw bodySizeLimitError()
      }

      throw errorToTransform
    }

    let responseData
    const status = response.status
    if (status === 202 || status === 204 || status === 205) {
      responseData = { status }
    } else {
      if (tool.transformResponse) {
        responseData = null
      } else {
        try {
          responseData = await response.json()
        } catch (jsonError) {
          /** The endpoint answered with a body that is not JSON; not Sim's fault. */
          throw markFailureKind(
            new Error(`Failed to parse response from ${toolId}: ${jsonError}`),
            'third_party_server'
          )
        }
      }
    }

    const { isError, errorInfo } = isErrorResponse(response, responseData)

    if (isError) {
      throw createExternalHttpFailure(errorInfo, tool.errorExtractor)
    }

    if (tool.transformResponse) {
      // Forward the real body stream. Some transformResponse helpers (e.g. TikTok)
      // read via readResponseTextWithLimit, which requires `.body` (or Content-Length)
      // and otherwise mis-reports a false "response exceeded maximum size" error.
      const mockResponse = {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        url: fullUrl,
        body: response.body,
        json: async () => {
          try {
            return await response.json()
          } catch (error) {
            throw error instanceof SyntaxError
              ? markFailureKind(error, 'third_party_server')
              : error
          }
        },
        text: () => response.text(),
        arrayBuffer: () => response.arrayBuffer(),
        blob: () => response.blob(),
      } as Response

      /**
       * A transform throws a plain `Error` to report what the provider rejected (Slack's
       * `{ ok: false }` arrives as a 200). A `TypeError` from the transform itself is ours.
       */
      let data: ToolResponse
      try {
        data = await tool.transformResponse(mockResponse, params, { signal })
      } catch (transformError) {
        throw transformError instanceof Error &&
          Object.getPrototypeOf(transformError) === Error.prototype
          ? markFailureKind(transformError, 'third_party_client')
          : transformError
      }
      if (tool.request.responseType === 'binary' && data.success) {
        if (!context) throw new Error('Binary file output requires trusted execution context')
        const file = data.output?.file
        if (
          !isRecordLike(file) ||
          !Buffer.isBuffer(file.data) ||
          typeof file.name !== 'string' ||
          typeof file.mimeType !== 'string'
        ) {
          throw new Error('Binary download tools must return a buffered file output')
        }
        return await storeInternalToolFileResult(
          createInternalToolFileResult(
            { buffer: file.data, name: file.name, mimeType: file.mimeType },
            (stored) => ({ ...data, output: { ...data.output, file: stored } })
          ),
          context,
          (body) => {
            if (!isToolResponse(body)) throw new Error('Invalid binary tool response')
            return body
          },
          signal
        )
      }
      return data
    }

    return {
      success: true,
      output: responseData.output || responseData,
      error: undefined,
    }
  } catch (error: any) {
    handleResponseSizeLimitError(error)

    handleBodySizeLimitError(error)

    if (isRetryableNetworkError(error)) markFailureKind(error, 'third_party_server')

    throw error
  }
}

/**
 * Validates parameters on the client side before sending to the execute endpoint
 */
function validateClientSideParams(
  params: Record<string, any>,
  schema: {
    type: string
    properties: Record<string, any>
    required?: string[]
  }
) {
  if (!schema || schema.type !== 'object') {
    throw new Error('Invalid schema format')
  }

  const internalParamSet = new Set([
    '_context',
    '_toolSchema',
    'workflowId',
    'envVars',
    'workflowVariables',
    'blockData',
    'blockNameMapping',
  ])

  if (schema.required) {
    for (const requiredParam of schema.required) {
      if (!(requiredParam in params)) {
        throw new Error(`Required parameter missing: ${requiredParam}`)
      }
    }
  }

  for (const [paramName, paramValue] of Object.entries(params)) {
    if (internalParamSet.has(paramName)) {
      continue
    }

    const paramSchema = schema.properties[paramName]
    if (!paramSchema) {
      throw new Error(`Unknown parameter: ${paramName}`)
    }

    const type = paramSchema.type
    if (type === 'string' && typeof paramValue !== 'string') {
      throw new Error(`Parameter ${paramName} should be a string`)
    }
    if (type === 'number' && typeof paramValue !== 'number') {
      throw new Error(`Parameter ${paramName} should be a number`)
    }
    if (type === 'boolean' && typeof paramValue !== 'boolean') {
      throw new Error(`Parameter ${paramName} should be a boolean`)
    }
    if (type === 'array' && !Array.isArray(paramValue)) {
      throw new Error(`Parameter ${paramName} should be an array`)
    }
    if (type === 'object' && (typeof paramValue !== 'object' || paramValue === null)) {
      throw new Error(`Parameter ${paramName} should be an object`)
    }
  }
}

/**
 * Execute a dynamic MCP tool through the in-process operation registry.
 *
 * @param toolId - MCP tool ID in format "mcp-serverId-toolName"
 * @param params - Tool parameters
 * @param context - Trusted operation context
 * @param requestId - Request ID for logging
 * @param startTimeISO - Start time for timing
 */
async function executeMcpTool(
  toolId: string,
  params: Record<string, any>,
  context?: InternalToolOperationContext,
  requestId?: string,
  startTimeISO?: string,
  signal?: AbortSignal
): Promise<ToolResponse> {
  const actualRequestId = requestId || generateRequestId()
  const actualStartTime = startTimeISO || new Date().toISOString()

  try {
    logger.info(`Executing MCP tool: ${toolId}`, { requestId: actualRequestId })
    validateRequestBodySize(JSON.stringify(params))
    const handler = await getInternalToolOperationHandler(toolId)
    if (!handler) throw new Error(`No internal operation registered for ${toolId}`)
    const resultResponse = await handler({
      toolId,
      input: params,
      headers: new Headers(),
      context: context ?? { workflowId: '' },
      requestId: actualRequestId,
      signal,
    })
    const response = await presentInternalToolOperationResult(
      resultResponse,
      context ?? { workflowId: '' },
      signal
    )
    const responseBody = await readToolResponseBody(response, {
      requestId: actualRequestId,
      toolId,
      signal,
    })
    const result = JSON.parse(responseBody.toString('utf8')) as {
      success?: boolean
      data?: { output?: Record<string, unknown> }
      output?: Record<string, unknown>
      error?: string
    }

    const endTime = new Date()
    const endTimeISO = endTime.toISOString()
    const duration = endTime.getTime() - new Date(actualStartTime).getTime()

    if (!response.ok) {
      if (response.status === 413) {
        logger.error(`Request body too large for mcp:${toolId} (HTTP 413)`, {
          requestId: actualRequestId,
        })
        return {
          success: false,
          output: {},
          error: BODY_SIZE_LIMIT_ERROR_MESSAGE,
          timing: {
            startTime: actualStartTime,
            endTime: endTimeISO,
            duration,
          },
        }
      }

      const errorMessage =
        result.error || `MCP tool execution failed: ${response.status} ${response.statusText}`

      return {
        success: false,
        output: {},
        error: errorMessage,
        timing: {
          startTime: actualStartTime,
          endTime: endTimeISO,
          duration,
        },
      }
    }

    if (!result.success) {
      return {
        success: false,
        output: {},
        error: result.error || 'MCP tool execution failed',
        timing: {
          startTime: actualStartTime,
          endTime: endTimeISO,
          duration,
        },
      }
    }

    logger.info(`MCP tool ${toolId} executed successfully`, { requestId: actualRequestId })

    return {
      success: true,
      output: result.data?.output || result.output || result.data || {},
      timing: {
        startTime: actualStartTime,
        endTime: endTimeISO,
        duration,
      },
    }
  } catch (error) {
    const endTime = new Date()
    const endTimeISO = endTime.toISOString()
    const duration = endTime.getTime() - new Date(actualStartTime).getTime()

    /** These lines replace the block executor's, so they carry the run identity themselves. */
    const blockId = toRecord(params._context).blockId
    const runIdentity = {
      workflowId: context?.workflowId,
      executionId: context?.executionId,
      blockId: typeof blockId === 'string' ? blockId : undefined,
    }
    const errorMsg = toError(error).message
    if (isBodySizeLimitError(errorMsg)) {
      const failure = bodySizeLimitError()
      logFailureOnce(logger, 'Request body size limit exceeded for MCP tool', failure, {
        metadata: () => ({
          requestId: actualRequestId,
          toolId,
          ...runIdentity,
          ...projectToolLogMetadata(
            { originalError: errorMsg },
            context?.resolvedSecretTraceRegistry,
            { hasOriginalError: errorMsg.length > 0 }
          ),
        }),
      })
      return {
        success: false,
        output: loggedFailureOutput(failure),
        error: BODY_SIZE_LIMIT_ERROR_MESSAGE,
        timing: {
          startTime: actualStartTime,
          endTime: endTimeISO,
          duration,
        },
      }
    }

    const normalizedError = toError(error)
    logFailureOnce(logger, 'Error executing MCP tool', error, {
      metadata: () => ({
        requestId: actualRequestId,
        toolId,
        ...runIdentity,
        ...projectToolLogMetadata(
          {
            error: normalizedError.message,
            stack: error instanceof Error ? error.stack : undefined,
          },
          context?.resolvedSecretTraceRegistry,
          {
            errorName: normalizedError.name,
            hasStack: Boolean(error instanceof Error && error.stack),
          }
        ),
      }),
    })

    const errorMessage = getErrorMessage(error, `Failed to execute MCP tool ${toolId}`)

    return {
      success: false,
      output: loggedFailureOutput(error),
      error: errorMessage,
      timing: {
        startTime: actualStartTime,
        endTime: endTimeISO,
        duration,
      },
    }
  }
}
