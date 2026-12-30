import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  type Principal,
  resolvePrincipalAttribution,
  resolvePrincipalAuditAttribution,
  resolvePrincipalSubjectUserId,
} from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { OrchestrationError, type OrchestrationErrorCode } from '@/lib/core/orchestration/types'
import { withinDeadline } from '@/lib/core/utils/deadline'
import type { DbOrTx } from '@/lib/db/types'
import { listLiveWorkflowMcpToolsForWorkflow } from '@/lib/mcp/queries'
import { capabilityDeniedBy, capabilityRefusalError } from '@/lib/permission-groups/capabilities'
import { isCapabilityRefused } from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import type { PermissionAccess } from '@/lib/permission-groups/exemption-use.server'
import { notifyWorkflowReverted } from '@/lib/realtime/notify'
import { listDeployedWebhookUrls } from '@/lib/webhooks/deployed-urls'
import { requireWorkflowExecutionUserId } from '@/lib/workflows/application/authorization'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { withWorkflowBlockScope } from '@/lib/workflows/application/block-scope'
import type { ActiveWorkflowApplicationContext } from '@/lib/workflows/application/context'
import { requireMutableWorkflow } from '@/lib/workflows/application/mutability'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { resolvePrincipalWorkflowContext } from '@/lib/workflows/application/principal-scope'
import { draftSourceFingerprint } from '@/lib/workflows/application/read-workflow-source'
import { webhookTriggerAccess } from '@/lib/workflows/application/triggers'
import { checkNeedsRedeployment } from '@/lib/workflows/deployment-status'
import type { WorkflowLintReport } from '@/lib/workflows/editing/lint'
import { buildWorkflowLintReport } from '@/lib/workflows/editing/lint-report'
import {
  getWorkflowDeploymentSummary,
  type GraphAdmission,
  performActivateVersion,
  performFullDeploy,
  performFullUndeploy,
  performRevertToVersion,
} from '@/lib/workflows/orchestration'
import {
  findPreviousDeploymentVersion,
  loadWorkflowDeploymentVersionState,
  updateDeploymentVersionMetadata,
} from '@/lib/workflows/persistence/utils'
import { hasNewGenericWebhookTrigger } from '@/lib/workflows/triggers/health'
import type { WorkflowState } from '@/stores/workflows/workflow/types'
import { genericWebhookTriggerBlockIds } from '@/triggers/webhook-url'

const logger = createLogger('WorkflowDeployments')

export interface DeployWorkflowInput {
  workflowId: string
  assertedWorkspaceId?: string
  name?: string
  description?: string
  requestId: string
  idempotencyKey?: string
  /**
   * Lint the version this deploy publishes and return the report as `lint`.
   * Opt-in because it costs reference lookups on every deploy, and only a
   * surface that presents the findings should pay for them.
   */
  lintDeployedVersion?: boolean
  /**
   * The `sf1:` fingerprint of the draft the caller means to publish (what a source apply answered
   * with as `base.fingerprint`): a draft that no longer has it is refused with `conflict`, nothing
   * deployed, so an edit made since the caller looked never goes live in its name.
   */
  expectedDraftFingerprint?: string
}

export interface UndeployWorkflowInput {
  workflowId: string
  assertedWorkspaceId?: string
  requestId: string
}

export interface ActivateWorkflowVersionInput {
  workflowId: string
  assertedWorkspaceId?: string
  version?: number
  transition: 'activate' | 'rollback'
  requestId: string
  idempotencyKey?: string
  name?: string | null
  description?: string | null
}

export interface ReadWorkflowDeploymentStatusInput {
  workflowId: string
  assertedWorkspaceId?: string
}

export interface RevertWorkflowVersionInput {
  workflowId: string
  assertedWorkspaceId?: string
  version: number | 'active'
}

export interface UpdateWorkflowVersionInput {
  workflowId: string
  assertedWorkspaceId?: string
  version: number
  name?: string | null
  description?: string | null
}

function throwDeploymentFailure(
  result: { error?: string; errorCode?: OrchestrationErrorCode },
  fallback: string
): never {
  if (!result.errorCode || result.errorCode === 'internal') {
    throw new Error(fallback)
  }
  throw new OrchestrationError(result.errorCode, result.error ?? fallback)
}

/**
 * How long a deploy waits for its lint. The lint reads credentials, tools, and
 * table schemas, so a slow lookup would otherwise hold a deploy that has
 * already committed. The lookups are not cancelled; the deploy only stops
 * waiting for them.
 */
const DEPLOYED_VERSION_LINT_BUDGET_MS = 5_000

/**
 * Lints the version a deploy admitted. That version serves callers once
 * activation completes, so it is linted even while activation is still pending.
 *
 * Deploy does not refuse on lint: findings are advisory, and some depend on the
 * identity that runs the workflow. But a caller that deployed without linting
 * would otherwise first learn of a block that cannot run from a failed live
 * execution. Linting is best-effort: a failure or an exhausted budget returns
 * `null` and never fails the deploy that preceded it.
 */
async function lintDeployedVersion(
  context: ActiveWorkflowApplicationContext,
  deploymentVersionId: string,
  subjectUserId: string | null
): Promise<WorkflowLintReport | null> {
  try {
    return await withinDeadline(
      () =>
        withWorkflowBlockScope(context, async () =>
          buildWorkflowLintReport(
            await loadWorkflowDeploymentVersionState(
              context.workflowId,
              deploymentVersionId,
              context.workspaceId
            ),
            { workflowId: context.workflowId, workspaceId: context.workspaceId, subjectUserId },
            { deployed: true }
          )
        ),
      Date.now() + DEPLOYED_VERSION_LINT_BUDGET_MS
    )
  } catch (error) {
    logger.warn('Deployed version lint did not complete', {
      workflowId: context.workflowId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/** A publish refused because the draft no longer has the fingerprint its caller expected. */
export class WorkflowDraftChangedError extends OrchestrationError {
  constructor() {
    super(
      'conflict',
      'The workflow draft changed since it was applied, so it was not deployed. Read it again to review the change, then deploy.'
    )
    this.name = 'WorkflowDraftChangedError'
  }
}

/** The draft gate a publish takes. */
interface DraftAdmission {
  admitDraft: GraphAdmission
}

/**
 * Where a publish goes live: the workflow whose running triggers it may keep,
 * in the workspace whose permission group governs the acting principal.
 */
interface PublishTarget {
  workflowId: string
  workspaceId: string
  workspaceOrganizationId?: string | null
}

/** What a gate leaves to decide on the admission's transaction, under the deployment lock. */
type LockedGate = (tx: DbOrTx) => Promise<OrchestrationError | null>

/**
 * The refusal a publish of these Generic Webhook triggers gets on `tx` when
 * any of them is not already running, read once under the deployment lock.
 * `null` when the publisher's group allows webhook triggers, even without an
 * exemption: then what is already running does not matter.
 */
function refuseNewWebhookTriggers(
  workflowId: string,
  blockIds: string[],
  access: PermissionAccess
): LockedGate | null {
  const withheld = [access.config, access.lifted?.config ?? null].some((config) =>
    capabilityDeniedBy('triggers.webhook', config)
  )
  if (!withheld) return null
  return async (tx) =>
    (await hasNewGenericWebhookTrigger(workflowId, blockIds, tx)) &&
    isCapabilityRefused('triggers.webhook', access)
      ? capabilityRefusalError('triggers.webhook')
      : null
}

/**
 * permission-group-enforced: triggers.webhook — a deploy or version activation
 * registers every trigger in the graph it publishes, so a Generic Webhook
 * trigger that is not already running makes the workflow reachable exactly as
 * enabling a paused one would, and is refused on the same terms
 * ({@link webhookTriggerAccess}). Other triggers are not governed by it. A
 * Generic Webhook the live deployment already runs, enabled, on the same block
 * is kept rather than created ({@link hasNewGenericWebhookTrigger}), so a
 * member the group restricts can still republish a workflow that has one. The
 * capability is decided before the admission transaction; what is live, under
 * its lock.
 */
async function webhookTriggerGate(
  principal: Principal,
  target: PublishTarget,
  graph: WorkflowState
): Promise<LockedGate | null> {
  const blockIds = genericWebhookTriggerBlockIds(graph.blocks)
  if (blockIds.length === 0) return null
  const access = await webhookTriggerAccess(principal, target)
  return access && refuseNewWebhookTriggers(target.workflowId, blockIds, access)
}

/**
 * permission-group-enforced: triggers.webhook — the same gate as
 * {@link webhookTriggerGate} for publishes by an acting person already
 * established, inside the caller's transaction: a fork sync deploys every copied
 * graph in the destination exactly as a deploy there would. Forking admits only
 * a person as its subject, so `userId` is the governed principal. The group is
 * read on the caller's transaction, once per sync, and only when a graph has a
 * trigger.
 */
export function webhookTriggerAdmissionForUser(
  userId: string,
  workspaceId: string,
  grants: boolean
): (workflowId: string) => GraphAdmission {
  let access: Promise<PermissionAccess> | undefined
  return (workflowId) => async (graph, executor) => {
    const blockIds = genericWebhookTriggerBlockIds(graph.blocks)
    if (blockIds.length === 0) return null
    access ??= resolvePermissionGroupAccess(userId, workspaceId, undefined, { grants }, executor)
    const refuse = refuseNewWebhookTriggers(workflowId, blockIds, await access)
    if (!refuse) return null
    return async (tx) => {
      const refusal = await refuse(tx)
      return refusal ? { message: refusal.message, code: refusal.code } : null
    }
  }
}

/**
 * Runs a publish under a gate the orchestration applies to the exact graph it
 * is about to make live. What the gate decides from the graph alone runs before
 * the admission transaction; what it leaves as a {@link LockedGate} runs inside
 * it, under the workflow's deployment lock, so a concurrent deployment cannot
 * change what is live between the check and the admission. The gate's own
 * error is thrown once the publish returns, so a capability refusal keeps its
 * detail code past the orchestration's result.
 */
async function withGraphAdmission<R>(
  gate: (graph: WorkflowState) => Promise<OrchestrationError | LockedGate | null>,
  publish: (admit: GraphAdmission) => Promise<R>
): Promise<R> {
  let refusal: OrchestrationError | null = null
  const settle = (error: OrchestrationError | null) => {
    refusal = error
    return error ? { message: error.message, code: error.code } : null
  }
  const result = await publish(async (graph) => {
    const verdict = await gate(graph)
    if (typeof verdict !== 'function') return settle(verdict)
    return async (tx) => settle(await verdict(tx))
  })
  if (refusal) throw refusal
  return result
}

/**
 * Runs a publish under the webhook-trigger gate alone: for a surface that
 * publishes a stored version, or a draft with no fingerprint to hold it to.
 */
export function withWebhookTriggerAdmission<R>(
  principal: Principal,
  target: PublishTarget,
  publish: (admit: GraphAdmission) => Promise<R>
): Promise<R> {
  return withGraphAdmission((graph) => webhookTriggerGate(principal, target, graph), publish)
}

/**
 * Runs a draft publish under its gates: the webhook-trigger capability, and,
 * when the caller holds `expected`, the draft check: the snapshot it publishes
 * must print with `expected`, the fingerprint of the draft the caller reviewed
 * or wrote. Every path that publishes a draft for a principal (a deploy, a chat
 * write that redeploys) spreads the admission into its publish. Returns the
 * publish's result, and throws the refusal when a gate is what refused it:
 * the capability refusal, or {@link WorkflowDraftChangedError}.
 */
export function withDeployAdmission<R>(
  principal: Principal,
  context: ActiveWorkflowApplicationContext,
  expected: string | undefined,
  publish: (admission: DraftAdmission) => Promise<R>
): Promise<R> {
  return withGraphAdmission(
    async (draft) => {
      const locked = await webhookTriggerGate(principal, context, draft)
      if (
        expected !== undefined &&
        (await draftSourceFingerprint(principal, context, draft)) !== expected
      ) {
        return new WorkflowDraftChangedError()
      }
      return locked
    },
    (admitDraft) => publish({ admitDraft })
  )
}

export const deployWorkflow = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.deploy,
  resolveContext: resolvePrincipalWorkflowContext<DeployWorkflowInput>,
  async execute({ principal, input, context }) {
    await requireMutableWorkflow(context.workflowId)
    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    const result = await withDeployAdmission(
      principal,
      context,
      input.expectedDraftFingerprint,
      (admission) =>
        performFullDeploy({
          workflowId: context.workflowId,
          userId: attribution.attributedUserId,
          actorId: attribution.attributedUserId,
          auditActor: resolvePrincipalAuditAttribution(principal),
          ...(principal.kind === 'delegated' ? { captureAnalytics: false as const } : {}),
          versionName: input.name,
          versionDescription: input.description,
          requestId: input.requestId,
          idempotencyKey: input.idempotencyKey,
          ...admission,
        })
    )
    if (!result.success) throwDeploymentFailure(result, 'Failed to deploy workflow')
    const lint =
      input.lintDeployedVersion && result.deploymentVersionId
        ? await lintDeployedVersion(
            context,
            result.deploymentVersionId,
            resolvePrincipalSubjectUserId(principal) ?? null
          )
        : null
    return {
      ...result,
      lint,
      workflowId: context.workflowId,
      workspaceId: context.workspaceId,
    }
  },
})

export const undeployWorkflow = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.undeploy,
  resolveContext: resolvePrincipalWorkflowContext<UndeployWorkflowInput>,
  async execute({ principal, input, context }) {
    if (!context.workflow.isDeployed) {
      throw new OrchestrationError('validation', 'Workflow is not deployed')
    }
    await requireMutableWorkflow(context.workflowId)
    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    /**
     * Read before the undeploy, which archives every live registration of this
     * workflow: the caller sees which tools went inactive on which servers,
     * rather than finding them gone from the server's tool list.
     */
    const archivedMcpTools = await listLiveWorkflowMcpToolsForWorkflow(context.workflowId)
    const result = await performFullUndeploy({
      workflowId: context.workflowId,
      userId: attribution.attributedUserId,
      auditActor: null,
      requestId: input.requestId,
    })
    if (!result.success) throw new Error(result.error || 'Failed to undeploy workflow')
    return {
      ...result,
      workflowId: context.workflowId,
      workspaceId: context.workspaceId,
      workflowName: context.workflow.name,
      archivedMcpTools,
    }
  },

  projectAudit: ({ result }) => ({
    action: AuditAction.WORKFLOW_UNDEPLOYED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: result.workflowId,
    resourceName: result.workflowName,
    description: `Undeployed workflow "${result.workflowName}"`,
  }),
})

export const activateWorkflowVersion = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.activateVersion,
  resolveContext: resolvePrincipalWorkflowContext<ActivateWorkflowVersionInput>,
  async execute({ principal, input, context }) {
    if (input.transition === 'rollback' && !context.workflow.isDeployed) {
      throw new OrchestrationError('validation', 'Workflow is not deployed')
    }
    await requireMutableWorkflow(context.workflowId)

    let version: number
    if (input.version !== undefined) {
      version = input.version
    } else {
      if (input.transition !== 'rollback') {
        throw new OrchestrationError('validation', 'Version is required for activation')
      }
      const previous = await findPreviousDeploymentVersion(context.workflowId)
      if (!previous.ok) {
        throw new OrchestrationError(
          'validation',
          previous.reason === 'no_active_version'
            ? 'Workflow has no active deployment to roll back from'
            : 'No previous deployment version to roll back to'
        )
      }
      version = previous.version
    }

    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    const result = await withWebhookTriggerAdmission(principal, context, (admitVersion) =>
      performActivateVersion({
        workflowId: context.workflowId,
        version,
        userId: attribution.attributedUserId,
        actorId: attribution.attributedUserId,
        auditActor: resolvePrincipalAuditAttribution(principal),
        ...(principal.kind === 'delegated' ? { captureAnalytics: false as const } : {}),
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        name: input.name,
        description: input.description,
        admitVersion,
      })
    )
    if (!result.success) throwDeploymentFailure(result, 'Failed to activate workflow version')
    return {
      ...result,
      workflowId: context.workflowId,
      workspaceId: context.workspaceId,
      version,
    }
  },
})

export const readWorkflowDeploymentStatus = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.read,
  resolveContext: resolvePrincipalWorkflowContext<ReadWorkflowDeploymentStatusInput>,
  async execute({ context }) {
    const deploymentSummary = await getWorkflowDeploymentSummary(context.workflowId)
    const isDeployed = deploymentSummary.activeDeployment !== null
    const attemptStatus = deploymentSummary.latestDeploymentAttempt?.status
    const [needsRedeployment, webhooks] = await Promise.all([
      isDeployed && attemptStatus !== 'preparing' && attemptStatus !== 'activating'
        ? checkNeedsRedeployment(context.workflowId)
        : false,
      isDeployed ? listDeployedWebhookUrls(context.workflowId) : [],
    ])
    return {
      workflow: context.workflow,
      workspaceId: context.workspaceId,
      isDeployed,
      needsRedeployment,
      webhooks,
      ...deploymentSummary,
    }
  },
})

export const revertWorkflowVersion = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.revertVersion,
  resolveContext: resolvePrincipalWorkflowContext<RevertWorkflowVersionInput>,
  async execute({ principal, input, context }) {
    const userId = requireWorkflowExecutionUserId(principal)
    await requireMutableWorkflow(context.workflowId)
    const result = await performRevertToVersion({
      workflowId: context.workflowId,
      version: input.version,
      userId,
      actorId: userId,
      workflow: context.workflow,
      captureAnalytics: false,
      projectLegacyAudit: false,
      notifyRealtime: false,
    })
    if (!result.success) throwDeploymentFailure(result, 'Failed to revert workflow version')
    if (result.lastSaved === undefined) {
      throw new Error('Successful workflow version revert returned no save timestamp')
    }
    return {
      workflowId: context.workflowId,
      workflowName: context.workflow.name,
      workspaceId: context.workspaceId,
      version: input.version,
      lastSaved: result.lastSaved,
    }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.WORKFLOW_DEPLOYMENT_REVERTED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: result.workflowId,
    resourceName: result.workflowName,
    description: `Reverted workflow to deployment version ${String(result.version)}`,
    metadata: { targetVersion: String(result.version) },
  }),
  afterSuccess: ({ result }) => notifyWorkflowReverted(result.workflowId, result.lastSaved),
})

export const updateWorkflowVersion = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.updateVersion,
  resolveContext: resolvePrincipalWorkflowContext<UpdateWorkflowVersionInput>,
  async execute({ input, context }) {
    const updated = await updateDeploymentVersionMetadata({
      workflowId: context.workflowId,
      version: input.version,
      name: input.name,
      description: input.description,
    })
    if (!updated) throw new OrchestrationError('not_found', 'Deployment version not found')
    return { workflowId: context.workflowId, version: input.version, ...updated }
  },
})
