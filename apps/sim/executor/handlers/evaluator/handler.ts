import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { projectResolvedModelInput } from '@/lib/execution/model-input-provenance'
import {
  addAutoRoutingCost,
  type AutoRoutingResult,
  resolveAutoModel,
  SIM_AUTO_SYSTEM_PREAMBLE,
} from '@/lib/model-router/resolve'
import {
  findMetricProblems,
  isTypedMetric,
  metricOutputKey,
  readTypedMetric,
} from '@/lib/workflows/evaluator-metrics'
import type { BlockOutput } from '@/blocks/types'
import { validateModelProvider } from '@/ee/access-control/utils/permission-check'
import { BlockType, DEFAULTS, EVALUATOR } from '@/executor/constants'
import {
  buildChatEvaluation,
  parseChatAnswers,
  readChatAnswer,
} from '@/executor/handlers/evaluator/chat'
import { buildDecisionEvaluation, readDecisionAnswer } from '@/executor/handlers/evaluator/decision'
import {
  type MetricPlan,
  type MetricResult,
  toProjectedMetric,
} from '@/executor/handlers/evaluator/metrics'
import type { BlockHandler, BlockNodeMetadata, ExecutionContext } from '@/executor/types'
import { isJSONString, parseJSON, stringifyJSON } from '@/executor/utils/json'
import { executeModelRequestWithFallbacks } from '@/executor/utils/model-fallback-request'
import { projectResolvedSecretDiagnosticError } from '@/executor/utils/resolved-secret-content-projection'
import { refuseResolvedSecretProjection } from '@/executor/utils/resolved-secret-projection-refusal'
import type { ResolvedSecretInputPath } from '@/executor/utils/resolved-secret-trace-registry'
import { resolveProxiedModelCost } from '@/providers/cost-policy'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import type { EvaluationAnswers } from '@/providers/evaluation/types'
import { isAutoModel, isEvaluationModel, SIM_AUTO_MODEL_ID } from '@/providers/models'
import type { ProviderRequest, ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'
import type { SerializedBlock } from '@/serializer/types'

const logger = createLogger('EvaluatorBlockHandler')

/**
 * How an error names a metric: by its name as the model may see it, so a resolved secret in the
 * name never reaches the error, else by its position.
 */
function describeMetricAt(metric: unknown, index: number): string {
  return isPlainRecord(metric) && typeof metric.name === 'string' && metric.name.trim()
    ? `Metric "${metric.name}"`
    : `Metric ${index + 1}`
}

/**
 * Handler for Evaluator blocks that assess content against criteria.
 */
export class EvaluatorBlockHandler implements BlockHandler {
  canHandle(block: SerializedBlock): boolean {
    return block.metadata?.id === BlockType.EVALUATOR
  }

  async execute(
    ctx: ExecutionContext,
    block: SerializedBlock,
    inputs: Record<string, any>,
    nodeMetadata?: BlockNodeMetadata
  ): Promise<BlockOutput> {
    const evaluatorConfig = {
      model: inputs.model || resolveDeploymentDefaultModel(),
      apiKey: inputs.apiKey,
      vertexProject: inputs.vertexProject,
      vertexLocation: inputs.vertexLocation,
      vertexCredential: inputs.vertexCredential,
      bedrockAccessKeyId: inputs.bedrockAccessKeyId,
      bedrockSecretKey: inputs.bedrockSecretKey,
      bedrockRegion: inputs.bedrockRegion,
      bedrockCredential: inputs.bedrockCredential,
      bedrockAuthMode: inputs.bedrockAuthMode,
    }

    const metrics: unknown[] = Array.isArray(inputs.metrics) ? inputs.metrics : []

    const modelInputPaths: ResolvedSecretInputPath[] = [
      ['content'],
      ['reference'],
      ...metrics.flatMap((metric, index) => {
        const at = (...path: string[]): ResolvedSecretInputPath => [
          'metrics',
          String(index),
          ...path,
        ]
        const listPaths = (field: 'levels' | 'labels') =>
          isPlainRecord(metric) && Array.isArray(metric[field])
            ? metric[field].map((_, item) => at(field, String(item)))
            : []
        return [
          at('name'),
          at('description'),
          at('range', 'min'),
          at('range', 'max'),
          ...listPaths('levels'),
          ...listPaths('labels'),
        ]
      }),
    ]
    const modelInputProjection = projectResolvedModelInput(
      ctx.resolvedSecretTraceRegistry,
      { content: inputs.content, reference: inputs.reference, metrics: inputs.metrics },
      modelInputPaths
    )
    if (!modelInputProjection.complete) {
      refuseResolvedSecretProjection({
        site: 'evaluator.contentMetricsModelInput',
        message: 'Evaluator model input could not be safely projected',
        registry: ctx.resolvedSecretTraceRegistry,
        inputPath: 'content,reference,metrics',
      })
    }
    const projectedMetrics = Array.isArray(modelInputProjection.value.metrics)
      ? modelInputProjection.value.metrics
      : []
    const [problem] = findMetricProblems(metrics)
    if (problem) {
      throw new Error(
        `${describeMetricAt(projectedMetrics[problem.index], problem.index)}: ${problem.message}`
      )
    }
    const plans = this.planMetrics(metrics, projectedMetrics)
    const projectedReference = modelInputProjection.value.reference
    const reference =
      projectedReference == null ? '' : this.processContent(projectedReference).trim()
    const isDecision = isEvaluationModel(evaluatorConfig.model)

    let model = evaluatorConfig.model
    let autoRouting: AutoRoutingResult | null = null
    let modelRequest: Partial<ProviderRequest>
    let fallbackSystemPrompt = ''
    let readAnswers: (result: ProviderResponse) => MetricResult[]

    if (isDecision) {
      const { state, questions, asked } = buildDecisionEvaluation(
        plans,
        modelInputProjection.value.content,
        reference
      )
      modelRequest = { evaluation: { state, questions } }
      readAnswers = (result) => {
        const answers = (result.answers ?? {}) as EvaluationAnswers
        return plans.map((plan, index) =>
          readDecisionAnswer(plan, asked[index], answers[asked[index].id], result.model)
        )
      }
    } else {
      const reasons = inputs.reasons === true
      const processedContent = this.processContent(modelInputProjection.value.content)
      const chat = buildChatEvaluation(plans, processedContent, reference, reasons)
      fallbackSystemPrompt = chat.systemPrompt
      let systemPrompt = chat.systemPrompt
      if (isAutoModel(model)) {
        autoRouting = await resolveAutoModel({
          ctx,
          blockId: block.id,
          signals: {
            systemPrompt,
            lastMessage: processedContent,
            messageCount: 1,
            toolNames: [],
            mediaKind: 'none',
            hasResponseFormat: true,
            approxInputTokens: Math.ceil((systemPrompt.length + processedContent.length) / 4),
          },
          fallbackModel: resolveDeploymentDefaultModel(),
        })
        model = autoRouting.model
        systemPrompt = [SIM_AUTO_SYSTEM_PREAMBLE, systemPrompt].filter(Boolean).join('\n\n')
        logger.info('Resolved sim-auto model for evaluator', {
          blockId: block.id,
          model,
          tier: autoRouting.tier,
          decidedBy: autoRouting.decidedBy,
        })
      }
      modelRequest = {
        systemPrompt,
        responseFormat: chat.responseFormat,
        context: stringifyJSON([
          {
            role: 'user',
            content:
              'Please evaluate the content provided in the system prompt. Return ONLY a valid JSON with metric scores.',
          },
        ]),
        temperature: EVALUATOR.DEFAULT_TEMPERATURE,
      }
      readAnswers = (result) => {
        const answers = parseChatAnswers(result.content)
        return plans.map((plan) => readChatAnswer(plan, answers, reasons, result.model))
      }
    }

    await validateModelProvider(ctx.userId, ctx.workspaceId, model, ctx)
    const providerId = getProviderFromModel(model)

    try {
      const providerRequest: ProviderRequest = {
        model,
        ...modelRequest,
        apiKey: evaluatorConfig.apiKey,
        azureEndpoint: inputs.azureEndpoint,
        azureApiVersion: inputs.azureApiVersion,
        vertexProject: evaluatorConfig.vertexProject,
        vertexLocation: evaluatorConfig.vertexLocation,
        bedrockAccessKeyId: evaluatorConfig.bedrockAccessKeyId,
        bedrockSecretKey: evaluatorConfig.bedrockSecretKey,
        bedrockRegion: evaluatorConfig.bedrockRegion,
        workflowId: ctx.workflowId,
        workspaceId: ctx.workspaceId,
      }

      const { result, usedFallback } = await executeModelRequestWithFallbacks({
        block,
        configuredModel: evaluatorConfig.model,
        fallbackModels: isDecision ? undefined : inputs.fallbackModels,
        fallbackSystemPrompt,
        autoBackups: autoRouting?.backups,
        retry: nodeMetadata?.retry,
        ctx,
        providerId,
        request: providerRequest,
        resolvedSecretTraceRegistry: modelInputProjection.registry,
        credentials: { inputs: evaluatorConfig, callerLabel: 'vertex-evaluator' },
      })

      const metricResults = readAnswers(result)
      const results = Object.fromEntries(
        plans.map((plan, index) => [plan.key, metricResults[index]])
      )
      const resultEntries = Object.entries(results)

      const inputTokens = result.tokens?.input || DEFAULTS.TOKENS.PROMPT
      const outputTokens = result.tokens?.output || DEFAULTS.TOKENS.COMPLETION

      const cost = addAutoRoutingCost(
        resolveProxiedModelCost(result.cost),
        autoRouting?.billableRoutingCost ?? 0
      )

      return {
        content: inputs.content,
        model: autoRouting && !usedFallback ? SIM_AUTO_MODEL_ID : result.model,
        tokens: {
          input: inputTokens,
          output: outputTokens,
          total: result.tokens?.total || DEFAULTS.TOKENS.TOTAL,
        },
        cost: {
          input: cost.input,
          output: cost.output,
          total: cost.total,
          ...(cost.routing === undefined ? {} : { routing: cost.routing }),
        },
        passed: resultEntries.every(([, metric]) => metric.passed !== false),
        results,
        // Last, so a saved metric named like an output still overrides it as it always has.
        ...Object.fromEntries(
          resultEntries.map(([key, metric]) => [key, metric.label ?? metric.score])
        ),
      }
    } catch (error) {
      logger.error(
        'Evaluator execution failed',
        projectResolvedSecretDiagnosticError(error, ctx.resolvedSecretTraceRegistry)
      )
      throw error
    }
  }

  /** The named metrics, each with what the model may see of it. */
  private planMetrics(metrics: unknown[], projectedMetrics: unknown[]): MetricPlan[] {
    return metrics.flatMap((metric, index) => {
      const projected = projectedMetrics[index]
      if (
        !isPlainRecord(metric) ||
        typeof metric.name !== 'string' ||
        !metric.name ||
        !isPlainRecord(projected) ||
        typeof projected.name !== 'string' ||
        !projected.name
      ) {
        logger.warn('Skipping invalid metric entry', {
          metricIndex: index,
          metricType: metric === null ? 'null' : typeof metric,
        })
        return []
      }
      return [
        {
          key: metricOutputKey(metric.name),
          projected: toProjectedMetric(projected, projected.name),
          typed: isTypedMetric(metric) ? readTypedMetric(metric) : null,
        },
      ]
    })
  }

  private processContent(content: any): string {
    if (typeof content === 'string') {
      if (isJSONString(content)) {
        const parsed = parseJSON(content, null)
        if (parsed) {
          return stringifyJSON(parsed)
        }
        return content
      }
      return content
    }

    if (typeof content === 'object') {
      return stringifyJSON(content)
    }

    return String(content || '')
  }
}
