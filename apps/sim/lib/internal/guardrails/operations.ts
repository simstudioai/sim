import { createLogger } from '@sim/logger'
import { authorizeWorkflowByWorkspacePermission } from '@sim/platform-authz/workflow'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { truncate } from '@sim/utils/string'
import { authorizeCredentialUseForAuth } from '@/lib/auth/credential-access'
import { AuthType } from '@/lib/auth/hybrid'
import {
  type BillingAttributionSnapshot,
  requireBillingAttributionHeader,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { checkExecutionUsageLimits } from '@/lib/billing/core/usage-gate-cache'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import {
  EGRESS_UNAVAILABLE_MESSAGE,
  isUnavailableFailure,
  statusForOrchestrationError,
} from '@/lib/core/orchestration/types'
import { inspectModelInputProvenanceRequest } from '@/lib/execution/model-input-provenance'
import { validateHallucination } from '@/lib/guardrails/validate-hallucination'
import { validateJson } from '@/lib/guardrails/validate-json'
import { validateRegex } from '@/lib/guardrails/validate-regex'
import { validatePIIViaHttp } from '@/lib/guardrails/validation-client'
import { GuardrailsOperationError } from '@/lib/internal/guardrails/errors'
import type { GuardrailsValidationInput } from '@/lib/internal/guardrails/input'
import {
  BedrockCredentialError,
  resolveBedrockCredentialSession,
} from '@/lib/internal/llm/bedrock-credential'
import { isDirectCredentialUse } from '@/lib/internal/tool-operations/direct-use'
import {
  internalToolHoldsGrants,
  type InternalToolOperationContext,
} from '@/lib/internal/tool-operations/types'
import { prepareCopilotEnvironmentContext } from '@/lib/mothership/environment-context'
import {
  assertPermissionsAllowed,
  ModelNotAllowedError,
  ProviderNotAllowedError,
} from '@/lib/permission-groups/permission-check'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { isAutoModel } from '@/providers/models'
import { isAbortError } from '@/providers/streaming-tool-loop-shared'
import type { BedrockCredentialSession } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

const logger = createLogger('GuardrailsOperation')

interface GuardrailsValidationResult {
  passed: boolean
  error?: string
  score?: number
  reasoning?: string
  detectedEntities?: unknown[]
  maskedText?: string
  cost?: number
}

export interface GuardrailsOperationOutput {
  success: true
  output: {
    passed: boolean
    validationType: string
    input?: unknown
    error?: string
    score?: number
    reasoning?: string
    detectedEntities?: unknown[]
    maskedText?: string
  }
}

export interface GuardrailsOperationContext {
  actorUserId: string
  executionContext: InternalToolOperationContext
  headers: Headers
  requestId: string
  signal?: AbortSignal
}

function fail(status: number, error: string): never {
  throw new GuardrailsOperationError(status, { error })
}

function failedVerdict(
  validationType: string,
  input: unknown,
  error: string
): GuardrailsOperationOutput {
  return {
    success: true,
    output: {
      passed: false,
      validationType,
      input,
      error,
    },
  }
}

function authenticatedCaller(context: GuardrailsOperationContext) {
  return {
    success: true,
    userId: context.actorUserId,
    authType: AuthType.INTERNAL_JWT,
  } as const
}

/** The scoring model's provider; sim-auto has none to look up (the lookup throws for it). */
function scoringProvider(model: string | undefined): string | undefined {
  if (!model || isAutoModel(model)) return undefined
  return getProviderFromModel(model)
}

async function authorizeVertexCredential(
  input: GuardrailsValidationInput,
  context: GuardrailsOperationContext
): Promise<void> {
  if (!input.vertexCredential || scoringProvider(input.model) !== 'vertex') return
  const access = await authorizeCredentialUseForAuth(authenticatedCaller(context), {
    credentialId: input.vertexCredential,
    workflowId: input.workflowId,
    callerUserId: context.actorUserId,
    direct: isDirectCredentialUse(context.executionContext),
  })
  if (!access.ok) {
    logger.warn('Vertex credential access denied', {
      requestId: context.requestId,
      error: access.error,
      credentialId: input.vertexCredential,
    })
    fail(401, access.error || 'Unauthorized')
  }
}

/**
 * Resolves the saved AWS credential a Bedrock scoring call signs with, for the
 * acting user within the workflow's workspace. A credential that fails here
 * fails the check: the call never falls back to inline keys or the
 * deployment's own AWS credentials.
 */
async function resolveBedrockSession(
  input: GuardrailsValidationInput,
  workspaceId: string,
  context: GuardrailsOperationContext
): Promise<BedrockCredentialSession | undefined> {
  if (!input.bedrockCredential || scoringProvider(input.model) !== 'bedrock') return undefined
  try {
    return await resolveBedrockCredentialSession({
      credentialId: input.bedrockCredential,
      actingUserId: context.actorUserId,
      workflowId: input.workflowId,
      workspaceId,
      executionId: context.executionContext.executionId,
      auditContext: context.executionContext,
      signal: context.signal,
    })
  } catch (error) {
    context.signal?.throwIfAborted()
    if (!(error instanceof BedrockCredentialError)) {
      if (isUnavailableFailure(error)) {
        logger.warn('Bedrock credential unavailable during an egress outage', {
          requestId: context.requestId,
        })
        fail(statusForOrchestrationError('unavailable'), EGRESS_UNAVAILABLE_MESSAGE)
      }
      logger.error('Failed to resolve the Bedrock credential', {
        requestId: context.requestId,
        error: toError(error).message,
      })
      fail(400, getErrorMessage(error, 'Credential error'))
    }
    if (error.reason === 'unauthorized') {
      logger.warn('Bedrock credential access denied', {
        requestId: context.requestId,
        credentialId: input.bedrockCredential,
      })
      fail(401, error.message)
    }
    fail(error.reason === 'unavailable' ? 503 : 400, error.message)
  }
}

async function prepareHallucinationContext(
  input: GuardrailsValidationInput,
  inputString: string,
  context: GuardrailsOperationContext
): Promise<{
  workspaceId: string
  billingAttribution: BillingAttributionSnapshot
  resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry
  bedrockSession?: BedrockCredentialSession
}> {
  if (!input.workflowId || typeof input.workflowId !== 'string') {
    throw new Error('Workflow context missing')
  }

  const authorization = await authorizeWorkflowByWorkspacePermission({
    workflowId: input.workflowId,
    userId: context.actorUserId,
    action: 'read',
  })
  if (!authorization.allowed || !authorization.workflow?.workspaceId) {
    throw new Error(authorization.message || 'Workflow not found or access denied.')
  }

  const workspaceId = authorization.workflow.workspaceId
  const resolvedSecretTraceRegistry = (
    await prepareCopilotEnvironmentContext(context.actorUserId, workspaceId)
  ).resolvedSecretTraceRegistry

  let billingAttribution: BillingAttributionSnapshot
  try {
    billingAttribution = requireBillingAttributionHeader(context.headers, {
      actorUserId: context.actorUserId,
      workspaceId,
    })
  } catch (error) {
    logger.error('Failed to establish billing attribution', { requestId: context.requestId, error })
    fail(400, 'Invalid billing attribution')
  }

  if (!input.model) throw new Error('Model missing')
  try {
    await assertPermissionsAllowed({
      userId: context.actorUserId,
      workspaceId,
      model: input.model,
      grants: internalToolHoldsGrants(context.executionContext, context.actorUserId),
    })
  } catch (error) {
    if (error instanceof ProviderNotAllowedError || error instanceof ModelNotAllowedError) {
      throw error
    }
    throw error
  }

  const usage = await checkExecutionUsageLimits(billingAttribution)
  if (usage.isExceeded) {
    fail(402, usage.message || 'Usage limit exceeded. Please upgrade your plan to continue.')
  }

  await authorizeVertexCredential(input, context)

  const provenanceInspection = inspectModelInputProvenanceRequest(context.headers, input)
  if (provenanceInspection.status === 'invalid') {
    fail(400, 'Invalid model input provenance')
  }
  const provenanceReady =
    provenanceInspection.status === 'verified'
      ? (
          await resolvedSecretTraceRegistry.importProvenanceForValueAtInputPath(
            provenanceInspection.value,
            inputString,
            ['input'],
            { trusted: true, origin: 'guardrailsTool.inputProvenance' }
          )
        ).success
      : true
  if (!provenanceReady || !resolvedSecretTraceRegistry.isComplete()) {
    fail(400, 'Model input provenance is unavailable')
  }

  const bedrockSession = await resolveBedrockSession(input, workspaceId, context)
  return { workspaceId, billingAttribution, resolvedSecretTraceRegistry, bedrockSession }
}

function convertInputToString(input: unknown): string {
  if (typeof input === 'string') return input
  if (input === null || input === undefined) return ''
  if (typeof input === 'object') return JSON.stringify(input)
  return String(input)
}

async function executeValidation(
  input: GuardrailsValidationInput,
  inputString: string,
  context: GuardrailsOperationContext,
  hallucinationContext?: Awaited<ReturnType<typeof prepareHallucinationContext>>
): Promise<GuardrailsValidationResult> {
  if (input.validationType === 'json') return validateJson(inputString)
  if (input.validationType === 'regex') {
    return input.regex
      ? validateRegex(inputString, input.regex)
      : { passed: false, error: 'Regex pattern is required' }
  }
  if (input.validationType === 'hallucination') {
    if (!input.knowledgeBaseId) {
      return { passed: false, error: 'Knowledge base ID is required for hallucination check' }
    }
    if (!input.model) {
      return { passed: false, error: 'Model is required for hallucination validation' }
    }
    if (!hallucinationContext) {
      throw new Error('Hallucination authorization context is unavailable')
    }
    return validateHallucination({
      userInput: inputString,
      knowledgeBaseId: input.knowledgeBaseId,
      threshold: input.threshold != null ? Number.parseFloat(input.threshold) : 3,
      topK: input.topK ? Number.parseInt(input.topK) : 10,
      model: input.model,
      apiKey: input.apiKey,
      providerCredentials: {
        azureEndpoint: input.azureEndpoint,
        azureApiVersion: input.azureApiVersion,
        vertexProject: input.vertexProject,
        vertexLocation: input.vertexLocation,
        vertexCredential: input.vertexCredential,
        bedrockAccessKeyId: input.bedrockAccessKeyId,
        bedrockSecretKey: input.bedrockSecretKey,
        bedrockRegion: input.bedrockRegion,
        bedrockSession: hallucinationContext.bedrockSession,
      },
      workflowId: input.workflowId,
      workspaceId: hallucinationContext.workspaceId,
      actorUserId: context.actorUserId,
      executionContext: context.executionContext,
      billingAttribution: hallucinationContext.billingAttribution,
      requestId: context.requestId,
      resolvedSecretTraceRegistry: hallucinationContext.resolvedSecretTraceRegistry,
      abortSignal: context.signal,
    })
  }
  if (input.validationType === 'pii') {
    try {
      return await validatePIIViaHttp(
        {
          text: inputString,
          entityTypes: input.piiEntityTypes || [],
          mode: input.piiMode === 'mask' ? 'mask' : 'block',
          language: input.piiLanguage || 'en',
          customPatterns: input.piiCustomPatterns,
        },
        context.signal
      )
    } catch (error) {
      if (isAbortError(error) || context.signal?.aborted) throw error
      return {
        passed: false,
        error: `PII validation failed: ${truncate(getErrorMessage(error), 950)}`,
        detectedEntities: [],
      }
    }
  }
  return { passed: false, error: 'Unknown validation type' }
}

async function recordHallucinationUsage(
  input: GuardrailsValidationInput,
  result: GuardrailsValidationResult,
  context: GuardrailsOperationContext,
  hallucinationContext: Awaited<ReturnType<typeof prepareHallucinationContext>> | undefined
): Promise<void> {
  if (!hallucinationContext || typeof result.cost !== 'number' || result.cost <= 0) return

  const { recordUsage } = await import('@/lib/billing/core/usage-log')
  try {
    await recordUsage({
      userId: context.actorUserId,
      workspaceId: hallucinationContext.workspaceId,
      ...toBillingContext(hallucinationContext.billingAttribution),
      entries: [
        {
          category: 'model',
          source: 'workflow',
          description: `guardrail-hallucination:${input.model ?? 'unknown'}`,
          cost: result.cost,
          sourceReference: `guardrail:${input.workflowId ?? 'unknown'}:${context.requestId}`,
        },
      ],
    })
    await checkAndBillPayerOverageThreshold(hallucinationContext.billingAttribution.billingEntity)
  } catch (error) {
    logger.error('Failed to record guardrail usage', { requestId: context.requestId, error })
  }
}

/** Executes one guardrail verdict without retrying provider or guardrail work. */
export async function executeGuardrailsValidation(
  input: GuardrailsValidationInput,
  context: GuardrailsOperationContext
): Promise<GuardrailsOperationOutput> {
  context.signal?.throwIfAborted()
  const validationType = input.validationType
  const originalInput = input.input

  if (!validationType) {
    return failedVerdict('unknown', originalInput || '', 'Missing required field: validationType')
  }
  if (originalInput === undefined || originalInput === null) {
    return failedVerdict(validationType, '', 'Input is missing or undefined')
  }
  if (!['json', 'regex', 'hallucination', 'pii'].includes(validationType)) {
    return failedVerdict(
      validationType,
      originalInput || '',
      'Invalid validationType. Must be "json", "regex", "hallucination", or "pii"'
    )
  }
  if (validationType === 'regex' && !input.regex) {
    return failedVerdict(
      validationType,
      originalInput || '',
      'Regex pattern is required for regex validation'
    )
  }
  if (validationType === 'hallucination' && !input.model) {
    return failedVerdict(
      validationType,
      originalInput || '',
      'Model is required for hallucination validation'
    )
  }
  if (validationType === 'hallucination' && !input.workflowId) {
    return failedVerdict(
      validationType,
      originalInput || '',
      'Workflow context is required for hallucination validation. Call this endpoint via a workflow execution, not directly.'
    )
  }

  const inputString = convertInputToString(originalInput)
  let hallucinationContext: Awaited<ReturnType<typeof prepareHallucinationContext>> | undefined
  if (validationType === 'hallucination') {
    try {
      hallucinationContext = await prepareHallucinationContext(input, inputString, context)
    } catch (error) {
      if (isAbortError(error) || context.signal?.aborted) throw error
      if (
        error instanceof GuardrailsOperationError ||
        error instanceof ProviderNotAllowedError ||
        error instanceof ModelNotAllowedError
      ) {
        if (error instanceof GuardrailsOperationError) throw error
        return failedVerdict(validationType, originalInput || '', error.message)
      }
      return failedVerdict(
        validationType,
        originalInput || '',
        getErrorMessage(error, 'Workflow not found or access denied.')
      )
    }
  }

  context.signal?.throwIfAborted()
  const result = await executeValidation(input, inputString, context, hallucinationContext)
  context.signal?.throwIfAborted()
  await recordHallucinationUsage(input, result, context, hallucinationContext)

  return {
    success: true,
    output: {
      passed: result.passed,
      validationType,
      input: originalInput,
      error: result.error,
      score: result.score,
      reasoning: result.reasoning,
      detectedEntities: result.detectedEntities,
      maskedText: result.maskedText,
    },
  }
}
