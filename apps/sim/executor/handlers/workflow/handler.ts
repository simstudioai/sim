import { createLogger } from '@sim/logger'
import { findCause, getErrorMessage, toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { filterUndefined, isRecordLike } from '@sim/utils/object'
import type { Variable, WorkflowState } from '@sim/workflow-types/workflow'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { DelegatedWorkspaceAuthorizationError } from '@/lib/core/application'
import {
  inheritFailureMarks,
  markFailureKind,
  markFailureLogged,
} from '@/lib/core/errors/failure-log'
import { getExecutionDeadlineAt } from '@/lib/core/execution-limits'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { getExecutionEnvironment } from '@/lib/environment/utils'
import { buildNextCallChain, validateCallChain } from '@/lib/execution/call-chain'
import { trackInFlightWork, waitForInFlightWork } from '@/lib/execution/in-flight-work'
import { copyLargeValues } from '@/lib/execution/payloads/copy'
import { readWorkflowDefinitionAsExecutor } from '@/lib/internal/workflows/read-definition'
import { LoggingSession } from '@/lib/logs/execution/logging-session'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import { buildTraceSpans } from '@/lib/logs/execution/trace-spans/trace-spans'
import type { TraceSpan } from '@/lib/logs/types'
import { cleanupExecutionBase64Cache } from '@/lib/uploads/utils/user-file-base64.server'
import {
  admitCustomBlockChildExecution,
  buildCustomBlockCorrelation,
  createChildCancellationSignal,
} from '@/lib/workflows/custom-blocks/child-execution'
import { getCustomBlockAuthority } from '@/lib/workflows/custom-blocks/operations'
import {
  resolveStartBlockRunIdentity,
  type StartBlockRunIdentity,
} from '@/lib/workflows/executor/start-run-identity'
import { extractInputFieldsFromBlocks } from '@/lib/workflows/input-format'
import {
  scopeOutputBlockId,
  selectChildOutputSelectors,
} from '@/lib/workflows/streaming/output-selector'
import { parseWorkflowVariables } from '@/lib/workflows/variables/parse'
import { type CustomBlockOutput, isCustomBlockType } from '@/blocks/custom/build-config'
import type { BlockOutput } from '@/blocks/types'
import { Executor } from '@/executor'
import {
  BlockType,
  CHILD_EXECUTION_ID_OUTPUT_KEY,
  CHILD_TRACE_DISABLED_OUTPUT_KEY,
  DEFAULTS,
} from '@/executor/constants'
import {
  BoundarySafeError,
  type CustomBlockErrorType,
  type CustomBlockFailure,
  isBoundarySafeError,
} from '@/executor/errors/boundary'
import { ChildWorkflowPauseError, isChildWorkflowPauseError } from '@/executor/errors/child-pause'
import {
  ChildWorkflowError,
  formatWorkflowChainMessage,
} from '@/executor/errors/child-workflow-error'
import type {
  ChildWorkflowContext,
  ExecutionCallbacks,
  WorkflowNodeMetadata,
} from '@/executor/execution/types'
import {
  type BlockHandler,
  type ExecutionContext,
  type ExecutionResult,
  type ExecutorDelegationOrigin,
  START_BLOCK_METADATA_FIELD,
  type StartBlockRunMetadata,
  type StreamingExecution,
} from '@/executor/types'
import { attachExecutionResult, hasExecutionResult } from '@/executor/utils/errors'
import { getIterationContext } from '@/executor/utils/iteration-context'
import { parseJSON } from '@/executor/utils/json'
import { lazyCleanupInputMapping } from '@/executor/utils/lazy-cleanup'
import { createResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { isRunMetadataEnabled, resolveExecutorStartBlock } from '@/executor/utils/start-block'
import { Serializer } from '@/serializer'
import type { SerializedBlock } from '@/serializer/types'

const logger = createLogger('WorkflowBlockHandler')

/**
 * Trigger recorded on a custom block child's own log row. Distinct from
 * `'workflow'` (which means "invoked by another workflow") so the publisher can
 * tell who used their block apart from their own nested runs.
 */
const CUSTOM_BLOCK_TRIGGER = 'custom_block'

/** Read a dot-path (e.g. `content.text`) out of a block output object. */
function getValueAtPath(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key]
    return undefined
  }, source)
}

/**
 * Recover the trusted run metadata from the executing workflow's seeded
 * start-block output. Resume restores block states from the snapshot but never
 * rebuilds `ctx.startRunMetadata`, so the seeded output is the surviving copy.
 */
function readSeededStartRunMetadata(ctx: ExecutionContext): StartBlockRunMetadata | undefined {
  const resolution = resolveExecutorStartBlock(ctx.workflow?.blocks ?? [], {
    execution: 'manual',
    isChildWorkflow: false,
  })
  if (!resolution || !isRunMetadataEnabled(resolution.block)) return undefined

  const seeded = ctx.blockStates.get(resolution.blockId)?.output?.[START_BLOCK_METADATA_FIELD]
  return isRecordLike(seeded) ? (seeded as StartBlockRunMetadata) : undefined
}

/**
 * Remap a custom block's resolved input mapping from source-field ids to the
 * child workflow's current field names. The consumer's sub-block values are keyed
 * by the stable field id (so renames don't cook them); the child is addressed by
 * name. Legacy fields without an id are keyed by name and pass through unchanged.
 * Keys that match no current field are dropped.
 */
/**
 * Names of publisher-required custom block inputs the consumer left empty, checked
 * against the child's LIVE deployed Start fields — a required override whose field
 * was removed is inert, and a field added after publish has no override, so schema
 * drift can never block a run. `childWorkflowInput` is the post-remap mapping
 * (keyed by field name). Same empty semantics as the serializer's required check.
 */
export function findMissingRequiredCustomBlockInputs(
  requiredInputIds: string[],
  childBlocks: Record<string, unknown>,
  childWorkflowInput: Record<string, unknown>
): string[] {
  if (requiredInputIds.length === 0) return []
  const requiredIds = new Set(requiredInputIds)
  return extractInputFieldsFromBlocks(childBlocks)
    .filter((field) => requiredIds.has(field.id ?? field.name))
    .filter((field) => {
      const value = childWorkflowInput[field.name]
      return value === undefined || value === null || value === ''
    })
    .map((field) => field.name)
}

export function remapCustomBlockInputKeys(
  mapping: Record<string, unknown>,
  childBlocks: Record<string, unknown>
): Record<string, unknown> {
  const fields = extractInputFieldsFromBlocks(childBlocks)
  const remapped: Record<string, unknown> = {}
  for (const field of fields) {
    const key =
      field.id && field.id in mapping ? field.id : field.name in mapping ? field.name : null
    if (key === null) continue
    let value = mapping[key]
    // object/array inputs are authored in a JSON code editor, so their value is a
    // JSON *string*. Decode it against the child's real Start field type so the
    // child receives the actual object/array (or primitive) — not the string
    // re-encoded by the mapping's `JSON.stringify` (`"Theodore"` → `\"Theodore\"`).
    if ((field.type === 'object' || field.type === 'array') && typeof value === 'string') {
      try {
        value = JSON.parse(value)
      } catch {
        // Not valid JSON — pass the raw string through unchanged.
      }
    }
    remapped[field.name] = value
  }
  return remapped
}

/**
 * What a finished custom-block invocation tells the caller about its child run:
 * the handle that joins the child's spans at read time, or — when the publisher has
 * not opened this block — only that a child ran and was not traced. Never both, so
 * an unopened block has no handle for anything downstream to join.
 */
function buildChildTraceHandle(
  childExecutionId: string | undefined,
  traceChildRuns: boolean
): Record<string, unknown> {
  if (!childExecutionId) return {}
  return traceChildRuns
    ? { [CHILD_EXECUTION_ID_OUTPUT_KEY]: childExecutionId }
    : { [CHILD_TRACE_DISABLED_OUTPUT_KEY]: true }
}

type WorkflowTraceSpan = TraceSpan & {
  metadata?: Record<string, unknown>
  children?: WorkflowTraceSpan[]
  output?: (Record<string, unknown> & { childTraceSpans?: WorkflowTraceSpan[] }) | null
}

/**
 * A child workflow read refused because the run's delegation does not reach it, named for what
 * that almost always means: the workflow block names a workflow of another workspace (a raw id
 * copied across workspaces). Any other error is returned as it is.
 */
function childReadError(error: unknown, workflowId: string): unknown {
  if (!(error instanceof DelegatedWorkspaceAuthorizationError)) return error
  return new Error(
    `Child workflow ${workflowId} is not in this workspace, or this run may no longer read it: a workflow block runs only workflows of its own workspace.`,
    { cause: error }
  )
}

/**
 * Handler for workflow blocks that execute other workflows inline.
 * Creates sub-execution contexts and manages data flow between parent and child workflows.
 */
export class WorkflowBlockHandler implements BlockHandler {
  private serializer = new Serializer()

  canHandle(block: SerializedBlock): boolean {
    const id = block.metadata?.id
    return id === BlockType.WORKFLOW || id === BlockType.WORKFLOW_INPUT || isCustomBlockType(id)
  }

  async execute(
    ctx: ExecutionContext,
    block: SerializedBlock,
    inputs: Record<string, any>
  ): Promise<BlockOutput | StreamingExecution> {
    return this.executeCore(ctx, block, inputs)
  }

  async executeWithNode(
    ctx: ExecutionContext,
    block: SerializedBlock,
    inputs: Record<string, any>,
    nodeMetadata: WorkflowNodeMetadata
  ): Promise<BlockOutput | StreamingExecution> {
    return this.executeCore(ctx, block, inputs, nodeMetadata)
  }

  private async executeCore(
    ctx: ExecutionContext,
    block: SerializedBlock,
    inputs: Record<string, any>,
    nodeMetadata?: WorkflowNodeMetadata
  ): Promise<BlockOutput | StreamingExecution> {
    logger.info(`Executing workflow block: ${block.id}`)

    const blockTypeId = block.metadata?.id
    const isCustomBlock = isCustomBlockType(blockTypeId)

    // Whether this invocation publishes its child run to the caller: streams the
    // source workflow's block events live, and persists the handle that joins the
    // child's spans into the caller's trace at read time.
    //
    // The PUBLISHER decides, per block, org-wide — it is their workflow's internals
    // being exposed — and that decision is the whole policy: nothing downstream
    // re-checks who is reading. Resolved from `getCustomBlockAuthority` below, so it
    // is a server-side property of the block rather than anything a consumer's
    // workflow can assert. A regular workflow block is not a boundary at all; its
    // child is the same run and always belongs in the trace.
    let traceChildRuns = !isCustomBlock

    // Custom (deploy-as-block) blocks are an invocation boundary: resolve the bound
    // workflow + authority from the DB (never trust the serialized value) and run the
    // source workflow's LATEST deployment under its OWNER's authority, so a cross-
    // workspace consumer needs no permission on the source workflow. Owner deletion
    // cascade-deletes the workflow → the custom_block row, so the block never orphans.
    //
    // This is a STRONGER use of the owner than any other trigger makes, and the
    // difference is deliberate. A deployed API/schedule/webhook run acts as the
    // workspace billing account and reads the owner only as its personal-variable
    // fallback. A custom block instead runs wholly as the owner — both environment
    // slices, the billing actor, and the subject of its delegated tool calls —
    // because the contract it publishes is "this block behaves exactly as its
    // publisher built it", and the publisher's own integrations and personal keys
    // are part of that behavior for a consumer who can see none of them.
    // Unique ID per invocation — used to correlate child block events with this specific
    // workflow block execution, preventing cross-iteration child mixing in loop contexts.
    // Generated up front so the pre-`try` boundary failures below can carry it too.
    const instanceId = generateId()

    let workflowId = inputs.workflowId
    let loadUserId = ctx.userId
    let ownerPersonalEnvUserId: string | null = null
    let exposedOutputs: CustomBlockOutput[] = []
    let requiredInputIds: string[] = []
    if (isCustomBlock) {
      const authority = await getCustomBlockAuthority(blockTypeId as string, ctx.workspaceId)
      if (!authority) {
        // Routed through the same builder as in-`try` failures so the consumer gets
        // `errorType: 'unavailable'` and can branch on it, rather than a bare message.
        throw this.buildBoundaryFailure(
          new BoundarySafeError({
            errorType: 'unavailable',
            message: 'This custom block is no longer available',
          }),
          block,
          instanceId,
          undefined,
          traceChildRuns
        )
      }
      workflowId = authority.workflowId
      loadUserId = authority.ownerUserId
      ownerPersonalEnvUserId = authority.personalEnvUserId
      exposedOutputs = authority.exposedOutputs
      requiredInputIds = authority.requiredInputIds
      traceChildRuns = authority.traceChildRuns

      // Curation is required at publish, so this only trips on a row that
      // predates that rule. Fail loudly rather than fall back to exposing the
      // child's raw terminal state, which is what the boundary exists to stop.
      if (exposedOutputs.length === 0) {
        throw this.buildBoundaryFailure(
          new BoundarySafeError({
            errorType: 'unavailable',
            message:
              'This custom block exposes no outputs. Its publisher must re-publish it with at least one output selected.',
          }),
          block,
          instanceId,
          undefined,
          traceChildRuns
        )
      }
    }

    if (!workflowId) {
      throw new Error('No workflow selected for execution')
    }

    // Always run the latest deployment for custom blocks, even from a draft-context parent run.
    const useDeployed = isCustomBlock || ctx.isDeployedContext

    let childWorkflowName = workflowId

    const childCallChain = buildNextCallChain(ctx.callChain || [], workflowId)
    const depthError = validateCallChain(childCallChain)
    if (depthError) {
      // The depth message names nothing about the source, so it is consumer-safe
      // for a custom block too — but `childWorkflowName` is still the source
      // workflow id at this point, so a custom block must carry its own block
      // name instead of leaking that id across the invocation boundary.
      throw markFailureKind(
        new ChildWorkflowError({
          message: depthError,
          childWorkflowName: isCustomBlock
            ? block.metadata?.name || 'Custom block'
            : childWorkflowName,
          childWorkflowInstanceId: instanceId,
          ...(isCustomBlock
            ? { consumerFacing: { errorType: 'depth_limit' as const, message: depthError } }
            : {}),
        }),
        'user'
      )
    }

    let childWorkflowSnapshotId: string | undefined
    /** Unset for draft children, and for custom blocks so the consumer learns nothing of the source. */
    let childDeploymentVersionId: string | undefined
    /** Set for custom blocks only: the child's own execution id / log row. */
    let childExecutionId: string | undefined
    let childSession: LoggingSession | undefined
    let childResolvedSecretTraceRegistry = ctx.resolvedSecretTraceRegistry
    let childSessionStarted = false
    /** Set once the child's session reached a terminal state, so the catch doesn't re-complete it. */
    let childSessionFinalized = false
    let childCancellation: { signal: AbortSignal; dispose: () => void } | undefined
    let childExecutorDelegationOrigin: ExecutorDelegationOrigin | undefined
    /** Settled in `finally` once the child is fully done — see `trackInFlightWork`. */
    let settleChildRun: (() => void) | undefined
    try {
      if (!ctx.principal) {
        throw new Error('Workflow child loading requires an execution principal')
      }
      let workflowReadDelegationOrigin: ExecutorDelegationOrigin
      if (isCustomBlock) {
        workflowReadDelegationOrigin = {
          ...(loadUserId ? { subjectUserId: loadUserId } : {}),
          workflowId,
        }
      } else {
        if (!ctx.executorDelegationOrigin) {
          throw new Error('Child workflow loading requires executor delegation authority')
        }
        workflowReadDelegationOrigin = ctx.executorDelegationOrigin
      }
      if (!isCustomBlock) childExecutorDelegationOrigin = workflowReadDelegationOrigin
      // A custom block runs the source's latest deployment; if the source has been
      // undeployed there's nothing to run. `BoundarySafeError` marks the message as
      // safe to cross the invocation boundary verbatim (it names no source
      // internals), so the catch forwards it instead of the generic failure.
      if (isCustomBlock) {
        const { deployed } = await this.readChildDeployment(
          workflowId,
          workflowReadDelegationOrigin
        )
        if (!deployed) {
          throw new BoundarySafeError({
            errorType: 'not_deployed',
            message: 'This block’s workflow is not deployed. Redeploy it to use this block.',
          })
        }
      }

      if (useDeployed && !isCustomBlock) {
        const deployment = await this.readChildDeployment(workflowId, workflowReadDelegationOrigin)
        if (!deployment.deployed) {
          if (deployment.name) childWorkflowName = deployment.name
          const child = deployment.name ? `"${deployment.name}" (${workflowId})` : workflowId
          throw new Error(
            `Child workflow ${child} is not deployed. A deployed run calls the deployed version of each child workflow: deploy ${child}, then run again.`
          )
        }
      }

      const childWorkflow = useDeployed
        ? await this.loadChildWorkflowDeployed(workflowId, workflowReadDelegationOrigin)
        : await this.loadChildWorkflow(workflowId, workflowReadDelegationOrigin)

      if (!childWorkflow) {
        throw new Error(`Child workflow ${workflowId} not found`)
      }

      if (useDeployed && !childWorkflow.deploymentVersionId) {
        throw new Error(`Deployed child workflow ${workflowId} has no deployment version`)
      }

      const childWorkflowAuthority = useDeployed
        ? {
            workflowId,
            mode: 'deployment' as const,
            deploymentVersionId: childWorkflow.deploymentVersionId as string,
          }
        : { workflowId, mode: 'draft' as const }
      if (!isCustomBlock) {
        if (!childExecutorDelegationOrigin) {
          throw new Error('Child workflow execution is missing its delegation origin')
        }
        childExecutorDelegationOrigin = {
          ...childExecutorDelegationOrigin,
          currentWorkflow: childWorkflowAuthority,
        }
      }

      // Custom blocks are org-scoped and deliberately cross-workspace: the source
      // workflow lives in the publisher's workspace, not the consumer's. Their
      // boundary is the org overlay + `getCustomBlockAuthority`, so the
      // same-workspace assert (which guards regular workflow blocks) must be
      // skipped or every custom-block invocation from another workspace throws.
      if (!isCustomBlock) {
        this.assertChildWorkflowInWorkspace(workflowId, childWorkflow.workspaceId, ctx.workspaceId)
        // Recorded only once the child is known to be this workspace's, so a refusal never names
        // another workspace's version.
        childDeploymentVersionId = childWorkflow.deploymentVersionId
      }

      childWorkflowName = childWorkflow.name || 'Unknown Workflow'

      logger.info(
        `Executing child workflow: ${childWorkflowName} (${workflowId}), call chain depth ${ctx.callChain?.length || 0}`
      )

      let childWorkflowInput: Record<string, any> = {}

      if (inputs.inputMapping !== undefined && inputs.inputMapping !== null) {
        const normalized = parseJSON(inputs.inputMapping, inputs.inputMapping)

        if (isRecordLike(normalized)) {
          // Custom blocks key their mapping by the source field's stable id so a
          // rename never orphans the consumer's value; remap id → current name
          // before the child (which is addressed by name) receives it.
          const remapped = isCustomBlock
            ? remapCustomBlockInputKeys(
                normalized as Record<string, unknown>,
                childWorkflow.rawBlocks || {}
              )
            : (normalized as Record<string, unknown>)

          const cleanedMapping = await lazyCleanupInputMapping(
            ctx.workflowId || 'unknown',
            block.id,
            remapped,
            childWorkflow.rawBlocks || {}
          )
          childWorkflowInput = cleanedMapping as Record<string, any>
        } else {
          childWorkflowInput = {}
        }
      } else if (inputs.input !== undefined) {
        childWorkflowInput = inputs.input
      }

      if (isCustomBlock) {
        const missing = findMissingRequiredCustomBlockInputs(
          requiredInputIds,
          childWorkflow.rawBlocks || {},
          childWorkflowInput
        )
        if (missing.length > 0) {
          throw new BoundarySafeError({
            errorType: 'missing_inputs',
            message: `${block.metadata?.name || 'Custom block'} is missing required fields: ${missing.join(', ')}`,
          })
        }
      }

      childWorkflowSnapshotId = (
        await snapshotService.resolveSnapshot(workflowId, childWorkflow.workflowState)
      ).id

      const childDepth = (ctx.childWorkflowContext?.depth ?? 0) + 1
      const withinSseChildDepth = childDepth <= DEFAULTS.MAX_SSE_CHILD_DEPTH
      // Forwarding the consumer's SSE callbacks into a custom block's source run
      // streams the publisher's block names, inputs, outputs, and raw agent tokens
      // to whoever holds the stream. The publisher's `traceChildRuns` is what permits
      // that, and it is checked against no viewer — but it is a decision about what
      // the ORG may see, so it still requires a stream with a known, authenticated
      // consumer. `liveTraceViewerUserId` is set only by surfaces whose consumer is a
      // signed-in Sim user; chat deployments and the public API leave it unset, and a
      // publisher opting in has not thereby opted into an anonymous visitor on the
      // internet receiving their agent's raw tokens.
      const shouldPropagateCallbacks =
        withinSseChildDepth &&
        (!isCustomBlock || (traceChildRuns && Boolean(ctx.liveTraceViewerUserId)))
      const effectiveBlockId = nodeMetadata
        ? (nodeMetadata.originalBlockId ?? nodeMetadata.nodeId)
        : block.id
      const childOutputSelection = selectChildOutputSelectors(
        workflowId,
        childWorkflow.rawBlocks || {},
        ctx.selectedOutputs
      )
      if (childOutputSelection.ignored.length > 0) {
        logger.warn('Ignoring output selectors the child workflow cannot serve', {
          childWorkflowId: workflowId,
          ignored: childOutputSelection.ignored,
        })
      }
      if (childOutputSelection.targetsChildWorkflow && (isCustomBlock || !withinSseChildDepth)) {
        logger.warn('Ignoring child output selection the stream cannot carry', {
          childWorkflowId: workflowId,
          reason: isCustomBlock
            ? 'custom block child outputs cannot be selected for streaming'
            : 'selected output exceeds the maximum child workflow depth',
          maxDepth: DEFAULTS.MAX_SSE_CHILD_DEPTH,
        })
      }
      const childSelectedOutputs =
        isCustomBlock || !withinSseChildDepth ? [] : childOutputSelection.selectedOutputs
      const shouldStreamChild =
        shouldPropagateCallbacks && Boolean(ctx.stream) && childSelectedOutputs.length > 0

      if (!withinSseChildDepth && !isCustomBlock) {
        logger.info('Dropping SSE callbacks beyond max child depth', {
          childDepth,
          maxDepth: DEFAULTS.MAX_SSE_CHILD_DEPTH,
          childWorkflowName,
        })
      }

      if (shouldPropagateCallbacks) {
        const iterationContext = nodeMetadata ? getIterationContext(ctx, nodeMetadata) : undefined
        await ctx.onChildWorkflowInstanceReady?.(
          effectiveBlockId,
          instanceId,
          iterationContext,
          nodeMetadata?.executionOrder,
          ctx.childWorkflowContext
        )
      }

      // A custom block is an invocation boundary: the child runs under the SOURCE
      // workflow owner's identity, workspace, and environment — not the consumer's —
      // so it resolves credentials/integrations/env exactly as published and the
      // consumer needs no access to any of them. Billing follows the same boundary:
      // the child opens its own logging session against the source workspace, whose
      // payer is charged for everything it spends. Regular workflow blocks keep
      // running in the parent's context.
      let childUserId = ctx.userId
      let childWorkspaceId = ctx.workspaceId
      let childEnvVarValues = ctx.environmentVariables
      let childBillingAttribution = ctx.metadata.billingAttribution
      let childEnvVariablesForLogging = ctx.environmentVariables
      if (isCustomBlock) {
        if (!loadUserId) {
          throw new Error('Custom block source workflow has no owner')
        }
        if (!childWorkflow.workspaceId) {
          throw new Error('Custom block source workflow has no workspace')
        }
        const sourceWorkspaceId = childWorkflow.workspaceId
        childUserId = loadUserId
        childWorkspaceId = sourceWorkspaceId
        // Custom-block children authenticate internal tool calls as the source
        // owner in the source workspace, so the consumer's snapshot would fail
        // the internal routes' actor/workspace scope match. Resolve the
        // source-scoped payer instead — the same decision those routes made
        // themselves before attribution headers became required.
        //
        // Resolved before the environment because its `billedAccountUserId` is
        // the identity that environment resolution authorizes the workspace
        // slice against, and reading it from here costs no extra query.
        childBillingAttribution = await resolveBillingAttribution({
          actorUserId: loadUserId,
          workspaceId: sourceWorkspaceId,
        })
        /**
         * Two identities, exactly as a deployed run of this same workflow
         * resolves them: personal variables stay with the source owner, because
         * "behaves as published" includes the publisher's own keys, while
         * workspace variables authorize against the source workspace's billing
         * account — the identity a schedule or webhook on this workflow already
         * uses.
         *
         * Reading both slices as the owner made a custom block resolve a
         * narrower workspace selection than the very same workflow got on a
         * schedule, and fail outright once the owner left the source workspace.
         * Neither difference was visible to the consumer, who cannot see the
         * source workflow at all.
         */
        const ownerEnv = await getExecutionEnvironment(
          ownerPersonalEnvUserId,
          childBillingAttribution.billedAccountUserId,
          sourceWorkspaceId
        )
        childEnvVarValues = { ...ownerEnv.personalDecrypted, ...ownerEnv.workspaceDecrypted }
        childEnvVariablesForLogging = {
          ...ownerEnv.personalEncrypted,
          ...ownerEnv.workspaceEncrypted,
        }
        childResolvedSecretTraceRegistry = await createResolvedSecretTraceRegistry({
          personalEncrypted: ownerEnv.personalEncrypted,
          workspaceEncrypted: ownerEnv.workspaceEncrypted,
          personalDecrypted: ownerEnv.personalDecrypted,
          workspaceDecrypted: ownerEnv.workspaceDecrypted,
          decryptionFailures: ownerEnv.decryptionFailures,
          personalOwners: ownerEnv.personalOwners,
          workspaceUnredactedKeys: ownerEnv.workspaceUnredactedKeys,
          scope: { userId: loadUserId, workspaceId: sourceWorkspaceId },
        })
        if (ctx.resolvedSecretTraceRegistry) {
          const crossingProvenance =
            ctx.resolvedSecretTraceRegistry.exportCommittedProvenanceForValue(childWorkflowInput, {
              anonymous: true,
            })
          await childResolvedSecretTraceRegistry.importProvenance(crossingProvenance, {
            trusted: true,
            anonymous: true,
            origin: 'workflowHandler.childCrossing',
          })
        }
        // Admit against the source payer before any spend. No reservation — see
        // `admitCustomBlockChildExecution`.
        await admitCustomBlockChildExecution(childBillingAttribution)

        // A custom block's child is its own execution: its own id (the log row's
        // `execution_id` is unique), its own logging session against the SOURCE
        // workspace, and its own ledger rows. Everything below that differs from
        // a regular workflow block follows from that.
        childExecutionId = generateId()
        childSession = new LoggingSession(
          workflowId,
          childExecutionId,
          CUSTOM_BLOCK_TRIGGER,
          ctx.metadata.requestId,
          childExecutionId,
          // The consumer already pays one execution fee for the invoking run; the
          // child is part of that same logical run and must not add a second.
          { baseExecutionCharge: 0 }
        )
        childSession.setExecutionDeadlineAt(getExecutionDeadlineAt(ctx.abortSignal))
        childSession.setResolvedSecretTraceRegistry(childResolvedSecretTraceRegistry)
        const correlation = buildCustomBlockCorrelation({
          invokerExecutionId: ctx.executionId,
          invokerRequestId: ctx.metadata.requestId,
          invokerWorkflowId: ctx.workflowId,
          invokerWorkspaceId: ctx.workspaceId,
          blockType: blockTypeId as string,
        })
        childSessionStarted = await childSession.safeStart({
          userId: childUserId,
          actorUserId: childUserId,
          billingAttribution: childBillingAttribution,
          workspaceId: sourceWorkspaceId,
          deploymentVersionId:
            childWorkflowAuthority.mode === 'deployment'
              ? childWorkflowAuthority.deploymentVersionId
              : undefined,
          variables: childEnvVariablesForLogging,
          workflowState: childWorkflow.workflowState,
          ...(correlation ? { triggerData: { correlation } } : {}),
        })
        if (!childSessionStarted) {
          childExecutionId = undefined
          throw new Error('Custom block child logging failed to start')
        }
        childExecutorDelegationOrigin = {
          workflowId,
          executionId: childExecutionId,
          principal: {
            kind: 'system',
            serviceId: 'internal',
            workspaceId: sourceWorkspaceId,
            workflowId,
          },
          currentWorkflow: childWorkflowAuthority,
        }
        // The child no longer shares the parent's execution id, so it no longer
        // hears the parent's cancellation event — bridge it explicitly.
        childCancellation = await createChildCancellationSignal({
          parentSignal: ctx.abortSignal,
          parentExecutionId: ctx.executionId,
        })
        // Registered BEFORE the child starts and settled in `finally`, so the
        // tracked promise spans execution AND the terminal log write. A cancelled
        // parent drains at a moment when the child is still inside `execute`, so
        // registering only the finalization step would find nothing to await.
        trackInFlightWork(
          ctx.executionId,
          new Promise<void>((resolve) => {
            settleChildRun = resolve
          })
        )

        // Large values are scoped by execution id. ONE array is shared down the whole
        // chain rather than copied per hop: a nested custom block pushes its own child
        // id into this same list, so a trace that reaches a grandchild's values can
        // still read them at the top level.
        ctx.largeValueExecutionIds ??= []
        for (const id of [ctx.executionId, childExecutionId]) {
          if (id && !ctx.largeValueExecutionIds.includes(id)) ctx.largeValueExecutionIds.push(id)
        }
        childSession.setTraceLargeValueAccess({
          largeValueExecutionIds: ctx.largeValueExecutionIds,
          largeValueKeys: ctx.largeValueKeys,
          fileKeys: ctx.fileKeys,
          allowLargeValueWorkflowScope: ctx.allowLargeValueWorkflowScope,
        })
      }

      // Trusted run metadata for the child's Start block. Every field describes
      // the INVOKING run (the caller's email, workspace, and workflow — never the
      // child's own static, authoring-time-known identity), delivered on a
      // server-verified channel a consumer's inputs can never spoof.
      let childStartRunMetadata: StartBlockRunMetadata | undefined
      const childStartResolution = resolveExecutorStartBlock(childWorkflow.serializedState.blocks, {
        execution: 'manual',
        isChildWorkflow: false,
      })
      // Resumed executions never rebuild `ctx.startRunMetadata`, so fall back to
      // the parent's own seeded start-block output — the persisted copy of the
      // same trusted object, restored from the snapshot on resume.
      const inherited = ctx.startRunMetadata ?? readSeededStartRunMetadata(ctx)
      if (childStartResolution && isRunMetadataEnabled(childStartResolution.block)) {
        // When the parent run already carries trusted metadata, propagate ALL of
        // it so nested children see one consistent invoking identity (the
        // original consumer) instead of a mix of original and intermediate.
        // New metadata carries the complete projected subject. Legacy snapshots
        // without it are re-projected from the preserved execution principal.
        let invokingIdentity: StartBlockRunIdentity
        if (inherited && Object.hasOwn(inherited, 'subject')) {
          invokingIdentity = {
            subject: inherited.subject ?? null,
          }
        } else {
          if (!ctx.principal) {
            throw new Error('Execution principal is required for Start block run metadata')
          }
          invokingIdentity = await resolveStartBlockRunIdentity(ctx.principal)
        }
        childStartRunMetadata = {
          ...invokingIdentity,
          workspaceId: inherited?.workspaceId ?? ctx.workspaceId ?? null,
          workflowId: inherited?.workflowId ?? ctx.workflowId ?? null,
          executionId: ctx.executionId,
          executionType: 'workflow',
          executionMode: inherited?.executionMode ?? ctx.metadata.executionMode,
          startTime: new Date().toISOString(),
        }
      }

      const activeSession = childSession
      const emitsSessionMarkers = Boolean(activeSession && childSessionStarted)
      // A custom block that is streaming needs BOTH sinks: its own
      // logging session's progress markers, and the parent's live stream. They are
      // composed into one fan-out rather than spread into the options object twice
      // — two spreads of the same keys silently keep only the last, which would
      // cost the child's own log row every progress marker it has.
      // Where the child's block events go on the parent side. A regular workflow block's
      // child is part of the SAME run and belongs in its progress markers, so it keeps the
      // persist-then-emit composites. A custom block's child must reach the stream only:
      // its markers would be keyed by the parent execution and readable by anyone with
      // parent-workspace access, outliving the per-viewer gate the stream was allowed under.
      const parentStreamSink: Pick<ExecutionCallbacks, 'onBlockStart' | 'onBlockComplete'> =
        isCustomBlock ? (ctx.liveStreamCallbacks ?? {}) : ctx
      const childCallbacks: ExecutionCallbacks & { childWorkflowContext?: ChildWorkflowContext } =
        {}
      if (emitsSessionMarkers || shouldPropagateCallbacks) {
        childCallbacks.onBlockStart = async (
          blockId,
          blockName,
          blockType,
          executionOrder,
          iterationContext,
          childWorkflowContext
        ) => {
          if (activeSession && emitsSessionMarkers) {
            try {
              await activeSession.onBlockStart(
                blockId,
                blockName,
                blockType,
                new Date().toISOString()
              )
            } catch {
              // A progress marker must never fail the block it describes.
            }
          }
          if (shouldPropagateCallbacks) {
            await parentStreamSink.onBlockStart?.(
              blockId,
              blockName,
              blockType,
              executionOrder,
              iterationContext,
              childWorkflowContext
            )
          }
        }
        childCallbacks.onBlockComplete = async (
          blockId,
          blockName,
          blockType,
          output,
          iterationContext,
          childWorkflowContext
        ) => {
          if (activeSession && emitsSessionMarkers) {
            try {
              await activeSession.onBlockComplete(blockId, blockName, blockType, output)
            } catch {
              // A progress marker must never fail the block it describes.
            }
          }
          if (shouldPropagateCallbacks) {
            const childOutputBlockId = output.outputBlockId ?? blockId
            const selectedBlockRef =
              childOutputSelection.selectedBlockRefs.get(childOutputBlockId) ?? childOutputBlockId
            await parentStreamSink.onBlockComplete?.(
              blockId,
              blockName,
              blockType,
              {
                ...output,
                outputBlockId: scopeOutputBlockId(workflowId, selectedBlockRef),
                childWorkflowInstanceId: output.childWorkflowInstanceId ?? instanceId,
              },
              iterationContext,
              childWorkflowContext
            )
          }
        }
      }
      if (shouldPropagateCallbacks) {
        if (shouldStreamChild) {
          childCallbacks.onStream = async (streamingExecution) => {
            if (!streamingExecution.blockId) {
              throw new Error('Child workflow stream is missing its block ID')
            }
            if (!ctx.onStream) {
              throw new Error('Child workflow stream has no parent stream callback')
            }
            const selectedBlockRef =
              childOutputSelection.selectedBlockRefs.get(streamingExecution.blockId) ??
              streamingExecution.blockId
            await ctx.onStream({
              ...streamingExecution,
              blockId: scopeOutputBlockId(workflowId, selectedBlockRef),
              childWorkflowInstanceId: streamingExecution.childWorkflowInstanceId ?? instanceId,
            })
          }
        }
        childCallbacks.onChildWorkflowInstanceReady = ctx.onChildWorkflowInstanceReady
        childCallbacks.childWorkflowContext = {
          parentBlockId: instanceId,
          workflowName: childWorkflowName,
          workflowId,
          depth: childDepth,
        }
      }

      const subExecutor = new Executor({
        workflow: childWorkflow.serializedState,
        workflowInput: childWorkflowInput,
        envVarValues: childEnvVarValues,
        workflowVariables: childWorkflow.variables || {},
        contextExtensions: {
          isChildExecution: true,
          // Custom blocks always run the source's latest deployment, so the child
          // context must be deployed too — otherwise its metadata treats the
          // deployed graph as draft. `useDeployed` folds in the custom-block case.
          isDeployedContext: useDeployed,
          enforceCredentialAccess: ctx.enforceCredentialAccess,
          workspaceId: childWorkspaceId,
          userId: childUserId,
          principal: childExecutorDelegationOrigin?.principal ?? ctx.principal,
          executorDelegationOrigin: childExecutorDelegationOrigin,
          executionId: childExecutionId ?? ctx.executionId,
          // A child may be handed any file this run can read, such as one from the run
          // this one was restarted from.
          largeValueExecutionIds: ctx.largeValueExecutionIds,
          // Copied, as a run adds to its own list while it reads.
          ...(isCustomBlock ? {} : { fileKeys: [...(ctx.fileKeys ?? [])] }),
          // Same-workspace children share the parent's frozen payer decision so
          // internal tool calls (knowledge, guardrails, MCP, Mothership) can
          // attach the required billing attribution header.
          billingAttribution: childBillingAttribution,
          // A custom block's child writes its own log and ledger rows; any other child's cost
          // lands on this run's log, so it spends against this run's unrecorded total.
          unrecordedModelCost: childExecutionId ? undefined : ctx.unrecordedModelCost,
          resolvedSecretTraceRegistry: childResolvedSecretTraceRegistry,
          // Fall back to the inherited metadata so a toggle-off intermediate
          // child still carries the trusted identity chain to deeper children.
          startRunMetadata: childStartRunMetadata ?? inherited,
          // A same-workspace child gates on the person this run gates on, with the same grants.
          // Not a custom block's: its child runs as the publisher.
          ...(isCustomBlock || ctx.metadata.capabilityGovernedUserId === undefined
            ? {}
            : {
                inheritedGovernedSubject: {
                  capabilityGovernedUserId: ctx.metadata.capabilityGovernedUserId,
                  capabilityGovernedHoldsGrants: ctx.metadata.capabilityGovernedHoldsGrants,
                },
              }),
          abortSignal: childCancellation?.signal ?? ctx.abortSignal,
          stream: shouldStreamChild,
          selectedOutputs: childSelectedOutputs,
          // Propagate in-flight block-output redaction into child workflows so
          // nested blocks mask outputs too (recurses: each child forwards it).
          piiBlockOutputRedaction: ctx.piiBlockOutputRedaction,
          // A child's file outputs carry their bytes when the invoking run's outputs do. Not a custom
          // block's: its child reads as the publisher, so the caller's own access decides.
          includeFileBase64: isCustomBlock ? undefined : ctx.includeFileBase64,
          base64MaxBytes: isCustomBlock ? undefined : ctx.base64MaxBytes,
          // A workflow test's mocks and spies reach every child it runs, except a custom
          // block's: that workflow is the publisher's, so the test mocks the block whole.
          testHooks: isCustomBlock ? undefined : ctx.testHooks,
          // Every child inherits the run's side-effect policy, a custom block's included: the
          // policy answers a custom block whole, so its child never runs under it.
          sideEffects: ctx.sideEffects,
          callChain: childCallChain,
          // A custom block's own session markers and the parent's live stream, fanned
          // out together — see `childCallbacks` above for why this is not two spreads.
          ...childCallbacks,
          // The publisher opened this block's runs to the org, so the child may name
          // the source. Deeper hops inherit the same gate.
          liveTraceViewerUserId: shouldPropagateCallbacks ? ctx.liveTraceViewerUserId : undefined,
          // The emit-only sink travels WITH the viewer id, or a nested hop would clear the
          // access check and then have nothing to stream through — live traces would stop
          // at the first sub-executor. Always the inherited chain, never `parentStreamSink`:
          // for a same-workspace workflow block that is the persisting composite, which
          // would put a custom block nested inside one straight back onto the parent's
          // progress markers.
          liveStreamCallbacks: shouldPropagateCallbacks ? ctx.liveStreamCallbacks : undefined,
        },
      })

      const startTime = performance.now()

      const executeChild = () => subExecutor.execute(workflowId)
      const result = await (isCustomBlock
        ? withResourceOutboundScope({ workspaceId: childWorkspaceId }, executeChild)
        : executeChild())
      const executionResult = this.toExecutionResult(result)
      const duration = performance.now() - startTime

      // The Wait and Human handlers refuse to pause in a child; this catches any other pause.
      if (executionResult.status === 'paused') {
        const pauseError = new ChildWorkflowPauseError(executionResult.pausePoints?.[0]?.blockName)
        attachExecutionResult(pauseError, executionResult)
        throw pauseError
      }

      if (childSession && childSessionStarted) {
        await this.finalizeChildSession(childSession, executionResult, duration, childWorkflowInput)
        childSessionFinalized = true
      }

      logger.info(`Child workflow ${childWorkflowName} completed in ${Math.round(duration)}ms`, {
        success: executionResult.success,
        hasLogs: (executionResult.logs?.length ?? 0) > 0,
      })

      // A cancelled run comes back as `success: false`, so without this it would
      // fall through to `mapChildOutputToParent` and reach the consumer as a
      // generic `execution_failed`. Classify it instead — the message names
      // nothing about the source, so it crosses the boundary verbatim.
      if (isCustomBlock && executionResult.status === 'cancelled') {
        throw new BoundarySafeError({
          errorType: 'cancelled',
          message: 'Custom block execution was cancelled',
        })
      }

      // A custom block's spans are never PERSISTED into the parent's log — they belong to
      // the child's own row in the source workspace and are joined at read time from the
      // opaque handle (`hydrateChildTraces`). `createSpanFromLog` enforces that: it only
      // calls `attachChildWorkflowSpans` for `isWorkflowBlockType`, which excludes custom
      // blocks.
      //
      // They ARE handed to a live stream the publisher's policy has opened, so the terminal
      // can reconcile a child row whose `block:completed` event was dropped. Projected
      // through the CHILD's session: the invoking run's registry knows nothing about the
      // publisher's secrets, so projecting there would leave a source-owner credential
      // unmasked in the consumer's stream.
      let childTraceSpans: WorkflowTraceSpan[] = []
      if (!isCustomBlock) {
        childTraceSpans = this.captureChildWorkflowLogs(executionResult, childWorkflowName)
      } else if (shouldPropagateCallbacks && childSession) {
        childTraceSpans = await childSession.projectTraceSpansForLiveDisplay(
          this.captureChildWorkflowLogs(executionResult, childWorkflowName)
        )
      }

      const mappedResult = this.mapChildOutputToParent(
        executionResult,
        workflowId,
        childWorkflowName,
        instanceId,
        childTraceSpans,
        { childWorkflowSnapshotId, childDeploymentVersionId },
        { executionId: ctx.executionId, blockId: block.id }
      )

      // Custom blocks expose only curated outputs — never the child workflow id,
      // name, trace spans, or cost. `mapChildOutputToParent` above still runs so
      // failures surface identically; we just reshape the successful output. The
      // child's spend is billed by its own session, not rolled onto this block.
      if (isCustomBlock) {
        const projectedOutput = this.projectCustomBlockOutput(executionResult, exposedOutputs)
        const exposedOutput = await copyLargeValues(projectedOutput, {
          from: {
            workspaceId: childWorkspaceId,
            workflowId,
            executionId: childExecutionId,
            largeValueExecutionIds: ctx.largeValueExecutionIds,
            userId: childUserId,
          },
          to: {
            workspaceId: ctx.workspaceId,
            workflowId: ctx.workflowId,
            executionId: ctx.executionId,
            userId: ctx.userId,
          },
        }).catch((error) => {
          // The child's log row already says it succeeded and the consumer sees only a reference,
          // so this line is the one record of why the block failed.
          logger.error('Failed to copy large values out of a custom block', {
            childExecutionId,
            error: getErrorMessage(error),
          })
          throw error
        })
        if (ctx.resolvedSecretTraceRegistry && childResolvedSecretTraceRegistry) {
          const crossingProvenance =
            childResolvedSecretTraceRegistry.exportCommittedProvenanceForValue(exposedOutput, {
              anonymous: true,
            })
          await ctx.resolvedSecretTraceRegistry.importProvenance(crossingProvenance, {
            trusted: true,
            anonymous: true,
            origin: 'workflowHandler.parentCrossing',
          })
        }
        // Attached AFTER the provenance crossing so that scan sees exactly the
        // curated payload. The block executor lifts `_childExecutionId` onto the
        // block log and strips it before the output reaches workflow state, so it
        // never becomes referenceable from the consumer's own blocks.
        //
        // With tracing off the handle is withheld outright rather than persisted
        // behind a flag: there is then nothing to join, so the opt-out cannot be
        // undone by a reader, a later migration, or a dropped field. The marker
        // that replaces it says a child ran, which the span already says.
        return {
          ...exposedOutput,
          ...buildChildTraceHandle(childExecutionId, traceChildRuns),
          // Both are only set while the child is streaming to an identified consumer. The
          // instance id is how the terminal correlates the child's live rows back to this
          // invocation; the spans let it reconcile a row whose completion event was lost.
          // The block executor lifts them onto the block log and strips them from state.
          ...(shouldPropagateCallbacks ? { _childWorkflowInstanceId: instanceId } : {}),
          ...(childTraceSpans.length > 0 ? { childTraceSpans } : {}),
        }
      }

      return mappedResult
    } catch (error: unknown) {
      // The child's own log row records the real failure in the source workspace,
      // so the publisher sees what the consumer deliberately cannot.
      if (childSession && childSessionStarted && !childSessionFinalized) {
        await this.failChildSession(childSession, error)
      }

      // A custom block is checked FIRST and unconditionally: errors this invocation
      // already attributed still name the source workflow (`mapChildOutputToParent`
      // formats `"<source name>" failed: <internal error>`), so short-circuiting on
      // them here would hand the consumer exactly what the boundary exists to hide.
      // `buildBoundaryFailure` preserves an already-attached `consumerFacing`, so the
      // depth guard keeps its own classification.
      if (isCustomBlock) {
        throw this.buildBoundaryFailure(error, block, instanceId, childExecutionId, traceChildRuns)
      }

      // An error this same invocation already attributed (e.g. the depth guard, or
      // `mapChildOutputToParent`) is rethrown untouched — re-wrapping it would
      // duplicate this workflow in the chain.
      if (
        ChildWorkflowError.isChildWorkflowError(error) &&
        error.childWorkflowInstanceId === instanceId
      ) {
        throw error
      }

      let childTraceSpans: WorkflowTraceSpan[] = []
      let executionResult: ExecutionResult | undefined

      if (hasExecutionResult(error) && error.executionResult.logs) {
        executionResult = error.executionResult

        logger.info(`Extracting child trace spans from error.executionResult`, {
          hasLogs: (executionResult.logs?.length ?? 0) > 0,
          logCount: executionResult.logs?.length ?? 0,
        })

        childTraceSpans = this.captureChildWorkflowLogs(executionResult, childWorkflowName)

        logger.info(`Captured ${childTraceSpans.length} child trace spans from failed execution`)
      } else if (ChildWorkflowError.isChildWorkflowError(error)) {
        childTraceSpans = error.childTraceSpans
      }

      const { chain, rootErrorMessage } = this.buildChildFailure(childWorkflowName, error)

      throw new ChildWorkflowError({
        message: formatWorkflowChainMessage(chain, rootErrorMessage),
        childWorkflowName,
        workflowChain: chain,
        rootErrorMessage,
        childTraceSpans,
        executionResult,
        childWorkflowSnapshotId,
        childDeploymentVersionId,
        childWorkflowInstanceId: instanceId,
        cause: error instanceof Error ? error : undefined,
      })
    } finally {
      // A custom block inside a loop would otherwise leak one abort listener and
      // one cancellation subscription per iteration.
      childCancellation?.dispose()
      // A stopped child abandons its own in-flight work, which is tracked under its own
      // execution id, so only this handler can wait for it.
      await waitForInFlightWork(childExecutionId)
      // A custom block's child caches file contents under its own id, which no top-level run cleans up.
      if (childExecutionId) await cleanupExecutionBase64Cache(childExecutionId)
      // Releases the invoking run's drain: reached on every exit path, including
      // when this handler's promise was abandoned by a cancelled parent engine.
      settleChildRun?.()
    }
  }

  /**
   * Completes a custom-block child's own logging session, so the publisher gets a
   * full run record — trace waterfall, duration, and ledger rows — in the source
   * workspace. A paused child never reaches here: it has no resume path, so it fails
   * through `failChildSession` instead.
   */
  private async finalizeChildSession(
    session: LoggingSession,
    executionResult: ExecutionResult,
    durationMs: number,
    workflowInput: Record<string, any>
  ): Promise<void> {
    const { traceSpans, totalDuration } = buildTraceSpans(executionResult)
    const endedAt = new Date().toISOString()
    const totalDurationMs = totalDuration ?? Math.round(durationMs)

    // Cancellation lives on `ExecutionResult.status` — `ExecutionMetadata.status`
    // has no 'cancelled' member, so reading it there never matches.
    if (executionResult.status === 'cancelled') {
      await session.safeCompleteWithCancellation({
        endedAt,
        totalDurationMs,
        traceSpans,
        executionState: executionResult.executionState,
      })
      return
    }

    await session.safeComplete({
      endedAt,
      totalDurationMs,
      finalOutput: executionResult.output ?? {},
      traceSpans,
      workflowInput,
      executionState: executionResult.executionState,
    })
  }

  /** Records a custom-block child's failure on its own log row. */
  private async failChildSession(session: LoggingSession, error: unknown): Promise<void> {
    const normalized = toError(error)
    const executionResult = hasExecutionResult(error) ? error.executionResult : undefined
    const { traceSpans, totalDuration } = executionResult
      ? buildTraceSpans(executionResult)
      : { traceSpans: [], totalDuration: 0 }

    await session.safeCompleteWithError({
      endedAt: new Date().toISOString(),
      totalDurationMs: totalDuration ?? 0,
      error: { message: normalized.message, stackTrace: normalized.stack },
      traceSpans,
      executionState: executionResult?.executionState,
    })
  }

  /**
   * The consumer-facing failure for a custom block. The invocation boundary means
   * the consumer must never see the source workflow's name, its nested error text
   * (which names internal blocks), its trace spans, or its execution result — the
   * success path hides all of these too. The real error is logged for the
   * publisher, and the child's own log row carries the full detail.
   *
   * A `BoundarySafeError` names only the caller's own artifacts, so its message
   * crosses verbatim. Everything else collapses to a generic failure: the default
   * is fail-closed, so a `throw` added later is redacted automatically. Deliberately
   * sets no `cause` — that is what severs the error chain at the trust boundary.
   *
   * `traceChildRuns` governs only the trace handle. The consumer-facing `ref` is
   * unaffected: it is an opaque id the consumer is already given so a publisher can
   * find the failing run, and suppressing it would take away the one thing that
   * makes an untraced failure reportable.
   */
  private buildBoundaryFailure(
    error: unknown,
    block: SerializedBlock,
    instanceId: string,
    childExecutionId: string | undefined,
    traceChildRuns: boolean
  ): ChildWorkflowError {
    const blockName = block.metadata?.name || 'Custom block'
    const traceHandle = childExecutionId
      ? traceChildRuns
        ? { childExecutionId }
        : { childTraceDisabled: true }
      : {}

    // An error this invocation already classified for the consumer (the depth
    // guard) keeps its own type and message rather than collapsing to generic.
    const alreadyClassified =
      ChildWorkflowError.isChildWorkflowError(error) && error.consumerFacing
        ? error.consumerFacing
        : undefined
    if (alreadyClassified) {
      return inheritFailureMarks(
        new ChildWorkflowError({
          message: alreadyClassified.message,
          childWorkflowName: blockName,
          childWorkflowInstanceId: instanceId,
          consumerFacing: alreadyClassified,
          ...traceHandle,
        }),
        error
      )
    }

    const safe: Pick<CustomBlockFailure, 'errorType' | 'message'> | undefined = isBoundarySafeError(
      error
    )
      ? error
      : findCause(error, isChildWorkflowPauseError)
        ? {
            errorType: 'unsupported_pause',
            message: `Custom block "${blockName}" pauses for an approval or an async wait, which isn't supported inside another workflow yet.`,
          }
        : undefined
    const errorType: CustomBlockErrorType = safe?.errorType ?? 'execution_failed'
    // The ref is the child run's own execution id — opaque to the consumer, and
    // the handle a publisher needs to find the exact failing run in their logs.
    const ref = safe ? undefined : childExecutionId
    const message = safe
      ? safe.message
      : ref
        ? `Custom block execution failed (ref: ${ref})`
        : 'Custom block execution failed'

    return inheritFailureMarks(
      new ChildWorkflowError({
        message,
        childWorkflowName: blockName,
        childWorkflowInstanceId: instanceId,
        consumerFacing: { errorType, ...(ref ? { ref } : {}), message },
        // Carried even when `ref` is withheld (boundary-safe failures such as
        // `cancelled` set no ref), so the parent's log always keeps the handle
        // needed to join the child's own run at read time.
        ...traceHandle,
      }),
      error
    )
  }

  /**
   * The workflow chain and root error for a nested failure, recovered from the
   * structured fields on a wrapped {@link ChildWorkflowError} rather than by
   * parsing its formatted message.
   */
  private buildChildFailure(
    childWorkflowName: string,
    error: unknown
  ): { chain: string[]; rootErrorMessage: string } {
    const nested = findCause(error, ChildWorkflowError.isChildWorkflowError)
    if (nested) {
      return {
        chain: [childWorkflowName, ...nested.workflowChain],
        rootErrorMessage: nested.rootErrorMessage,
      }
    }
    return {
      chain: [childWorkflowName],
      rootErrorMessage: getErrorMessage(error, 'Unknown error'),
    }
  }

  /**
   * Ensures the child workflow belongs to the same workspace as the executing
   * context before any child execution starts. Blocks silent cross-workspace
   * execution (e.g. a manual workflow id still pointing at the source
   * workspace after a fork), which would otherwise run the foreign workflow
   * with the parent workspace's environment and billing. Fails closed when the
   * executing context carries no workspace id: every server execution path
   * populates it via execution-core, so a missing value indicates a context
   * that must not silently bypass the check. The error message intentionally
   * omits the foreign workspace id.
   */
  private assertChildWorkflowInWorkspace(
    childWorkflowId: string,
    childWorkspaceId: string | null | undefined,
    parentWorkspaceId: string | undefined
  ): void {
    if (!parentWorkspaceId) {
      throw new Error(
        `Cannot execute child workflow ${childWorkflowId}: executing context has no workspace`
      )
    }
    if (childWorkspaceId !== parentWorkspaceId) {
      throw new Error(
        `Child workflow ${childWorkflowId} belongs to a different workspace and cannot be executed`
      )
    }
  }

  private getWorkflowVariables(
    workflowId: string,
    persistedVariables: unknown
  ): Record<string, Variable & { workflowId: string }> {
    const persisted = parseWorkflowVariables(persistedVariables)
    const variables: Record<string, Variable & { workflowId: string }> = {}
    for (const [variableId, variable] of Object.entries(persisted ?? {})) {
      variables[variableId] = { ...variable, workflowId }
    }
    return variables
  }

  private getWorkflowStateMetadata(state: unknown): NonNullable<WorkflowState['metadata']> {
    if (!isRecordLike(state) || !isRecordLike(state.metadata)) return {}

    const metadata: NonNullable<WorkflowState['metadata']> = {}
    if (typeof state.metadata.name === 'string') metadata.name = state.metadata.name
    if (typeof state.metadata.description === 'string') {
      metadata.description = state.metadata.description
    }
    if (typeof state.metadata.exportedAt === 'string') {
      metadata.exportedAt = state.metadata.exportedAt
    }
    return metadata
  }

  private async loadChildWorkflow(workflowId: string, origin: ExecutorDelegationOrigin) {
    let definition
    try {
      definition = await readWorkflowDefinitionAsExecutor({
        origin,
        workflowId,
        state: 'draft',
      })
    } catch (error) {
      if (asOrchestrationError(error)?.code === 'not_found') {
        logger.warn(`Child workflow ${workflowId} not found`)
        return null
      }
      throw childReadError(error, workflowId)
    }

    const workflowData = definition.workflow
    const workflowState = definition.state
    logger.info(`Loaded child workflow: ${workflowData.name} (${workflowId})`)

    if (!workflowState || !workflowState.blocks) {
      throw new Error(`Child workflow ${workflowId} has invalid state`)
    }

    const serializedWorkflow = this.serializer.serializeWorkflow(
      workflowState.blocks,
      workflowState.edges || [],
      workflowState.loops || {},
      workflowState.parallels || {},
      true
    )

    const workflowVariables = this.getWorkflowVariables(workflowId, workflowData.variables)
    const workflowStateWithVariables: WorkflowState = {
      ...workflowState,
      variables: workflowVariables,
      metadata: {
        ...this.getWorkflowStateMetadata(workflowState),
        name: workflowData.name || DEFAULTS.WORKFLOW_NAME,
      },
    }

    if (Object.keys(workflowVariables).length > 0) {
      logger.info(
        `Loaded ${Object.keys(workflowVariables).length} variables for child workflow: ${workflowId}`
      )
    }

    return {
      name: workflowData.name,
      workspaceId: definition.workspaceId,
      deploymentVersionId: undefined,
      serializedState: serializedWorkflow,
      variables: workflowVariables,
      workflowState: workflowStateWithVariables,
      rawBlocks: workflowState.blocks,
    }
  }

  /**
   * Whether the child has an active deployment, and its name when the read found the workflow, so
   * a refusal can say which child to deploy.
   */
  private async readChildDeployment(
    workflowId: string,
    origin: ExecutorDelegationOrigin
  ): Promise<{ deployed: boolean; name?: string }> {
    try {
      const definition = await readWorkflowDefinitionAsExecutor({
        origin,
        workflowId,
        state: 'deployed',
      })
      return { deployed: definition.state !== null, name: definition.workflow.name || undefined }
    } catch (error) {
      if (error instanceof DelegatedWorkspaceAuthorizationError) {
        throw childReadError(error, workflowId)
      }
      logger.error('Failed to check child deployment', {
        errorName: toError(error).name,
        hasWorkflowId: workflowId.length > 0,
      })
      return { deployed: false }
    }
  }

  private async loadChildWorkflowDeployed(workflowId: string, origin: ExecutorDelegationOrigin) {
    let definition
    try {
      definition = await readWorkflowDefinitionAsExecutor({
        origin,
        workflowId,
        state: 'deployed',
      })
    } catch (error) {
      if (asOrchestrationError(error)?.code === 'not_found') {
        return null
      }
      throw childReadError(error, workflowId)
    }

    const deployedState = definition.state
    if (
      !deployedState ||
      !deployedState.blocks ||
      !('deploymentVersionId' in deployedState) ||
      typeof deployedState.deploymentVersionId !== 'string'
    ) {
      throw new Error(`Deployed state missing or invalid for child workflow ${workflowId}`)
    }

    const serializedWorkflow = this.serializer.serializeWorkflow(
      deployedState.blocks,
      deployedState.edges || [],
      deployedState.loops || {},
      deployedState.parallels || {},
      true
    )

    const workflowVariables = this.getWorkflowVariables(workflowId, definition.workflow.variables)
    const childName = definition.workflow.name || DEFAULTS.WORKFLOW_NAME
    const workflowStateWithVariables: WorkflowState = {
      ...deployedState,
      variables: workflowVariables,
      metadata: {
        ...this.getWorkflowStateMetadata(deployedState),
        name: childName,
      },
    }

    return {
      name: childName,
      workspaceId: definition.workspaceId,
      deploymentVersionId: deployedState.deploymentVersionId,
      serializedState: serializedWorkflow,
      variables: workflowVariables,
      workflowState: workflowStateWithVariables,
      rawBlocks: deployedState.blocks,
    }
  }

  /**
   * Captures and transforms child workflow logs into trace spans
   */
  private captureChildWorkflowLogs(
    childResult: ExecutionResult,
    childWorkflowName: string
  ): WorkflowTraceSpan[] {
    try {
      if (!childResult.logs || !Array.isArray(childResult.logs)) {
        return []
      }

      const { traceSpans } = buildTraceSpans(childResult)

      if (!traceSpans || traceSpans.length === 0) {
        return []
      }

      const processedSpans = this.processChildWorkflowSpans(traceSpans)

      if (processedSpans.length === 0) {
        return []
      }

      const transformedSpans = processedSpans.map((span) =>
        this.transformSpanForChildWorkflow(span, childWorkflowName)
      )

      return transformedSpans
    } catch (error) {
      logger.error('Error capturing child workflow logs', {
        errorName: toError(error).name,
        hasChildWorkflowName: childWorkflowName.length > 0,
      })
      return []
    }
  }

  private transformSpanForChildWorkflow(
    span: WorkflowTraceSpan,
    childWorkflowName: string
  ): WorkflowTraceSpan {
    const metadata: Record<string, unknown> = {
      ...(span.metadata ?? {}),
      isFromChildWorkflow: true,
      childWorkflowName,
    }

    const transformedChildren = Array.isArray(span.children)
      ? span.children.map((childSpan) =>
          this.transformSpanForChildWorkflow(childSpan, childWorkflowName)
        )
      : undefined

    return {
      ...span,
      metadata,
      ...(transformedChildren ? { children: transformedChildren } : {}),
    }
  }

  private processChildWorkflowSpans(spans: TraceSpan[]): WorkflowTraceSpan[] {
    const processed: WorkflowTraceSpan[] = []

    spans.forEach((span) => {
      if (this.isSyntheticWorkflowWrapper(span)) {
        if (span.children && Array.isArray(span.children)) {
          processed.push(...this.processChildWorkflowSpans(span.children))
        }
        return
      }

      const workflowSpan: WorkflowTraceSpan = {
        ...span,
      }

      if (Array.isArray(workflowSpan.children)) {
        workflowSpan.children = this.processChildWorkflowSpans(workflowSpan.children as TraceSpan[])
      }

      processed.push(workflowSpan)
    })

    return processed
  }

  private toExecutionResult(result: ExecutionResult | StreamingExecution): ExecutionResult {
    return 'execution' in result ? result.execution : result
  }

  private isSyntheticWorkflowWrapper(span: TraceSpan | undefined): boolean {
    if (!span || span.type !== 'workflow') return false
    return !span.blockId
  }

  /**
   * Shape a custom block's successful output: each curated `exposedOutput` maps a
   * child block output (blockId + dot-path, read from the child's per-block logs)
   * to a named top-level field.
   *
   * Curation is required at publish, so there is no whole-`result` fallback —
   * that path would hand the consumer the terminal block's raw state, including
   * an agent's `toolCalls`/`thinkingContent`/`cost` or a nested workflow block's
   * identifiers. Never leaks child workflow id/name/trace spans, nor cost, which
   * is billed to the source workspace by the child's own logging session.
   */
  private projectCustomBlockOutput(
    executionResult: ExecutionResult,
    exposedOutputs: CustomBlockOutput[]
  ): Record<string, unknown> {
    const logs = executionResult.logs ?? []
    const output: Record<string, unknown> = {}
    for (const { blockId, path, name } of exposedOutputs) {
      const log =
        [...logs].reverse().find((l) => l.blockId === blockId && l.success) ??
        [...logs].reverse().find((l) => l.blockId === blockId)
      output[name] = log ? getValueAtPath(log.output, path) : undefined
    }
    // System fields spread last — pre-validation rows may still name an output success.
    return { ...output, success: true }
  }

  private mapChildOutputToParent(
    childResult: ExecutionResult,
    childWorkflowId: string,
    childWorkflowName: string,
    instanceId: string,
    childTraceSpans?: WorkflowTraceSpan[],
    childRun: { childWorkflowSnapshotId?: string; childDeploymentVersionId?: string } = {},
    parent?: { executionId?: string; blockId: string }
  ): BlockOutput {
    const success = childResult.success !== false
    const result = childResult.output || {}

    if (!success) {
      logger.warn(`Child workflow ${childWorkflowName} failed`, {
        executionId: parent?.executionId,
        blockId: parent?.blockId,
      })
      const rootErrorMessage = childResult.error || 'Child workflow execution failed'
      const chain = [childWorkflowName]
      const childFailure = new ChildWorkflowError({
        message: formatWorkflowChainMessage(chain, rootErrorMessage),
        childWorkflowName,
        workflowChain: chain,
        rootErrorMessage,
        childTraceSpans: childTraceSpans || [],
        ...childRun,
        childWorkflowInstanceId: instanceId,
      })
      /** The warning above is this failure's log line. */
      markFailureLogged(childFailure)
      throw childFailure
    }

    const output: BlockOutput = {
      success: true,
      childWorkflowName,
      childWorkflowId,
      ...filterUndefined(childRun),
      result,
      childTraceSpans: childTraceSpans || [],
      _childWorkflowInstanceId: instanceId,
    }
    return output
  }
}
