import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db, workflow as workflowTable, workflowDeploymentVersion } from '@sim/db'
import { createLogger } from '@sim/logger'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import { env } from '@/lib/core/config/env'
import type { OrchestrationErrorCode } from '@/lib/core/orchestration/types'
import { storedDigest } from '@/lib/core/security/keyed-digest'
import { generateRequestId } from '@/lib/core/utils/request'
import { getSocketServerUrl } from '@/lib/core/utils/urls'
import type { DbOrTx } from '@/lib/db/types'
import { NO_PERSON } from '@/lib/permission-groups/governed-subject'
import { captureServerEvent } from '@/lib/posthog/server'
import { validateTriggerWebhookConfigForDeploy } from '@/lib/webhooks/deploy'
import { normalizedStringify } from '@/lib/workflows/comparison/normalize'
import {
  DEPLOYMENT_ERROR_CODES,
  type DeploymentComponentStatus,
  isDeploymentOperationAction,
  isDeploymentOperationStatus,
  isNonRetryableDeploymentErrorCode,
  parseDeploymentReadiness,
} from '@/lib/workflows/deployment-lifecycle'
import {
  DEPLOYMENT_READINESS_COMPONENTS,
  type DeploymentAuditActor,
  enqueueWorkflowDeploymentPreparation,
  enqueueWorkflowUndeploySideEffects,
  notifySocketDeploymentChanged,
  processWorkflowDeploymentOutboxEvent,
} from '@/lib/workflows/deployment-outbox'
import {
  getDeploymentOperation,
  getWorkflowDeploymentStatus,
  prepareWorkflowDeployment,
  type PrepareWorkflowDeploymentParams,
  prepareWorkflowVersionActivation,
  type WorkflowDeploymentOperation,
  type WorkflowDeploymentStatus,
} from '@/lib/workflows/persistence/deployment-operations'
import {
  loadWorkflowDeploymentSnapshot,
  saveWorkflowToNormalizedTables,
  undeployWorkflow,
  updateDeploymentVersionMetadata,
} from '@/lib/workflows/persistence/utils'
import { validateWorkflowSchedules } from '@/lib/workflows/schedules'
import { emitWorkflowUndeployedEvent } from '@/lib/workspace-events/emitter'
import type { BlockState, WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('DeployOrchestration')

type DeploymentReadinessSummaryStatus = DeploymentComponentStatus | 'not_applicable'

export interface ActiveDeploymentResult {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

export interface DeploymentAttemptResult {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  /** Whether this attempt still describes the workflow's current deployment lifecycle. */
  isCurrent: boolean
  readiness: {
    webhooks: DeploymentReadinessSummaryStatus
    schedules: DeploymentReadinessSummaryStatus
    mcp: DeploymentReadinessSummaryStatus
  }
  requestedAt: string
  activatedAt?: string | null
  error?: {
    code: string
    message: string
    retryable: boolean
  } | null
}

/** Why an admission gate refused the graph a publish was about to make live. */
type GraphAdmissionRefusal = { message: string; code: OrchestrationErrorCode }

/**
 * The part of an admission that must be decided on the admission's own transaction, under the
 * workflow's deployment lock and before anything is written: whatever it reads about the live
 * deployment cannot change before the publish is admitted. It reads only through `tx`, since a
 * query on the global pool inside the transaction would hold a second connection.
 */
type LockedGraphAdmission = (tx: DbOrTx) => Promise<GraphAdmissionRefusal | null>

/**
 * Checks the graph a publish is about to make live, on the exact snapshot, before the admission
 * transaction opens: it answers a refusal, `null` to admit, or a {@link LockedGraphAdmission} for
 * what must be decided under the lock. `executor` is the caller's transaction when the publish
 * runs inside one, otherwise the pool. Required on every publish so a new caller decides its gate
 * rather than skipping it by omission.
 */
export type GraphAdmission = (
  graph: WorkflowState,
  executor: DbOrTx
) => Promise<GraphAdmissionRefusal | LockedGraphAdmission | null>

/**
 * The admission for a caller no permission group governs, such as the admin API or a test
 * fixture: it admits every graph. Named so that skipping the application gates is visible.
 */
export async function admitAnyGraph(): Promise<null> {
  return null
}

export interface PerformFullDeployParams {
  workflowId: string
  userId: string
  /**
   * Optional summary of what changed, stored on the created deployment version.
   * The copilot deploy tools require this; the UI deploy route sets it
   * separately via the version metadata endpoint, so it stays optional here.
   */
  versionDescription?: string
  /**
   * Optional name/label for the created deployment version. The copilot deploy
   * tools require this; the UI deploy route sets it via the version metadata
   * endpoint, so it stays optional here.
   */
  versionName?: string
  /** Stable identity for one logical deployment operation. */
  idempotencyKey?: string
  /** Correlation ID for logging and outbox tracing. */
  requestId?: string
  /**
   * Override the actor ID used for the `deployedBy` field. Defaults to `userId`.
   * Use `'admin-api'` for admin-initiated actions.
   */
  actorId?: string
  auditActor: DeploymentAuditActor
  captureAnalytics?: false
  /**
   * The application gates on the exact draft snapshot this deploy publishes (see
   * {@link GraphAdmission}): the acting principal's capabilities, and the fingerprint of the
   * draft the caller reviewed. Pass {@link admitAnyGraph} where no principal is governed.
   */
  admitDraft: GraphAdmission
}

/**
 * Resolves a mutation-lock denial to a message instead of throwing, so the entry
 * points below return their `{ success: false }` result shape rather than
 * surfacing a 500 to callers that expect one — matching `performRevertToVersion`.
 */
async function workflowLockDenial(workflowId: string): Promise<string | null> {
  try {
    await assertWorkflowMutable(workflowId)
    return null
  } catch (error) {
    if (error instanceof WorkflowLockedError) return error.message
    throw error
  }
}

export interface PerformFullDeployResult {
  success: boolean
  deployedAt?: Date
  version?: number
  deploymentVersionId?: string
  activeDeployment?: ActiveDeploymentResult | null
  latestDeploymentAttempt?: DeploymentAttemptResult | null
  error?: string
  errorCode?: OrchestrationErrorCode
  warnings?: string[]
}

/**
 * Admits a deployment through the v2 prepare/activate protocol. The candidate
 * version remains inactive until every required side effect is ready. Callers
 * that can replay a logical operation must provide a stable `idempotencyKey`;
 * `requestId` is correlation metadata only.
 */
export async function performFullDeploy(
  params: PerformFullDeployParams
): Promise<PerformFullDeployResult> {
  const { workflowId, userId } = params
  const actorId = params.actorId ?? userId
  const requestId = params.requestId ?? generateRequestId()
  const idempotencyKey = params.idempotencyKey ?? generateId()

  // Backstop for every caller — routes may assert first to render their own 423,
  // but the copilot deploy tools call this directly.
  const lockDenial = await workflowLockDenial(workflowId)
  if (lockDenial) return { success: false, error: lockDenial, errorCode: 'locked' }

  const [workflowRecord] = await db
    .select()
    .from(workflowTable)
    .where(eq(workflowTable.id, workflowId))
    .limit(1)

  if (!workflowRecord) {
    return { success: false, error: 'Workflow not found', errorCode: 'not_found' }
  }

  try {
    return await performStableFullDeploy({
      params,
      actorId,
      requestId,
      idempotencyKey,
    })
  } catch (error) {
    logger.error('Deployment preparation failed', { requestId, workflowId, error })
    return {
      success: false,
      error: getErrorMessage(error, 'Failed to prepare workflow deployment'),
      errorCode: 'internal',
    }
  }
}

/** Admits the supplied immutable graph and pending deployment work in the caller's transaction. */
export async function prepareWorkflowSnapshotDeployment(params: {
  params: PerformFullDeployParams
  actorId: string
  requestId: string
  idempotencyKey: string
  workflowState: WorkflowState
  tx?: DbOrTx
  workspaceOperationId?: string
}) {
  const workflowState = params.workflowState
  const admission = await params.params.admitDraft(workflowState, params.tx ?? db)
  if (admission && typeof admission !== 'function') {
    return { success: false as const, error: admission.message, errorCode: admission.code }
  }
  const validation = await validateDeploymentState(workflowState.blocks)
  if (!validation.success) return validation

  const requestIdentity = createDeploymentRequestIdentity(
    {
      action: 'deploy',
      workflowId: params.params.workflowId,
      userId: params.params.userId,
      workflowState: canonicalizeDeploymentWorkflowState(workflowState),
    },
    params.idempotencyKey
  )
  let outboxEventId: string | undefined
  const prepared = await prepareWorkflowDeployment({
    tx: params.tx,
    workflowId: params.params.workflowId,
    actorId: params.actorId,
    ...requestIdentity,
    workflowState,
    name: params.params.versionName,
    description: params.params.versionDescription,
    readinessComponents: DEPLOYMENT_READINESS_COMPONENTS,
    admit: admission ?? undefined,
    onPrepareTransaction: async (tx, operation) => {
      if (!operation.deploymentVersionId || operation.version === null) {
        throw new Error('Prepared deployment operation is missing its target version')
      }
      outboxEventId = await enqueueWorkflowDeploymentPreparation(tx, {
        protocolVersion: operation.protocolVersion,
        operationId: operation.id,
        generation: operation.generation,
        workflowId: operation.workflowId,
        deploymentVersionId: operation.deploymentVersionId,
        version: operation.version,
        userId: params.params.userId,
        auditActor: params.params.auditActor,
        captureAnalytics: params.params.captureAnalytics,
        requestId: params.requestId,
        checkpoints: {},
        workspaceOperationId: params.workspaceOperationId,
      })
    },
  })

  if (!prepared.success) {
    return {
      success: false as const,
      error: prepared.error,
      errorCode:
        prepared.reason === 'admission_refused'
          ? prepared.errorCode
          : mapPrepareFailureCode(prepared.reason),
    }
  }

  return { success: true as const, operation: prepared.operation, outboxEventId }
}

async function performStableFullDeploy(params: {
  params: PerformFullDeployParams
  actorId: string
  requestId: string
  idempotencyKey: string
}): Promise<PerformFullDeployResult> {
  const workflowState = await loadWorkflowDeploymentSnapshot(params.params.workflowId)
  if (!workflowState) {
    return {
      success: false,
      error: 'Failed to load workflow state',
      errorCode: 'validation',
    }
  }
  const prepared = await prepareWorkflowSnapshotDeployment({ ...params, workflowState })
  if (!prepared.success) return prepared
  return finishPreparedWorkflowDeployment(prepared, params.requestId)
}

/** Processes the exact admitted deployment without reading a newer editor draft. */
export async function finishPreparedWorkflowDeployment(
  prepared: { operation: WorkflowDeploymentOperation; outboxEventId?: string },
  requestId: string
): Promise<PerformFullDeployResult> {
  const processResult = await processStableDeploymentPreparationNow(
    prepared.outboxEventId,
    requestId
  )
  const [deploymentStatus, inlineFailure] = await Promise.all([
    getWorkflowDeploymentStatus(prepared.operation.workflowId),
    getInlinePreparationFailure(prepared.operation),
  ])
  if (inlineFailure) return inlineFailure
  const result = buildStableDeploymentResult(deploymentStatus, processResult)
  /**
   * The top-level version identifies the snapshot THIS call admitted, even
   * while cutover is still pending — otherwise callers would attribute the
   * deploy to the previous live version. `activeDeployment` keeps reporting
   * what is actually live.
   */
  return {
    ...result,
    version: prepared.operation.version,
    deploymentVersionId: prepared.operation.deploymentVersionId,
  }
}

/**
 * Reports terminal failure for the admitted attempt, even after a newer
 * operation has become the workflow's latest attempt.
 */
async function getInlinePreparationFailure(
  admitted: WorkflowDeploymentOperation
): Promise<{ success: false; error: string; errorCode: OrchestrationErrorCode } | null> {
  const operation = await getDeploymentOperation({
    workflowId: admitted.workflowId,
    operationId: admitted.id,
    generation: admitted.generation,
  })
  if (!operation) {
    return { success: false, error: 'Deployment operation not found', errorCode: 'not_found' }
  }
  if (operation.status === 'superseded') {
    return {
      success: false,
      error: 'Deployment was superseded by a newer operation',
      errorCode: 'conflict',
    }
  }
  if (operation.status !== 'failed') return null
  return {
    success: false,
    error: operation.errorMessage || 'Deployment preparation failed',
    errorCode:
      operation.errorCode === DEPLOYMENT_ERROR_CODES.webhookPathConflict
        ? 'conflict'
        : operation.errorCode === DEPLOYMENT_ERROR_CODES.invalidTriggerConfiguration
          ? 'validation'
          : 'internal',
  }
}

async function validateDeploymentState(
  blocks: Record<string, BlockState>
): Promise<
  | { success: true }
  | { success: false; error: string; errorCode: Extract<OrchestrationErrorCode, 'validation'> }
> {
  const scheduleValidation = validateWorkflowSchedules(blocks)
  if (!scheduleValidation.isValid) {
    return {
      success: false,
      error: `Invalid schedule configuration: ${scheduleValidation.error}`,
      errorCode: 'validation',
    }
  }
  const triggerValidation = await validateTriggerWebhookConfigForDeploy(blocks)
  if (!triggerValidation.success) {
    return {
      success: false,
      error: triggerValidation.error?.message || 'Invalid trigger configuration',
      errorCode: 'validation',
    }
  }
  return { success: true }
}

function canonicalizeDeploymentWorkflowState(
  workflowState: WorkflowState
): Record<string, unknown> {
  const { lastSaved: _lastSaved, edges, ...stableState } = workflowState
  const sortedEdges = [...edges].sort((left, right) => {
    if (left.id !== right.id) return left.id < right.id ? -1 : 1
    const normalizedLeft = normalizedStringify(left)
    const normalizedRight = normalizedStringify(right)
    if (normalizedLeft === normalizedRight) return 0
    return normalizedLeft < normalizedRight ? -1 : 1
  })
  return { ...stableState, edges: sortedEdges }
}

/**
 * The request's idempotency hash, stored with the operation (`storedDigest`: keyed under a usable
 * `ENCRYPTION_KEY`, since a deploy request carries the workflow's typed secrets), and the
 * idempotency key bound to it.
 */
function createDeploymentRequestIdentity(
  value: Record<string, unknown>,
  idempotencyKey: string
): Pick<PrepareWorkflowDeploymentParams, 'requestHash' | 'idempotencyKey'> {
  const requestHash = storedDigest(normalizedStringify(value), 'deployment-request').value
  return { requestHash, idempotencyKey: `${idempotencyKey}:request:${requestHash}` }
}

function mapPrepareFailureCode(
  reason:
    | 'workflow_not_found'
    | 'workflow_archived'
    | 'deployment_version_not_found'
    | 'idempotency_conflict'
    | 'invalid_request'
): OrchestrationErrorCode {
  if (reason === 'workflow_not_found' || reason === 'deployment_version_not_found') {
    return 'not_found'
  }
  if (reason === 'idempotency_conflict') return 'conflict'
  return 'validation'
}

async function processStableDeploymentPreparationNow(
  outboxEventId: string | undefined,
  requestId: string
): Promise<string | undefined> {
  if (!outboxEventId) return undefined
  try {
    return await processWorkflowDeploymentOutboxEvent(outboxEventId)
  } catch (error) {
    logger.warn('Inline deployment preparation errored; outbox will retry', {
      requestId,
      outboxEventId,
      error,
    })
    return 'processing_error'
  }
}

function buildStableDeploymentResult(
  status: WorkflowDeploymentStatus,
  processResult: string | undefined
): PerformFullDeployResult {
  const activeDeployment = status.activeDeployment
    ? {
        deploymentVersionId: status.activeDeployment.deploymentVersionId,
        version: status.activeDeployment.version,
        deployedAt: status.activeDeployment.deployedAt.toISOString(),
      }
    : null
  const latestDeploymentAttempt = summarizeDeploymentOperation(
    status.latestOperation,
    status.activeDeployment?.deploymentVersionId ?? null
  )
  const warning = getStableDeploymentWarning(
    latestDeploymentAttempt,
    processResult,
    activeDeployment !== null
  )

  return {
    success: true,
    deployedAt: status.activeDeployment?.deployedAt,
    version: status.activeDeployment?.version,
    deploymentVersionId: status.activeDeployment?.deploymentVersionId,
    activeDeployment,
    latestDeploymentAttempt,
    warnings: warning ? [warning] : undefined,
  }
}

/**
 * Returns the active deployment and latest attempt without mutating deployment state.
 */
export async function getWorkflowDeploymentSummary(workflowId: string): Promise<{
  activeDeployment: ActiveDeploymentResult | null
  latestDeploymentAttempt: DeploymentAttemptResult | null
  warnings?: string[]
}> {
  const result = buildStableDeploymentResult(
    await getWorkflowDeploymentStatus(workflowId),
    undefined
  )
  return {
    activeDeployment: result.activeDeployment ?? null,
    latestDeploymentAttempt: result.latestDeploymentAttempt ?? null,
    warnings: result.warnings,
  }
}

function summarizeDeploymentOperation(
  operation: WorkflowDeploymentOperation | null,
  activeDeploymentVersionId: string | null
): DeploymentAttemptResult | null {
  if (!operation) return null
  if (
    !isDeploymentOperationAction(operation.action) ||
    !isDeploymentOperationStatus(operation.status)
  ) {
    return null
  }
  const readiness = parseDeploymentReadiness(operation.componentReadiness)
  const componentStatus = (
    component: (typeof DEPLOYMENT_READINESS_COMPONENTS)[number]
  ): DeploymentReadinessSummaryStatus => readiness?.[component]?.status ?? 'not_applicable'

  return {
    id: operation.id,
    deploymentVersionId: operation.deploymentVersionId,
    version: operation.version,
    action: operation.action,
    status: operation.status,
    isCurrent:
      operation.status === 'active'
        ? operation.deploymentVersionId === activeDeploymentVersionId
        : operation.status !== 'superseded',
    readiness: {
      webhooks: componentStatus('webhooks'),
      schedules: componentStatus('schedules'),
      mcp: componentStatus('mcp'),
    },
    requestedAt: operation.createdAt.toISOString(),
    activatedAt:
      operation.status === 'active' ? (operation.completedAt?.toISOString() ?? null) : null,
    error:
      operation.errorCode && operation.errorMessage
        ? {
            code: operation.errorCode,
            message: operation.errorMessage,
            retryable: !isNonRetryableDeploymentErrorCode(operation.errorCode),
          }
        : null,
  }
}

function getStableDeploymentWarning(
  attempt: DeploymentAttemptResult | null,
  processResult: string | undefined,
  hasActiveDeployment: boolean
): string | undefined {
  if (!attempt) return undefined
  if (attempt.status === 'active' && !attempt.isCurrent) {
    return 'The latest successful deployment attempt is historical; no matching deployment version is currently active.'
  }
  if (attempt.status === 'preparing' || attempt.status === 'activating') {
    if (processResult === 'processing_error') {
      return hasActiveDeployment
        ? 'Deployment preparation hit an error and will retry automatically. The prior workflow version remains active until cutover.'
        : 'Deployment preparation hit an error and will retry automatically. The workflow remains undeployed until activation.'
    }
    return hasActiveDeployment
      ? 'Deployment preparation is queued and may finish shortly. The prior workflow version remains active until cutover.'
      : 'Deployment preparation is queued and may finish shortly. The workflow remains undeployed until activation.'
  }
  if (attempt.status === 'failed') {
    return hasActiveDeployment
      ? 'Deployment preparation failed. The prior workflow version remains active.'
      : 'Deployment preparation failed. The workflow remains undeployed.'
  }
  if (attempt.status === 'superseded') {
    return 'This deployment attempt was superseded by a newer request.'
  }
  if (processResult === 'dead_letter' || processResult === 'not_found') {
    return 'Deployment activation completed, but its post-activation event could not be retried automatically.'
  }
  if (
    processResult === 'pending' ||
    processResult === 'processing' ||
    processResult === 'lease_lost'
  ) {
    return 'Deployment activation completed, and post-activation notifications are queued.'
  }
  return undefined
}

export interface PerformFullUndeployParams {
  workflowId: string
  userId: string
  requestId?: string
  /** Who the audit entry names, or `null` when the caller records its own. */
  auditActor: DeploymentAuditActor | null
}

export interface PerformFullUndeployResult {
  success: boolean
  error?: string
  errorCode?: OrchestrationErrorCode
  warnings?: string[]
}

/**
 * Performs a full workflow undeploy: marks the workflow as undeployed, queues
 * external cleanup transactionally, emits a telemetry event, and records an
 * audit log entry. Both the deploy API DELETE handler and the copilot undeploy
 * tools must use this single function.
 */
export async function performFullUndeploy(
  params: PerformFullUndeployParams
): Promise<PerformFullUndeployResult> {
  const { workflowId, userId, auditActor } = params
  const requestId = params.requestId ?? generateRequestId()

  const lockDenial = await workflowLockDenial(workflowId)
  if (lockDenial) return { success: false, error: lockDenial, errorCode: 'locked' }

  const [workflowRecord] = await db
    .select()
    .from(workflowTable)
    .where(eq(workflowTable.id, workflowId))
    .limit(1)

  if (!workflowRecord) {
    return { success: false, error: 'Workflow not found' }
  }

  const workflowData = workflowRecord as Record<string, unknown>
  let outboxEventId: string | undefined

  const result = await undeployWorkflow({
    workflowId,
    onUndeployTransaction: async (tx, undeploy) => {
      outboxEventId = await enqueueWorkflowUndeploySideEffects(tx, {
        workflowId,
        deploymentVersionIds: undeploy.deploymentVersionIds,
        userId,
        requestId,
      })
    },
  })
  if (!result.success) {
    return { success: false, error: result.error || 'Failed to undeploy workflow' }
  }

  logger.info(`Workflow undeployed successfully: ${workflowId}`, { requestId })

  try {
    const { PlatformEvents } = await import('@/lib/core/telemetry')
    PlatformEvents.workflowUndeployed({ workflowId })
  } catch (_e) {
    // Telemetry is best-effort
  }

  if (auditActor) {
    recordAudit({
      workspaceId: (workflowData.workspaceId as string) || null,
      actorId: auditActor.actorId,
      actorName: auditActor.actorName,
      action: AuditAction.WORKFLOW_UNDEPLOYED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: workflowId,
      resourceName: (workflowData.name as string) || undefined,
      description: `Undeployed workflow "${(workflowData.name as string) || workflowId}"`,
      ...(auditActor.actor ? { metadata: { actor: auditActor.actor } } : {}),
    })
  }

  await notifySocketDeploymentChanged(workflowId)
  const sideEffectWarning = await processDeploymentSideEffectsNow(outboxEventId, requestId)

  const undeployWorkspaceId = workflowData.workspaceId as string | null
  if (undeployWorkspaceId) {
    void emitWorkflowUndeployedEvent({
      workflowId,
      workflowName: (workflowData.name as string) || workflowId,
      workspaceId: undeployWorkspaceId,
    })
  }

  return { success: true, warnings: sideEffectWarning ? [sideEffectWarning] : undefined }
}

export interface PerformActivateVersionParams {
  workflowId: string
  version: number
  userId: string
  /** Metadata committed atomically with activation admission. */
  name?: string | null
  /** Metadata committed atomically with activation admission. */
  description?: string | null
  /** Stable identity for one logical activation operation. */
  idempotencyKey?: string
  /** Correlation ID for logging and outbox tracing. */
  requestId?: string
  /** Override the actor ID stored on the deployment operation. Defaults to `userId`. */
  actorId?: string
  auditActor: DeploymentAuditActor
  captureAnalytics?: false
  /**
   * The application gates on the stored version this activation makes live (see
   * {@link GraphAdmission}). Not consulted when the version is already active, since that makes
   * nothing new live. Pass {@link admitAnyGraph} where no principal is governed.
   */
  admitVersion: GraphAdmission
}

export interface PerformActivateVersionResult {
  success: boolean
  deployedAt?: Date
  activeDeployment?: ActiveDeploymentResult | null
  latestDeploymentAttempt?: DeploymentAttemptResult | null
  error?: string
  errorCode?: OrchestrationErrorCode
  warnings?: string[]
  name?: string | null
  description?: string | null
}

export interface PerformRevertToVersionParams {
  workflowId: string
  version: number | 'active'
  userId: string
  workflow: Record<string, unknown>
  request?: NextRequest
  /** Override the actor ID used in audit logs. Defaults to `userId`. */
  actorId?: string
  actorName?: string
  actorEmail?: string
  captureAnalytics?: false
  projectLegacyAudit?: boolean
  notifyRealtime?: boolean
}

export interface PerformRevertToVersionResult {
  success: boolean
  lastSaved?: number
  error?: string
  errorCode?: OrchestrationErrorCode
}

/**
 * Admits an existing version through the v2 prepare/activate protocol. Callers
 * that can replay a logical operation must provide a stable `idempotencyKey`.
 * Optional metadata is committed in the same transaction as a new activation
 * attempt. A metadata failure rolls back admission; a later preparation failure
 * is returned as a failure even though the already-admitted attempt and its
 * metadata remain durable and retryable through the deployment outbox.
 */
export async function performActivateVersion(
  params: PerformActivateVersionParams
): Promise<PerformActivateVersionResult> {
  const { workflowId, version, userId } = params
  const actorId = params.actorId ?? userId
  const requestId = params.requestId ?? generateRequestId()
  const idempotencyKey = params.idempotencyKey ?? generateId()

  const lockDenial = await workflowLockDenial(workflowId)
  if (lockDenial) return { success: false, error: lockDenial, errorCode: 'locked' }

  const [versionRow] = await db
    .select({
      id: workflowDeploymentVersion.id,
      state: workflowDeploymentVersion.state,
      isActive: workflowDeploymentVersion.isActive,
      name: workflowDeploymentVersion.name,
      description: workflowDeploymentVersion.description,
    })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, workflowId),
        eq(workflowDeploymentVersion.version, version)
      )
    )
    .limit(1)

  if (!versionRow?.state) {
    return { success: false, error: 'Deployment version not found', errorCode: 'not_found' }
  }

  if (versionRow.isActive) {
    const metadata = await updateDeploymentVersionMetadata({
      workflowId,
      version,
      name: params.name,
      description: params.description,
    })
    if (!metadata) {
      return { success: false, error: 'Deployment version not found', errorCode: 'not_found' }
    }
    const [workflowDeployment] = await db
      .select({ deployedAt: workflowTable.deployedAt })
      .from(workflowTable)
      .where(eq(workflowTable.id, workflowId))
      .limit(1)

    const status = await getWorkflowDeploymentStatus(workflowId)
    const stableResult = buildStableDeploymentResult(status, 'completed')
    return {
      success: true,
      deployedAt: stableResult.deployedAt ?? workflowDeployment?.deployedAt ?? new Date(),
      activeDeployment: stableResult.activeDeployment,
      latestDeploymentAttempt: stableResult.latestDeploymentAttempt,
      warnings: stableResult.warnings,
      ...metadata,
    }
  }

  const deployedState = versionRow.state as { blocks?: Record<string, unknown> }
  const blocks = deployedState.blocks
  if (!blocks || typeof blocks !== 'object') {
    return { success: false, error: 'Invalid deployed state structure', errorCode: 'validation' }
  }

  const admission = await params.admitVersion(versionRow.state as WorkflowState, db)
  if (admission && typeof admission !== 'function') {
    return { success: false, error: admission.message, errorCode: admission.code }
  }

  const scheduleValidation = validateWorkflowSchedules(blocks as Record<string, BlockState>)
  if (!scheduleValidation.isValid) {
    return {
      success: false,
      error: `Invalid schedule configuration: ${scheduleValidation.error}`,
      errorCode: 'validation',
    }
  }

  const triggerValidation = await validateTriggerWebhookConfigForDeploy(
    blocks as Record<string, BlockState>
  )
  if (!triggerValidation.success) {
    return {
      success: false,
      error: triggerValidation.error?.message || 'Invalid trigger configuration',
      errorCode: 'validation',
    }
  }

  try {
    return await performStableVersionActivation({
      workflowId,
      deploymentVersionId: versionRow.id,
      version,
      userId,
      actorId,
      auditActor: params.auditActor,
      captureAnalytics: params.captureAnalytics,
      name: params.name,
      description: params.description,
      requestId,
      idempotencyKey,
      admit: admission ?? undefined,
    })
  } catch (error) {
    logger.error('Version activation preparation failed', { requestId, workflowId, version, error })
    return {
      success: false,
      error: getErrorMessage(error, 'Failed to prepare version activation'),
      errorCode: 'internal',
    }
  }
}

async function performStableVersionActivation(params: {
  workflowId: string
  deploymentVersionId: string
  version: number
  userId: string
  actorId: string
  auditActor: DeploymentAuditActor
  captureAnalytics?: false
  name?: string | null
  description?: string | null
  requestId: string
  idempotencyKey: string
  admit?: LockedGraphAdmission
}): Promise<PerformActivateVersionResult> {
  const requestIdentity = createDeploymentRequestIdentity(
    {
      action: 'activate',
      workflowId: params.workflowId,
      deploymentVersionId: params.deploymentVersionId,
      version: params.version,
      userId: params.userId,
      name: params.name,
      description: params.description,
    },
    params.idempotencyKey
  )
  let outboxEventId: string | undefined
  let metadata: { name: string | null; description: string | null } | undefined
  const prepared = await prepareWorkflowVersionActivation({
    workflowId: params.workflowId,
    deploymentVersionId: params.deploymentVersionId,
    actorId: params.actorId,
    ...requestIdentity,
    readinessComponents: DEPLOYMENT_READINESS_COMPONENTS,
    admit: params.admit,
    onPrepareTransaction: async (tx, operation) => {
      if (!operation.deploymentVersionId || operation.version === null) {
        throw new Error('Prepared activation operation is missing its target version')
      }
      metadata =
        (await updateDeploymentVersionMetadata({
          workflowId: operation.workflowId,
          version: operation.version,
          name: params.name,
          description: params.description,
          tx,
        })) ?? undefined
      if (!metadata) throw new Error('Deployment version disappeared during activation admission')
      outboxEventId = await enqueueWorkflowDeploymentPreparation(tx, {
        protocolVersion: operation.protocolVersion,
        operationId: operation.id,
        generation: operation.generation,
        workflowId: operation.workflowId,
        deploymentVersionId: operation.deploymentVersionId,
        version: operation.version,
        userId: params.userId,
        auditActor: params.auditActor,
        captureAnalytics: params.captureAnalytics,
        requestId: params.requestId,
        checkpoints: {},
      })
    },
  })

  if (!prepared.success) {
    return {
      success: false as const,
      error: prepared.error,
      errorCode:
        prepared.reason === 'admission_refused'
          ? prepared.errorCode
          : mapPrepareFailureCode(prepared.reason),
    }
  }

  metadata ??=
    (await updateDeploymentVersionMetadata({
      workflowId: params.workflowId,
      version: params.version,
    })) ?? undefined
  if (!metadata) {
    return { success: false, error: 'Deployment version not found', errorCode: 'not_found' }
  }

  const processResult = await processStableDeploymentPreparationNow(outboxEventId, params.requestId)
  const [status, inlineFailure] = await Promise.all([
    getWorkflowDeploymentStatus(params.workflowId),
    getInlinePreparationFailure(prepared.operation),
  ])
  if (inlineFailure) return { ...inlineFailure, ...metadata }
  const result = buildStableDeploymentResult(status, processResult)
  return {
    success: result.success,
    deployedAt: result.deployedAt,
    activeDeployment: result.activeDeployment,
    latestDeploymentAttempt: result.latestDeploymentAttempt,
    warnings: result.warnings,
    ...metadata,
  }
}

async function processDeploymentSideEffectsNow(
  outboxEventId: string | undefined,
  requestId: string
): Promise<string | undefined> {
  if (!outboxEventId) {
    return 'Deployment state changed, but side-effect sync was not queued. Redeploy if triggers or schedules look stale.'
  }

  try {
    const result = await processWorkflowDeploymentOutboxEvent(outboxEventId)
    if (result === 'completed') return undefined
    if (result === 'dead_letter' || result === 'not_found') {
      logger.error('Deployment side-effect sync cannot be retried automatically', {
        requestId,
        outboxEventId,
        result,
      })
      return 'Deployment saved, but trigger, schedule, and MCP sync could not be queued. Redeploy if triggers or schedules look stale.'
    }

    logger.warn('Deployment side-effect sync queued for retry', {
      requestId,
      outboxEventId,
      result,
    })
    return 'Deployment saved. Trigger, schedule, and MCP sync is queued and may finish shortly.'
  } catch (error) {
    logger.warn('Deployment side-effect sync queued for retry', { requestId, outboxEventId, error })
    return 'Deployment saved. Trigger, schedule, and MCP sync is queued and may finish shortly.'
  }
}

/**
 * Reverts the current workflow draft to match a saved deployment version.
 * This matches the deployment modal's "load deployment" behavior and is used
 * by both the HTTP route and the mothership tool handler.
 */
export async function performRevertToVersion(
  params: PerformRevertToVersionParams
): Promise<PerformRevertToVersionResult> {
  const { workflowId, version, userId, workflow } = params
  const actorId = params.actorId ?? userId
  const versionLabel = String(version)

  const lastSaved = Date.now()
  let saveResult: { success: boolean; error?: string; errorCode?: OrchestrationErrorCode }
  try {
    await assertWorkflowMutable(workflowId)
    saveResult = await db.transaction(async (tx) => {
      await tx
        .select({ id: workflowTable.id })
        .from(workflowTable)
        .where(eq(workflowTable.id, workflowId))
        .limit(1)
        .for('update')

      const [stateRow] =
        version === 'active'
          ? await tx
              .select({ state: workflowDeploymentVersion.state })
              .from(workflowDeploymentVersion)
              .where(
                and(
                  eq(workflowDeploymentVersion.workflowId, workflowId),
                  eq(workflowDeploymentVersion.isActive, true)
                )
              )
              .limit(1)
          : await tx
              .select({ state: workflowDeploymentVersion.state })
              .from(workflowDeploymentVersion)
              .where(
                and(
                  eq(workflowDeploymentVersion.workflowId, workflowId),
                  eq(workflowDeploymentVersion.version, version)
                )
              )
              .limit(1)

      if (!stateRow?.state) {
        return { success: false, error: 'Deployment version not found' }
      }

      const deployedState = stateRow.state as {
        blocks?: Record<string, unknown>
        edges?: unknown[]
        loops?: Record<string, unknown>
        parallels?: Record<string, unknown>
        variables?: WorkflowState['variables']
      }
      if (!deployedState.blocks || !deployedState.edges) {
        return { success: false, error: 'Invalid deployed state structure' }
      }

      const hasDeploymentVariables = Object.hasOwn(deployedState, 'variables')
      const restoredState: WorkflowState = {
        blocks: deployedState.blocks,
        edges: deployedState.edges,
        loops: deployedState.loops || {},
        parallels: deployedState.parallels || {},
        lastSaved,
      } as WorkflowState
      if (hasDeploymentVariables) {
        restoredState.variables = deployedState.variables || {}
      }

      const result = await saveWorkflowToNormalizedTables(
        workflowId,
        restoredState,
        {
          /**
           * Actorless, and deliberately so. This is the executor-adjacent path:
           * it writes back a graph the workspace already deployed. A run
           * persisting its own state must not be refused because the member who
           * triggered it is in a group that withholds a block the deployment
           * uses — the deployment was authorized when it was created.
           */
          workspaceId: null,
          subject: NO_PERSON,
        },
        tx
      )
      if (!result.success) return result

      await tx
        .update(workflowTable)
        .set({
          ...(hasDeploymentVariables ? { variables: deployedState.variables || {} } : {}),
          lastSynced: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(workflowTable.id, workflowId))

      return result
    })
  } catch (error) {
    if (error instanceof WorkflowLockedError) {
      return { success: false, error: error.message, errorCode: 'validation' }
    }
    throw error
  }

  if (!saveResult.success) {
    return {
      success: false,
      error: saveResult.error || 'Failed to save deployed state',
      errorCode:
        saveResult.error === 'Deployment version not found'
          ? 'not_found'
          : saveResult.error === 'Invalid deployed state structure'
            ? 'internal'
            : 'internal',
    }
  }

  if (params.notifyRealtime !== false) {
    try {
      await fetch(`${getSocketServerUrl()}/api/workflow-reverted`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.INTERNAL_API_SECRET,
        },
        body: JSON.stringify({ workflowId, timestamp: lastSaved }),
      })
    } catch (error) {
      logger.error('Error sending workflow reverted event to socket server', error)
    }
  }

  const workspaceId = (workflow.workspaceId as string) || ''
  if (params.captureAnalytics !== false) {
    captureServerEvent(
      userId,
      'workflow_deployment_reverted',
      {
        workflow_id: workflowId,
        workspace_id: workspaceId,
        version: versionLabel,
      },
      workspaceId ? { groups: { workspace: workspaceId } } : undefined
    )
  }

  if (params.projectLegacyAudit !== false) {
    recordAudit({
      workspaceId: workspaceId || null,
      actorId,
      actorName: params.actorName,
      actorEmail: params.actorEmail,
      action: AuditAction.WORKFLOW_DEPLOYMENT_REVERTED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: workflowId,
      resourceName: (workflow.name as string) || undefined,
      description: `Reverted workflow to deployment version ${versionLabel}`,
      metadata: {
        targetVersion: versionLabel,
      },
      request: params.request,
    })
  }

  return {
    success: true,
    lastSaved,
  }
}
