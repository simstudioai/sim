/**
 * Adapts user-selected Sim tools into backend-neutral {@link PiToolSpec}s that
 * Pi can call in Local Dev. Each spec carries the tool's JSON-schema parameters
 * and an `execute` that runs the real Sim tool through `executeTool`, so the
 * agent's calls go through the same credential-access checks as any block.
 *
 * MCP and custom tools are skipped in v1; block/integration tools are supported.
 */

import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { SandboxCostSink } from '@/lib/execution/remote-sandbox/types'
import {
  readWorkflowInputFieldsForTool,
  readWorkflowMetadataForTool,
} from '@/lib/internal/workflows/read-tool-enrichment'
import { resolveCustomBlockToolBinding } from '@/lib/workflows/custom-blocks/operations'
import { getAllBlocks } from '@/blocks/registry'
import type { ToolInput } from '@/executor/handlers/agent/types'
import type { PiToolResult, PiToolSpec } from '@/executor/handlers/pi/core/backend'
import type { ExecutionContext } from '@/executor/types'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { annotateDuplicateToolBindings } from '@/executor/utils/tool-binding-labels'
import { assignProviderToolIdentities } from '@/providers/tool-identity'
import { ToolCallParamsError } from '@/providers/tool-params-error'
import type { ProviderToolConfig } from '@/providers/types'
import { transformBlockTool } from '@/providers/utils'
import { executeTool } from '@/tools'
import { mergeToolParameters, stripModelBlockedParams } from '@/tools/merge-params'
import { ToolSchemaEnrichmentError } from '@/tools/params'
import type { ToolResponse } from '@/tools/types'
import { getTool } from '@/tools/utils'
import { getToolAsync } from '@/tools/utils.server'

const logger = createLogger('PiSimTools')
const TOOL_RESULT_UNAVAILABLE_MESSAGE =
  'Tool execution settled, but its result could not be returned safely. Do not retry a mutation automatically.'
const TOOL_EXECUTION_FAILED_MESSAGE = 'Tool execution failed'

function unavailableToolResult(): PiToolResult {
  return {
    text: TOOL_RESULT_UNAVAILABLE_MESSAGE,
    isError: true,
  }
}

type PiToolResultProjection =
  | { safe: true; result: PiToolResult }
  | { safe: false; result: PiToolResult }

function projectToolResult(
  result: ToolResponse,
  registry: ResolvedSecretTraceRegistry | undefined
): PiToolResultProjection {
  try {
    if (!registry) {
      if (!result.success) {
        return {
          safe: true,
          result: {
            text: result.error || TOOL_EXECUTION_FAILED_MESSAGE,
            isError: true,
          },
        }
      }

      const text =
        typeof result.output === 'string' ? result.output : JSON.stringify(result.output ?? {})
      return typeof text === 'string'
        ? { safe: true, result: { text, isError: false } }
        : { safe: false, result: unavailableToolResult() }
    }

    if (result.success) {
      const projection = projectResolvedSecretModelContent(result.output, registry)
      if (!projection.safe) {
        return { safe: false, result: unavailableToolResult() }
      }

      const text =
        typeof projection.value === 'string'
          ? projection.value
          : JSON.stringify(projection.value ?? {})
      return typeof text === 'string'
        ? { safe: true, result: { text, isError: false } }
        : { safe: false, result: unavailableToolResult() }
    }

    if (!result.error) {
      return registry.isComplete()
        ? {
            safe: true,
            result: { text: TOOL_EXECUTION_FAILED_MESSAGE, isError: true },
          }
        : { safe: false, result: unavailableToolResult() }
    }

    const projection = projectResolvedSecretModelContent(result.error, registry)
    return projection.safe && typeof projection.value === 'string'
      ? { safe: true, result: { text: projection.value, isError: true } }
      : { safe: false, result: unavailableToolResult() }
  } catch {
    return { safe: false, result: unavailableToolResult() }
  }
}

function buildSimToolSpec(
  ctx: ExecutionContext,
  blockId: string,
  inputTools: ToolInput[],
  provider: ProviderToolConfig,
  toolIndex: number,
  sandboxCost?: SandboxCostSink
): PiToolSpec {
  const toolId = provider.canonicalId ?? provider.id
  const preseededParams = provider.params || {}

  return {
    name: provider.id,
    description: provider.description || '',
    parameters: (provider.parameters as Record<string, unknown>) || {
      type: 'object',
      properties: {},
    },
    execute: async (args) => {
      /**
       * The same transform the agent block applies before executing a tool: canonical
       * basic/advanced resolution, the block's own `params` function, and the decode
       * that turns the tool row's stringified values back into the shapes the tool
       * declares. Skipping it here left Pi local tools receiving a raw selector id
       * where the tool expected a resolved one, and `'false'` where it expected `false`.
       *
       * A failure keeps the raw params, matching `prepareToolExecution`, except a
       * `ToolCallParamsError`, which fails the call. The projected copy is only
       * transformed when the raw one was, so the two stay comparable.
       */
      let transformApplied = false
      const applyParamsTransform = (input: Record<string, unknown>): Record<string, unknown> => {
        if (!provider.paramsTransform) return input
        try {
          const transformed = provider.paramsTransform(input)
          transformApplied = true
          return transformed
        } catch (error) {
          if (error instanceof ToolCallParamsError) throw error
          logger.warn('paramsTransform failed for Pi local tool, using raw params', { error })
          return input
        }
      }

      // As `prepareToolExecution` does for the agent block: a param the tool keeps from the
      // model (`user-only`, `hidden`, a person's confirmation) is dropped from Pi's arguments.
      const modelArgs = stripModelBlockedParams(
        provider.modelBlockedParams,
        args as Record<string, unknown>
      )
      const params = applyParamsTransform(mergeToolParameters(preseededParams, modelArgs))
      const registry = ctx.resolvedSecretTraceRegistry
      const sourcePath = ['tools', String(toolIndex), 'params'] as const
      const toolCallRegistry = registry?.forkForInputPaths([sourcePath], {
        propagated: true,
      })
      if (toolCallRegistry && !toolCallRegistry.isComplete()) {
        return unavailableToolResult()
      }

      if (toolCallRegistry) {
        const inputProjection = toolCallRegistry.projectResolvedInputSelection({
          tools: inputTools,
        })
        const projectedTool = inputProjection.complete
          ? (inputProjection.value.tools as ToolInput[] | undefined)?.[toolIndex]
          : undefined
        if (!inputProjection.complete || !projectedTool) {
          return unavailableToolResult()
        }
        // Only the stored keys the transform kept: a value the selected operation hides was
        // dropped from `preseededParams`, so its projected copy must be dropped too.
        const projectedPreseededParams = Object.fromEntries(
          Object.entries(projectedTool.params || {}).filter(([key]) =>
            Object.hasOwn(preseededParams, key)
          )
        )
        const mergedProjectedParams = mergeToolParameters(projectedPreseededParams, modelArgs)

        // The projected copy has to go through the SAME transform, or its shape diverges
        // from the executed params and the comparison below reads that as a provenance
        // failure. If the transform succeeded for the real params but throws here, fail
        // closed rather than pairing transformed params with untransformed projected ones
        // — mirrors `prepareToolExecution`'s `tool-params-transform-failed`.
        let projectedParams = mergedProjectedParams
        if (transformApplied && provider.paramsTransform) {
          try {
            projectedParams = provider.paramsTransform(mergedProjectedParams)
          } catch (error) {
            logger.warn('paramsTransform failed for the Pi local tool projection', { error })
            toolCallRegistry.markIncomplete('tool-params-transform-failed')
            return unavailableToolResult()
          }
        }

        toolCallRegistry.recordTransformedInputProjection(params, projectedParams)
        if (!toolCallRegistry.isComplete()) return unavailableToolResult()
      }

      try {
        const result = await executeTool(
          toolId,
          {
            // User-preseeded values win over model arguments, and inputMapping is deep-merged.
            ...params,
            // Trusted execution context is written last so model arguments cannot override it.
            _context: {
              workflowId: ctx.workflowId,
              blockId,
              workspaceId: ctx.workspaceId,
              executionId: ctx.executionId,
              userId: ctx.userId,
              isDeployedContext: ctx.isDeployedContext,
              enforceCredentialAccess: ctx.enforceCredentialAccess,
              callChain: ctx.callChain,
            },
          },
          {
            executionContext: ctx,
            resolvedSecretTraceRegistry: toolCallRegistry,
          }
        )
        const resultCost = result.output?.cost
        const resultCostTotal =
          resultCost && typeof resultCost === 'object'
            ? (resultCost as Record<string, unknown>).total
            : undefined
        if (
          toolId === 'function_execute' &&
          sandboxCost &&
          typeof resultCostTotal === 'number' &&
          Number.isFinite(resultCostTotal) &&
          resultCostTotal > 0
        ) {
          sandboxCost.total += resultCostTotal
        }
        const projection = projectToolResult(result, toolCallRegistry?.forkForPropagatedEntries())
        if (projection.safe && registry && toolCallRegistry?.isComplete()) {
          registry.mergeToolCallRegistry(toolCallRegistry)
        }
        return projection.result
      } catch (error) {
        const projection = projectToolResult(
          {
            success: false,
            output: {},
            error: getErrorMessage(error, 'Tool execution failed'),
          },
          toolCallRegistry?.forkForPropagatedEntries()
        )
        if (projection.safe && registry && toolCallRegistry?.isComplete()) {
          registry.mergeToolCallRegistry(toolCallRegistry)
        }
        return projection.result
      }
    },
  }
}

/**
 * Builds the Sim tool specs exposed to Pi for a local run. Only tools the user
 * added to the block are included, and `usageControl: 'none'` tools are dropped.
 */
export async function buildSimToolSpecs(
  ctx: ExecutionContext,
  /** The Pi block, the block its tool calls act for. */
  blockId: string,
  inputTools: unknown,
  sandboxCost?: SandboxCostSink
): Promise<PiToolSpec[]> {
  if (!Array.isArray(inputTools)) return []

  const configuredTools: Array<{ provider: ProviderToolConfig; toolIndex: number }> = []

  for (const [toolIndex, tool] of (inputTools as ToolInput[]).entries()) {
    if ((tool.usageControl || 'auto') === 'none') continue
    if (!tool.type || tool.type === 'mcp' || tool.type === 'custom-tool') continue

    try {
      const provider = await transformBlockTool(tool, {
        selectedOperation: tool.operation,
        getAllBlocks,
        getTool,
        getToolAsync,
        enrichmentContext: {
          workflowId: ctx.workflowId,
          workspaceId: ctx.workspaceId,
          executionId: ctx.executionId,
          userId: ctx.userId,
          executorDelegationOrigin: ctx.executorDelegationOrigin,
        },
        resolveCustomBlockBinding: (blockType: string) =>
          resolveCustomBlockToolBinding(blockType, ctx.workspaceId),
        readWorkflowInputFields: readWorkflowInputFieldsForTool,
        readWorkflowMetadata: readWorkflowMetadataForTool,
      })

      if (!provider?.id) continue
      configuredTools.push({ provider, toolIndex })
    } catch (error) {
      if (error instanceof ToolSchemaEnrichmentError) throw error
      logger.warn('Failed to adapt Sim tool for Pi', {
        type: tool.type,
        error: getErrorMessage(error),
      })
    }
  }

  const providers = configuredTools.map(({ provider }) => provider)
  await annotateDuplicateToolBindings(ctx, providers)
  assignProviderToolIdentities(providers)
  return configuredTools.map(({ provider, toolIndex }) =>
    buildSimToolSpec(ctx, blockId, inputTools, provider, toolIndex, sandboxCost)
  )
}
