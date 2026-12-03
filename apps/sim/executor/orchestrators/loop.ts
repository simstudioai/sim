import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import {
  classifyFailure,
  inheritFailureMarks,
  markFailureKind,
  markFailureLogged,
} from '@/lib/core/errors/failure-log'
import { generateRequestId } from '@/lib/core/utils/request'
import { executeInIsolatedVM } from '@/lib/execution/isolated-vm'
import { compactSubflowResults } from '@/lib/execution/payloads/serializer'
import { isLikelyReferenceSegment } from '@/lib/workflows/sanitization/references'
import {
  BlockType,
  CONTROL_BACK_EDGE_HANDLES,
  DEFAULTS,
  EDGE,
  PARALLEL,
} from '@/executor/constants'
import type { DAG } from '@/executor/dag/builder'
import type { EdgeManager } from '@/executor/execution/edge-manager'
import type { LoopScope } from '@/executor/execution/state'
import type { BlockStateController, ContextExtensions } from '@/executor/execution/types'
import type { ExecutionContext, NormalizedBlockOutput } from '@/executor/types'
import { createReferencePattern } from '@/executor/utils/reference-validation'
import { projectResolvedSecretDiagnosticError } from '@/executor/utils/resolved-secret-content-projection'
import { addSubflowErrorLog, emitSubflowSuccessEvents } from '@/executor/utils/subflow'
import { resolveArrayInputAsync } from '@/executor/utils/subflow.server'
import {
  buildLoopSentinelEndId,
  buildLoopSentinelStartId,
  buildParallelSentinelEndId,
  buildParallelSentinelStartId,
  extractBaseBlockId,
  extractLoopIdFromSentinel,
  extractParallelIdFromSentinel,
  stripOuterBranchSuffix,
} from '@/executor/utils/subflow-node-id-codec'
import { mergeSubflowSecretProvenance } from '@/executor/utils/subflow-secret-provenance'
import type { VariableResolver } from '@/executor/variables/resolver'
import { codeNetworkFor } from '@/tools/side-effects'

const logger = createLogger('LoopOrchestrator')

const LOOP_CONDITION_TIMEOUT_MS = 5000

async function replaceLoopConditionReferences(
  condition: string,
  replacer: (match: string) => Promise<string>
): Promise<string> {
  const pattern = createReferencePattern()
  let cursor = 0
  let result = ''
  for (const match of condition.matchAll(pattern)) {
    const fullMatch = match[0]
    const index = match.index ?? 0
    result += condition.slice(cursor, index)
    result += isLikelyReferenceSegment(fullMatch) ? await replacer(fullMatch) : fullMatch
    cursor = index + fullMatch.length
  }
  return result + condition.slice(cursor)
}

/**
 * Projects a loop failure message through the run's resolved-secret registry. `persistedMessage`
 * is safe for block logs and the thrown error: it falls back to `fallback` whenever projection
 * cannot prove the message free of resolved secrets.
 */
function projectLoopErrorMessage(
  message: string,
  fallback: string,
  registry: ExecutionContext['resolvedSecretTraceRegistry'],
  loopId: string
): { diagnostic: Record<string, unknown>; persistedMessage: string } {
  const diagnostic = projectResolvedSecretDiagnosticError(new Error(message), registry, { loopId })
  if (!registry) return { diagnostic, persistedMessage: message }
  return {
    diagnostic,
    persistedMessage: typeof diagnostic.error === 'string' ? diagnostic.error : fallback,
  }
}

/** While loops, and Do While loops given a condition, stop only when their condition does. */
function isConditionDriven(scope: LoopScope): boolean {
  return (
    scope.loopType === 'while' ||
    (scope.loopType === 'doWhile' && scope.maxIterations === undefined)
  )
}

export type LoopRoute = typeof EDGE.LOOP_CONTINUE | typeof EDGE.LOOP_EXIT

export interface LoopContinuationResult {
  shouldContinue: boolean
  shouldExit: boolean
  selectedRoute: LoopRoute
  aggregatedResults?: unknown
  totalIterations?: number
}

export class LoopOrchestrator {
  constructor(
    private dag: DAG,
    private state: BlockStateController,
    private resolver: VariableResolver,
    private contextExtensions: ContextExtensions | null = null,
    private edgeManager: EdgeManager | null = null
  ) {}

  async initializeLoopScope(ctx: ExecutionContext, loopId: string): Promise<LoopScope> {
    const loopConfig = this.dag.loopConfigs.get(loopId)
    if (!loopConfig) {
      throw new Error(`Loop config not found: ${loopId}`)
    }

    if (loopConfig.nodes.length === 0) {
      const errorMessage =
        'Loop has no block wired from its start. Add or enable a block in the loop and connect the loop start to it.'
      const loopType = loopConfig.loopType || 'for'
      logger.error(errorMessage, { loopId })
      await this.addLoopErrorLog(ctx, loopId, loopType, errorMessage, {})
      const errorScope: LoopScope = {
        iteration: 0,
        maxIterations: 0,
        loopType,
        currentIterationOutputs: new Map(),
        allIterationOutputs: [],
        validationError: errorMessage,
      }
      if (!ctx.loopExecutions) {
        ctx.loopExecutions = new Map()
      }
      ctx.loopExecutions.set(loopId, errorScope)
      throw new Error(errorMessage)
    }

    const scope: LoopScope = {
      iteration: 0,
      currentIterationOutputs: new Map(),
      allIterationOutputs: [],
    }

    const loopType = loopConfig.loopType

    switch (loopType) {
      case 'for': {
        scope.loopType = 'for'
        const requestedIterations = loopConfig.iterations || DEFAULTS.DEFAULT_LOOP_ITERATIONS
        scope.maxIterations = requestedIterations
        break
      }

      case 'forEach': {
        scope.loopType = 'forEach'
        if (
          loopConfig.forEachItems === undefined ||
          loopConfig.forEachItems === null ||
          loopConfig.forEachItems === ''
        ) {
          const errorMessage =
            'ForEach loop collection is empty. Provide an array or a reference that resolves to a collection.'
          logger.error(errorMessage, { loopId })
          await this.addLoopErrorLog(ctx, loopId, loopType, errorMessage, {
            forEachItems: loopConfig.forEachItems,
          })
          scope.items = []
          scope.maxIterations = 0
          scope.validationError = errorMessage
          ctx.loopExecutions?.set(loopId, scope)
          throw new Error(errorMessage)
        }
        let items: any[]
        const parentRegistry = ctx.resolvedSecretTraceRegistry
        const resolutionRegistry = parentRegistry?.forkForInputPaths([])
        const resolutionCtx = resolutionRegistry
          ? { ...ctx, resolvedSecretTraceRegistry: resolutionRegistry }
          : ctx
        try {
          items = await resolveArrayInputAsync(
            resolutionCtx,
            loopConfig.forEachItems,
            this.resolver,
            buildLoopSentinelStartId(loopId)
          )
        } catch (error) {
          const { diagnostic: errorDiagnostic, persistedMessage: persistedErrorMessage } =
            projectLoopErrorMessage(
              `ForEach loop resolution failed: ${toError(error).message}`,
              'ForEach loop resolution failed',
              resolutionCtx.resolvedSecretTraceRegistry,
              loopId
            )
          logger.error('ForEach loop resolution failed', errorDiagnostic)
          await this.addLoopErrorLog(resolutionCtx, loopId, loopType, persistedErrorMessage, {
            inputType: Array.isArray(loopConfig.forEachItems)
              ? 'array'
              : loopConfig.forEachItems === null
                ? 'null'
                : typeof loopConfig.forEachItems,
          })
          scope.items = []
          scope.maxIterations = 0
          scope.validationError = persistedErrorMessage
          ctx.loopExecutions?.set(loopId, scope)
          throw new Error(persistedErrorMessage)
        }

        scope.items = items
        scope.inputResolvedSecretTraceProvenance =
          resolutionRegistry?.exportCommittedProvenanceForValue(items)
        if (parentRegistry && resolutionRegistry?.isComplete()) {
          parentRegistry.mergeToolCallRegistry(resolutionRegistry)
        }
        scope.maxIterations = items.length
        scope.item = items[0]
        break
      }

      case 'while':
        scope.loopType = 'while'
        scope.condition = loopConfig.whileCondition
        break

      case 'doWhile': {
        scope.loopType = 'doWhile'
        if (loopConfig.doWhileCondition) {
          scope.condition = loopConfig.doWhileCondition
        } else {
          const requestedIterations = loopConfig.iterations || DEFAULTS.DEFAULT_LOOP_ITERATIONS
          scope.maxIterations = requestedIterations
        }
        break
      }

      default:
        throw new Error(`Unknown loop type: ${loopType}`)
    }

    if (!ctx.loopExecutions) {
      ctx.loopExecutions = new Map()
    }
    ctx.loopExecutions.set(loopId, scope)
    return scope
  }

  private async addLoopErrorLog(
    ctx: ExecutionContext,
    loopId: string,
    loopType: string,
    errorMessage: string,
    inputData?: any
  ): Promise<void> {
    await addSubflowErrorLog(
      ctx,
      loopId,
      'loop',
      errorMessage,
      { loopType, ...inputData },
      this.contextExtensions
    )
  }

  storeLoopNodeOutput(
    ctx: ExecutionContext,
    loopId: string,
    nodeId: string,
    output: NormalizedBlockOutput
  ): void {
    const scope = ctx.loopExecutions?.get(loopId)
    if (!scope) {
      logger.warn('Loop scope not found for node output storage', { loopId, nodeId })
      return
    }

    const baseId = extractBaseBlockId(nodeId)
    scope.currentIterationOutputs.set(baseId, output)
    scope.resolvedSecretTraceProvenance = mergeSubflowSecretProvenance(
      scope.resolvedSecretTraceProvenance,
      this.state.getBlockState(nodeId)?.resolvedSecretTraceProvenance
    )
  }

  async evaluateLoopContinuation(
    ctx: ExecutionContext,
    loopId: string
  ): Promise<LoopContinuationResult> {
    const scope = ctx.loopExecutions?.get(loopId)
    if (!scope) {
      logger.error('Loop scope not found during continuation evaluation', { loopId })
      return {
        shouldContinue: false,
        shouldExit: true,
        selectedRoute: EDGE.LOOP_EXIT,
      }
    }

    // Exiting normally is safe only because the engine aborts this signal exclusively via
    // `signalCancelled`, so the run is already flagged cancelled. Never read the durable
    // cancellation flag here instead — the engine would not have seen it, and this clean exit
    // would then complete the run successfully.
    if (ctx.abortSignal?.aborted) {
      logger.info('Loop execution cancelled', { loopId, iteration: scope.iteration })
      return await this.createExitResult(ctx, loopId, scope)
    }

    if (scope.skippedAtStart) {
      scope.skippedAtStart = false
      return await this.createExitResult(ctx, loopId, scope)
    }

    const iterationResults: NormalizedBlockOutput[] = []
    for (const blockOutput of scope.currentIterationOutputs.values()) {
      iterationResults.push(blockOutput)
    }

    if (iterationResults.length > 0) {
      const compactedIterationResults = await compactSubflowResults(iterationResults, {
        workspaceId: ctx.workspaceId,
        workflowId: ctx.workflowId,
        executionId: ctx.executionId,
        largeValueExecutionIds: ctx.largeValueExecutionIds,
        largeValueKeys: ctx.largeValueKeys,
        allowLargeValueWorkflowScope: ctx.allowLargeValueWorkflowScope,
        userId: ctx.userId,
        requireDurable: true,
      })
      scope.allIterationOutputs.push(compactedIterationResults)
    }

    scope.currentIterationOutputs.clear()

    if (!(await this.evaluateCondition(ctx, loopId, scope, scope.iteration + 1))) {
      return await this.createExitResult(ctx, loopId, scope)
    }

    if (isConditionDriven(scope) && scope.iteration + 1 >= DEFAULTS.MAX_CONDITION_LOOP_ITERATIONS) {
      await this.failConditionLoopCeiling(ctx, loopId, scope)
    }

    scope.iteration++

    if (scope.items && scope.iteration < scope.items.length) {
      scope.item = scope.items[scope.iteration]
    }

    return {
      shouldContinue: true,
      shouldExit: false,
      selectedRoute: EDGE.LOOP_CONTINUE,
    }
  }

  /**
   * Fails the run once a condition-driven loop has used its iteration ceiling with the condition
   * still true. Exiting quietly instead would hand downstream blocks a truncated result as if
   * the condition had ended the loop.
   */
  private async failConditionLoopCeiling(
    ctx: ExecutionContext,
    loopId: string,
    scope: LoopScope
  ): Promise<never> {
    const loopType = scope.loopType === 'doWhile' ? 'doWhile' : 'while'
    const label = loopType === 'doWhile' ? 'Do While' : 'While'
    const limit = DEFAULTS.MAX_CONDITION_LOOP_ITERATIONS
    const errorMessage = `${label} loop stopped after ${limit.toLocaleString('en-US')} iterations with its condition still true. Make sure the loop body changes what the condition checks.`
    logger.error('Condition loop reached the iteration ceiling', { loopId, loopType, limit })
    await this.addLoopErrorLog(ctx, loopId, loopType, errorMessage, {
      iterations: scope.iteration + 1,
    })
    scope.validationError = errorMessage
    throw new Error(errorMessage)
  }

  private async createExitResult(
    ctx: ExecutionContext,
    loopId: string,
    scope: LoopScope
  ): Promise<LoopContinuationResult> {
    const results = scope.allIterationOutputs
    const totalIterations = results.length
    const compactedResults = await compactSubflowResults(results, {
      workspaceId: ctx.workspaceId,
      workflowId: ctx.workflowId,
      executionId: ctx.executionId,
      largeValueExecutionIds: ctx.largeValueExecutionIds,
      largeValueKeys: ctx.largeValueKeys,
      allowLargeValueWorkflowScope: ctx.allowLargeValueWorkflowScope,
      userId: ctx.userId,
      requireDurable: true,
    })
    const output = { results: compactedResults }
    if (scope.resolvedSecretTraceProvenance) {
      this.state.setBlockOutput(
        loopId,
        output,
        DEFAULTS.EXECUTION_TIME,
        scope.resolvedSecretTraceProvenance
      )
    } else {
      this.state.setBlockOutput(loopId, output, DEFAULTS.EXECUTION_TIME)
    }
    scope.allIterationOutputs = []

    await emitSubflowSuccessEvents(ctx, loopId, 'loop', output, this.contextExtensions)

    return {
      shouldContinue: false,
      shouldExit: true,
      selectedRoute: EDGE.LOOP_EXIT,
      aggregatedResults: output.results,
      totalIterations,
    }
  }

  /**
   * Decides whether the loop runs `nextIteration`. For, ForEach, and count-driven Do While loops
   * compare against their count; only a user-written While or Do While condition needs the sandbox.
   */
  private async evaluateCondition(
    ctx: ExecutionContext,
    loopId: string,
    scope: LoopScope,
    nextIteration: number
  ): Promise<boolean> {
    if (!isConditionDriven(scope)) {
      return nextIteration < (scope.maxIterations ?? 0)
    }

    if (!scope.condition) {
      logger.warn('No condition defined for loop', { loopId })
      return false
    }

    const currentIteration = scope.iteration
    scope.iteration = nextIteration
    try {
      return await this.evaluateWhileCondition(ctx, loopId, scope.condition, scope)
    } finally {
      scope.iteration = currentIteration
    }
  }

  clearLoopExecutionState(loopId: string, ctx: ExecutionContext): void {
    const allNodeIds = this.collectAllLoopNodeIds(loopId)

    for (const nodeId of allNodeIds) {
      this.state.unmarkExecuted(nodeId)
    }

    this.resetNestedLoopScopes(loopId, ctx)
    this.resetNestedParallelScopes(loopId, ctx)
  }

  /**
   * Deletes loop scopes for any nested loops so they re-initialize
   * on the next outer iteration.
   */
  private resetNestedLoopScopes(loopId: string, ctx: ExecutionContext): void {
    const loopConfig = this.dag.loopConfigs.get(loopId)
    if (!loopConfig) return

    for (const nodeId of loopConfig.nodes) {
      if (this.dag.loopConfigs.has(nodeId)) {
        ctx.loopExecutions?.delete(nodeId)
        // Delete cloned loop variants (__obranch-N and __clone*) but not original
        // subflowParentMap entries which are needed for SSE iteration context.
        if (ctx.loopExecutions) {
          const obranchPrefix = `${nodeId}__obranch-`
          const cloneSeqPrefix = `${nodeId}__clone`
          for (const key of ctx.loopExecutions.keys()) {
            if (key.startsWith(obranchPrefix) || key.startsWith(cloneSeqPrefix)) {
              ctx.loopExecutions.delete(key)
              ctx.subflowParentMap?.delete(key)
            }
          }
        }
        this.resetNestedLoopScopes(nodeId, ctx)
      }
    }
  }

  /**
   * Deletes parallel scopes for any nested parallels (including cloned
   * subflows with `__obranch-N` suffixes) so they re-initialize on the
   * next outer loop iteration.
   */
  private resetNestedParallelScopes(loopId: string, ctx: ExecutionContext): void {
    const loopConfig = this.dag.loopConfigs.get(loopId)
    if (!loopConfig) return

    for (const nodeId of loopConfig.nodes) {
      if (this.dag.parallelConfigs.has(nodeId)) {
        this.deleteParallelScopeAndClones(nodeId, ctx)
      } else if (this.dag.loopConfigs.has(nodeId)) {
        this.resetNestedParallelScopes(nodeId, ctx)
      }
    }
  }

  /**
   * Deletes a parallel scope and any cloned variants (`__obranch-N`),
   * recursively handling nested subflows within the parallel.
   */
  private deleteParallelScopeAndClones(parallelId: string, ctx: ExecutionContext): void {
    ctx.parallelExecutions?.delete(parallelId)
    // Delete cloned scopes (__obranch-N and __clone*) but not original subflowParentMap entries
    if (ctx.parallelExecutions) {
      const obranchPrefix = `${parallelId}__obranch-`
      const clonePrefix = `${parallelId}__clone`
      for (const key of ctx.parallelExecutions.keys()) {
        if (key.startsWith(obranchPrefix) || key.startsWith(clonePrefix)) {
          ctx.parallelExecutions.delete(key)
          ctx.subflowParentMap?.delete(key)
        }
      }
    }

    const parallelConfig = this.dag.parallelConfigs.get(parallelId)
    if (parallelConfig?.nodes) {
      for (const nodeId of parallelConfig.nodes) {
        if (this.dag.parallelConfigs.has(nodeId)) {
          this.deleteParallelScopeAndClones(nodeId, ctx)
        } else if (this.dag.loopConfigs.has(nodeId)) {
          ctx.loopExecutions?.delete(nodeId)
          // Also delete cloned loop scopes (__obranch-N and __clone*) created by expandParallel
          if (ctx.loopExecutions) {
            const obranchPrefix = `${nodeId}__obranch-`
            const cloneSeqPrefix = `${nodeId}__clone`
            for (const key of ctx.loopExecutions.keys()) {
              if (key.startsWith(obranchPrefix) || key.startsWith(cloneSeqPrefix)) {
                ctx.loopExecutions.delete(key)
                ctx.subflowParentMap?.delete(key)
              }
            }
          }
          this.resetNestedParallelScopes(nodeId, ctx)
        }
      }
    }
  }

  /**
   * Collects all effective DAG node IDs for a loop, recursively including
   * sentinel IDs for any nested subflow blocks (loops and parallels).
   */
  private collectAllLoopNodeIds(loopId: string, visited = new Set<string>()): Set<string> {
    if (visited.has(loopId)) return new Set()
    visited.add(loopId)

    const loopConfig = this.dag.loopConfigs.get(loopId)
    if (!loopConfig) return new Set()

    const sentinelStartId = buildLoopSentinelStartId(loopId)
    const sentinelEndId = buildLoopSentinelEndId(loopId)
    const result = new Set([sentinelStartId, sentinelEndId])

    for (const nodeId of loopConfig.nodes) {
      if (this.dag.loopConfigs.has(nodeId)) {
        for (const id of this.collectAllLoopNodeIds(nodeId, visited)) {
          result.add(id)
        }
        this.collectClonedSubflowNodes(nodeId, result, visited)
      } else if (this.dag.parallelConfigs.has(nodeId)) {
        for (const id of this.collectAllParallelNodeIds(nodeId, visited)) {
          result.add(id)
        }
        this.collectClonedSubflowNodes(nodeId, result, visited)
      } else {
        result.add(nodeId)
      }
    }

    return result
  }

  /**
   * Collects all effective DAG node IDs for a parallel, including
   * sentinel IDs and branch template nodes, recursively handling nested subflows.
   */
  private collectAllParallelNodeIds(parallelId: string, visited = new Set<string>()): Set<string> {
    if (visited.has(parallelId)) return new Set()
    visited.add(parallelId)

    const parallelConfig = this.dag.parallelConfigs.get(parallelId)
    if (!parallelConfig) return new Set()

    const sentinelStartId = buildParallelSentinelStartId(parallelId)
    const sentinelEndId = buildParallelSentinelEndId(parallelId)
    const result = new Set([sentinelStartId, sentinelEndId])

    for (const nodeId of parallelConfig.nodes) {
      if (this.dag.loopConfigs.has(nodeId)) {
        for (const id of this.collectAllLoopNodeIds(nodeId, visited)) {
          result.add(id)
        }
        this.collectClonedSubflowNodes(nodeId, result, visited)
      } else if (this.dag.parallelConfigs.has(nodeId)) {
        for (const id of this.collectAllParallelNodeIds(nodeId, visited)) {
          result.add(id)
        }
        this.collectClonedSubflowNodes(nodeId, result, visited)
      } else {
        result.add(nodeId)
        this.collectAllBranchNodes(nodeId, result)
      }
    }

    return result
  }

  /**
   * Collects all branch nodes for a given base block ID by scanning the DAG.
   * This captures dynamically created branches (1, 2, ...) beyond the template (0).
   */
  private collectAllBranchNodes(baseNodeId: string, result: Set<string>): void {
    const prefix = `${baseNodeId}${PARALLEL.BRANCH.PREFIX}`
    for (const dagNodeId of this.dag.nodes.keys()) {
      if (dagNodeId.startsWith(prefix)) {
        result.add(dagNodeId)
      }
    }
  }

  /**
   * Collects all cloned subflow variants (e.g., loop-1__obranch-N) and their
   * descendant nodes by scanning the DAG configs.
   */
  private collectClonedSubflowNodes(
    originalId: string,
    result: Set<string>,
    visited: Set<string>
  ): void {
    const obranchPrefix = `${originalId}__obranch-`
    const clonePrefix = `${originalId}__clone`
    for (const loopId of this.dag.loopConfigs.keys()) {
      if (loopId.startsWith(obranchPrefix) || loopId.startsWith(clonePrefix)) {
        for (const id of this.collectAllLoopNodeIds(loopId, visited)) {
          result.add(id)
        }
      }
    }
    for (const parallelId of this.dag.parallelConfigs.keys()) {
      if (parallelId.startsWith(obranchPrefix) || parallelId.startsWith(clonePrefix)) {
        for (const id of this.collectAllParallelNodeIds(parallelId, visited)) {
          result.add(id)
        }
      }
    }
  }

  restoreLoopEdges(loopId: string): void {
    const loopConfig = this.dag.loopConfigs.get(loopId)
    if (!loopConfig) {
      logger.warn('Loop config not found for edge restoration', { loopId })
      return
    }

    const allLoopNodeIds = this.collectAllLoopNodeIds(loopId)

    if (this.edgeManager) {
      this.edgeManager.clearDeactivatedEdgesForNodes(allLoopNodeIds)
    }

    for (const nodeId of allLoopNodeIds) {
      const nodeToRestore = this.dag.nodes.get(nodeId)
      if (!nodeToRestore) continue

      for (const potentialSourceId of allLoopNodeIds) {
        const potentialSourceNode = this.dag.nodes.get(potentialSourceId)
        if (!potentialSourceNode) continue

        for (const [, edge] of potentialSourceNode.outgoingEdges) {
          if (edge.target === nodeId) {
            if (
              !this.isSubflowStartExitBypassEdge(potentialSourceId, nodeId, edge.sourceHandle) &&
              (edge.sourceHandle === undefined || !CONTROL_BACK_EDGE_HANDLES.has(edge.sourceHandle))
            ) {
              nodeToRestore.incomingEdges.add(potentialSourceId)
            }
          }
        }
      }
    }
  }

  private isSubflowStartExitBypassEdge(
    sourceId: string,
    targetId: string,
    sourceHandle?: string
  ): boolean {
    if (sourceHandle === EDGE.LOOP_EXIT) {
      const loopId = extractLoopIdFromSentinel(sourceId)
      return (
        !!loopId &&
        sourceId === buildLoopSentinelStartId(loopId) &&
        targetId === buildLoopSentinelEndId(loopId)
      )
    }

    if (sourceHandle === EDGE.PARALLEL_EXIT) {
      const parallelId = extractParallelIdFromSentinel(sourceId)
      return (
        !!parallelId &&
        sourceId === buildParallelSentinelStartId(parallelId) &&
        targetId === buildParallelSentinelEndId(parallelId)
      )
    }

    return false
  }

  getLoopScope(ctx: ExecutionContext, loopId: string): LoopScope | undefined {
    return ctx.loopExecutions?.get(loopId)
  }

  /**
   * Evaluates the initial condition for loops at the sentinel start.
   * - For while loops, the condition must be checked BEFORE the first iteration.
   * - For forEach loops, skip if the items array is empty.
   * - For for loops, skip if maxIterations is 0.
   * - For doWhile loops, always execute at least once.
   *
   * @returns true if the loop should execute, false if it should be skipped
   */
  async evaluateInitialCondition(ctx: ExecutionContext, loopId: string): Promise<boolean> {
    const scope = ctx.loopExecutions?.get(loopId)
    if (!scope) {
      logger.warn('Loop scope not found for initial condition evaluation', { loopId })
      return true
    }

    if (scope.loopType === 'forEach') {
      if (!scope.items || scope.items.length === 0) {
        logger.info('ForEach loop has empty collection, skipping loop body', { loopId })
        scope.skippedAtStart = true
        return false
      }
      return true
    }

    if (scope.loopType === 'for') {
      if (scope.maxIterations === 0) {
        logger.info('For loop has 0 iterations, skipping loop body', { loopId })
        scope.skippedAtStart = true
        return false
      }
      return true
    }

    if (scope.loopType === 'doWhile') {
      return true
    }

    if (scope.loopType === 'while') {
      if (!scope.condition) {
        logger.warn('No condition defined for while loop', { loopId })
        scope.skippedAtStart = true
        return false
      }

      const result = await this.evaluateWhileCondition(ctx, loopId, scope.condition, scope)
      logger.info('While loop initial condition evaluation', {
        loopId,
        conditionLength: scope.condition.length,
        result,
      })

      if (!result) {
        logger.info('While loop initial condition is false, skipping loop body', { loopId })
        scope.skippedAtStart = true
      }

      return result
    }

    return true
  }

  private async evaluateWhileCondition(
    ctx: ExecutionContext,
    loopId: string,
    condition: string,
    scope: LoopScope
  ): Promise<boolean> {
    logger.info('Evaluating loop condition', {
      conditionLength: condition.length,
      iteration: scope.iteration,
      workflowVariableCount: Object.keys(ctx.workflowVariables ?? {}).length,
    })

    let vmResult: Awaited<ReturnType<typeof executeInIsolatedVM>>
    try {
      const evaluatedCondition = await replaceLoopConditionReferences(condition, async (match) => {
        const resolved = await this.resolver.resolveSingleReference(ctx, '', match, scope)
        logger.debug('Resolved variable reference in loop condition', {
          referenceLength: match.length,
          resolvedType: resolved === null ? 'null' : typeof resolved,
        })
        if (resolved !== undefined) {
          if (typeof resolved === 'boolean' || typeof resolved === 'number') {
            return String(resolved)
          }
          if (typeof resolved === 'string') {
            const lower = resolved.toLowerCase().trim()
            if (lower === 'true' || lower === 'false') {
              return lower
            }
            return JSON.stringify(resolved)
          }
          return JSON.stringify(resolved)
        }
        return match
      })

      const workflowLoopId = stripOuterBranchSuffix(loopId)
      const codeNetwork = ctx.sideEffects
        ? codeNetworkFor({
            executionContext: ctx,
            site: {
              workflowId: ctx.workflowId,
              blockId: workflowLoopId,
              blockName:
                ctx.workflow?.blocks.find((block) => block.id === workflowLoopId)?.metadata?.name ??
                workflowLoopId,
              blockType: BlockType.LOOP,
            },
            params: {},
            registry: ctx.resolvedSecretTraceRegistry,
          })
        : undefined
      vmResult = await executeInIsolatedVM(
        {
          code: `return Boolean(${evaluatedCondition})`,
          params: {},
          envVars: {},
          contextVariables: {},
          timeoutMs: LOOP_CONDITION_TIMEOUT_MS,
          requestId: generateRequestId(),
          ownerKey: `user:${ctx.userId}`,
          ownerWeight: 1,
        },
        { fetchPolicy: codeNetwork?.fetchPolicy }
      )
    } catch (error) {
      return await this.failConditionEvaluation(ctx, loopId, scope, error)
    }

    if (vmResult.error) {
      const cause = new Error(vmResult.error.message)
      cause.name = vmResult.error.name
      if (vmResult.error.isSystemError !== true) markFailureKind(cause, 'user')
      return await this.failConditionEvaluation(ctx, loopId, scope, cause)
    }

    const result = Boolean(vmResult.result)

    logger.info('Loop condition evaluation result', {
      conditionLength: condition.length,
      result,
    })

    return result
  }

  /**
   * Fails the run when a While or Do While condition cannot be evaluated: a syntax or runtime
   * error in the condition, a reference that does not resolve, or a sandbox that could not run it.
   * Reading the failure as `false` would end the loop as if its condition had, handing downstream
   * blocks a truncated result on a run that reports success.
   */
  private async failConditionEvaluation(
    ctx: ExecutionContext,
    loopId: string,
    scope: LoopScope,
    cause: unknown
  ): Promise<never> {
    const loopType = scope.loopType === 'doWhile' ? 'doWhile' : 'while'
    const label = loopType === 'doWhile' ? 'Do While' : 'While'
    const { diagnostic: errorDiagnostic, persistedMessage: persistedErrorMessage } =
      projectLoopErrorMessage(
        `${label} loop condition could not be evaluated: ${toError(cause).message}`,
        `${label} loop condition could not be evaluated`,
        ctx.resolvedSecretTraceRegistry,
        loopId
      )
    const isUserFailure = classifyFailure(cause) === 'user'
    const logFn = isUserFailure ? logger.warn.bind(logger) : logger.error.bind(logger)
    logFn('Failed to evaluate loop condition', { ...errorDiagnostic, isUserFailure })
    await this.addLoopErrorLog(ctx, loopId, loopType, persistedErrorMessage, {})
    scope.validationError = persistedErrorMessage
    /** Logged above, so the engine does not log the same failure again as it propagates. */
    const failure = inheritFailureMarks(new Error(persistedErrorMessage), cause)
    markFailureLogged(failure)
    throw failure
  }
}
