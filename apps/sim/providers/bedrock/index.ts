import {
  BedrockRuntimeClient,
  type BedrockRuntimeClientConfig,
  type ContentBlock,
  type ConversationRole,
  ConverseCommand,
  type ConverseResponse,
  ConverseStreamCommand,
  type OutputConfig,
  type Tool,
  type ToolConfiguration,
  type ToolResultBlock,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { getAwsCredentials, getDefaultBedrockRegion } from '@/lib/core/config/aws'
import { isBedrockDeploymentCredentialsEnabled, isHosted } from '@/lib/core/config/env-flags'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { organizationAwsRequestHandler } from '@/lib/core/network/organization-aws-handler.server'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { awsRequestHandler } from '@/lib/core/network/proxy-agent.server'
import { validateAwsRegion } from '@/lib/core/security/input-validation'
import type { IterationToolCall, NormalizedBlockOutput, StreamingExecution } from '@/executor/types'
import { MAX_TOOL_ITERATIONS } from '@/providers'
import { bedrockDecisionsAdapter } from '@/providers/bedrock/decisions'
import { getBedrockBaseModelId } from '@/providers/bedrock/model-id'
import {
  shouldCacheBedrockPrefix,
  withSystemCachePoint,
  withToolsCachePoint,
} from '@/providers/bedrock/prompt-cache'
import { convertBedrockRequestHistory } from '@/providers/bedrock/request-history'
import { createBedrockStreamingToolLoopStream } from '@/providers/bedrock/streaming-tool-loop'
import { buildBedrockThinkingRequest } from '@/providers/bedrock/thinking'
import {
  addBedrockUsage,
  buildBedrockUsageCost,
  buildBedrockUsageTokens,
  createBedrockUsageAccumulator,
  toBedrockConversationUsage,
} from '@/providers/bedrock/usage'
import {
  checkForForcedToolUsage,
  createReadableStreamFromBedrockStream,
  generateToolUseId,
  getBedrockInferenceProfileId,
  getBedrockReasoningText,
  supportsToolResultStatus,
} from '@/providers/bedrock/utils'
import { getCachedProviderClient } from '@/providers/client-cache'
import {
  isConversationContextError,
  prepareConversationGeneration,
} from '@/providers/conversation-generation'
import {
  captureProviderConversationStep,
  recordProviderConversationToolError,
} from '@/providers/conversation-history'
import { executeEvaluation } from '@/providers/evaluation/execute'
import {
  getModelCapabilities,
  getProviderDefaultModel,
  getProviderModels,
  isKnownModelId,
  supportsNativeStructuredOutputs,
} from '@/providers/models'
import { executeProviderTool } from '@/providers/runtime-context'
import { createSettledAgentEventStream } from '@/providers/stream-events'
import { createStreamingExecution } from '@/providers/streaming-execution'
import { isAbortError, providerFailureLogLevel } from '@/providers/streaming-tool-loop-shared'
import { enrichLastModelSegment } from '@/providers/trace-enrichment'
import type {
  FunctionCallResponse,
  ProviderConfig,
  ProviderRequest,
  ProviderResponse,
  TimeSegment,
} from '@/providers/types'
import { ProviderError } from '@/providers/types'
import {
  describeModelLevel,
  PROVIDER_PLACEHOLDER_KEY,
  prepareToolExecution,
  prepareToolsWithUsageControl,
  sumToolCosts,
} from '@/providers/utils'

const logger = createLogger('BedrockProvider')

/** Bedrock Runtime defaults to HTTP/2, which a customer's direct requests keep. */
const customerRequestHandler = () => organizationAwsRequestHandler({ http2: true })

function enrichLastModelSegmentFromBedrockResponse(
  timeSegments: TimeSegment[],
  response: ConverseResponse,
  extras: { model: string }
): void {
  const blocks: ContentBlock[] = response.output?.message?.content ?? []

  const assistantText = blocks
    .filter((b): b is ContentBlock & { text: string } => 'text' in b && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
  const assistantContent = assistantText.length > 0 ? assistantText : undefined

  const toolCalls: IterationToolCall[] = blocks
    .filter((b): b is ContentBlock & { toolUse: ToolUseBlock } => 'toolUse' in b && !!b.toolUse)
    .map((b) => {
      const input = b.toolUse.input
      return {
        id: b.toolUse.toolUseId ?? '',
        name: b.toolUse.name ?? '',
        arguments: isRecordLike(input) ? (input as Record<string, unknown>) : {},
      }
    })

  const inputTokens = response.usage?.inputTokens
  const outputTokens = response.usage?.outputTokens
  const usage = createBedrockUsageAccumulator(extras.model)
  addBedrockUsage(usage, response.usage)
  const hasCompleteUsage = typeof inputTokens === 'number' && typeof outputTokens === 'number'

  let cost: { input: number; output: number; total: number } | undefined
  if (hasCompleteUsage) {
    const full = buildBedrockUsageCost(usage)
    cost = { input: full.input, output: full.output, total: full.total }
  }

  const thinkingContent = getBedrockReasoningText(blocks)

  enrichLastModelSegment(timeSegments, {
    assistantContent,
    thinkingContent: thinkingContent || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    finishReason: response.stopReason ?? undefined,
    tokens: hasCompleteUsage
      ? buildBedrockUsageTokens(usage)
      : inputTokens !== undefined || outputTokens !== undefined
        ? { input: inputTokens, output: outputTokens }
        : undefined,
    cost,
    provider: 'aws.bedrock',
  })
}

/**
 * The credentials a Bedrock client signs with, and the part of its cache key
 * that names them, or `null` when the client must not be cached. A saved
 * credential's session is used alone, so selecting one never falls back to
 * inline keys or the deployment's own AWS credentials. An STS session (assumed
 * or keyless role) is fresh on every resolve, so its client is built for the one
 * request rather than filling the shared client cache with entries never read
 * again. A long-lived saved key pair is keyed by credential plus a digest of the
 * key material, so a corrected pair gets a fresh client without the cache key
 * holding a secret.
 */
function resolveBedrockClientCredentials(request: ProviderRequest): {
  credentials: BedrockRuntimeClientConfig['credentials']
  credentialKey: string | null
  createRequestHandler: () => BedrockRuntimeClientConfig['requestHandler']
} {
  const session = request.bedrockSession
  if (session) {
    const { accessKeyId, secretAccessKey, sessionToken } = session
    if (sessionToken) {
      return {
        credentials: { accessKeyId, secretAccessKey, sessionToken },
        credentialKey: null,
        createRequestHandler: customerRequestHandler,
      }
    }
    return {
      credentials: { accessKeyId, secretAccessKey },
      credentialKey: [
        'credential',
        session.credentialId,
        sha256Hex([accessKeyId, secretAccessKey].join('\0')),
      ].join(':'),
      createRequestHandler: customerRequestHandler,
    }
  }

  const hasAccessKey = Boolean(request.bedrockAccessKeyId)
  const hasSecretKey = Boolean(request.bedrockSecretKey)
  if (hasAccessKey !== hasSecretKey) {
    throw new Error(
      'Both bedrockAccessKeyId and bedrockSecretKey must be provided together. ' +
        'Provide both for explicit credentials, or omit both to use the deployment AWS credentials where BEDROCK_USE_DEPLOYMENT_CREDENTIALS allows it.'
    )
  }

  if (request.bedrockAccessKeyId && request.bedrockSecretKey) {
    // Key on the full credential (access key id + secret) so a corrected secret
    // under the same access key id yields a fresh client rather than a stale one.
    return {
      credentials: {
        accessKeyId: request.bedrockAccessKeyId,
        secretAccessKey: request.bedrockSecretKey,
      },
      credentialKey: `${request.bedrockAccessKeyId}:${request.bedrockSecretKey}`,
      createRequestHandler: customerRequestHandler,
    }
  }
  /**
   * On hosted Sim the deployment's credentials are Sim's own AWS account, which a
   * Bedrock call never borrows: choosing Bedrock means the caller's AWS account.
   * A self-hosted deployment lends its own only when the operator turns that on.
   */
  if (isHosted) {
    throw new UserFailure(
      'AWS Bedrock needs your AWS access keys or a saved AWS credential. To run Claude without an AWS account, choose the Anthropic model instead.'
    )
  }
  if (!isBedrockDeploymentCredentialsEnabled) {
    throw new UserFailure(
      'This deployment does not lend its AWS credentials to Bedrock calls. Add your AWS access keys or a saved AWS credential.'
    )
  }
  // The deployment's own credentials stay on Sim's network, never an organization's route.
  return {
    credentials: getAwsCredentials(),
    credentialKey: 'default-chain',
    createRequestHandler: awsRequestHandler,
  }
}

export const bedrockProvider: ProviderConfig = {
  id: 'bedrock',
  name: 'AWS Bedrock',
  description: 'AWS Bedrock foundation models',
  version: '1.0.0',
  models: getProviderModels('bedrock'),
  defaultModel: getProviderDefaultModel('bedrock'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    const { credentials, credentialKey, createRequestHandler } =
      resolveBedrockClientCredentials(request)
    const region = request.bedrockRegion || getDefaultBedrockRegion()

    // The AWS SDK interpolates the region into the Bedrock endpoint hostname, so an
    // unvalidated value can redirect the signed request to an attacker-chosen host.
    const regionValidation = validateAwsRegion(region, 'bedrockRegion')
    if (!regionValidation.isValid) {
      logger.warn('Blocked invalid Bedrock region', { error: regionValidation.error })
      throw new Error(`Invalid Bedrock region: ${regionValidation.error}`)
    }

    if (request.evaluation) {
      const usesCustomerCredentials = Boolean(request.bedrockSession || request.bedrockAccessKeyId)
      return executeEvaluation(
        { ...request, apiKey: PROVIDER_PLACEHOLDER_KEY },
        bedrockDecisionsAdapter(
          region,
          credentials,
          // egress-direct: the deployment's own credentials stay on Sim's network
          usesCustomerCredentials ? outboundFetch : fetch
        )
      )
    }

    const bedrockModelId = getBedrockInferenceProfileId(request.model, region)

    logger.info('Bedrock request', {
      requestModel: request.model,
      inferenceProfileId: bedrockModelId,
      region,
    })

    const buildClient = () =>
      new BedrockRuntimeClient({ region, credentials, requestHandler: createRequestHandler() })
    const client =
      credentialKey === null
        ? buildClient()
        : getCachedProviderClient(`bedrock::${region}::${credentialKey}`, buildClient)

    const { messages, systemContent } = convertBedrockRequestHistory(request)
    const canonicalModelId = `bedrock/${getBedrockBaseModelId(request.model)}`
    const knownModel = isKnownModelId(canonicalModelId)
    const modelCapabilities = getModelCapabilities(canonicalModelId)
    const requestedMaxTokens =
      request.maxTokens != null ? Number.parseInt(String(request.maxTokens)) : undefined

    // The 'none' sentinel sends no thinking config unless the model declares a noneMode.
    const thinkingRequest = request.thinkingLevel
      ? buildBedrockThinkingRequest(
          canonicalModelId,
          request.thinkingLevel,
          request.agentEvents === true,
          requestedMaxTokens
        )
      : null
    if (request.thinkingLevel && request.thinkingLevel !== 'none' && !thinkingRequest) {
      logger.warn('Thinking level not supported for model, ignoring', {
        thinkingLevel: describeModelLevel(request.thinkingLevel),
        model: request.model,
      })
    }
    const additionalModelRequestFields = thinkingRequest?.additionalModelRequestFields
    const canForceTools =
      modelCapabilities?.forcedToolUse !== false && !thinkingRequest?.restrictsForcedTools

    if (messages.length === 0) {
      messages.push({
        role: 'user' as ConversationRole,
        content: [{ text: 'Hello' }],
      })
    }

    let structuredOutputTool: Tool | undefined
    let outputConfig: OutputConfig | undefined
    const structuredOutputToolName = 'structured_output'

    if (request.responseFormat) {
      const schema = request.responseFormat.schema || request.responseFormat
      const schemaName = request.responseFormat.name || 'response'

      /**
       * Converse's native `outputConfig` and Claude's `output_config` (thinking effort) in
       * `additionalModelRequestFields` have no documented way to combine, so a request that
       * sets effort keeps it and takes the structured-output fallback below instead.
       */
      const thinkingSetsOutputConfig = Boolean(thinkingRequest?.setsOutputConfig)
      if (
        supportsNativeStructuredOutputs(request.model) &&
        !request.tools?.length &&
        !thinkingSetsOutputConfig
      ) {
        outputConfig = {
          textFormat: {
            type: 'json_schema',
            structure: {
              jsonSchema: {
                name: schemaName,
                schema: JSON.stringify(schema),
              },
            },
          },
        }
        logger.info(`Using native structured outputs: ${schemaName}`)
      } else if (!canForceTools) {
        systemContent.push({
          text: `Respond with only a valid JSON object matching this schema: ${JSON.stringify(schema)}`,
        })
        logger.info(`Using schema instructions for model without forced tool choice: ${schemaName}`)
      } else {
        structuredOutputTool = {
          toolSpec: {
            name: structuredOutputToolName,
            description: `Output the response as structured JSON matching the ${schemaName} schema. You MUST call this tool to provide your final response.`,
            inputSchema: {
              json: schema,
            },
          },
        }
        logger.info(`Using tool-based structured outputs: ${schemaName}`)
      }
    }

    let bedrockTools: Tool[] | undefined
    let toolChoice: any = { auto: {} }
    let preparedTools: ReturnType<typeof prepareToolsWithUsageControl> | null = null

    if (request.tools?.length) {
      bedrockTools = request.tools.map((tool) => ({
        toolSpec: {
          name: tool.id,
          description: tool.description,
          inputSchema: {
            json: {
              type: 'object',
              properties: tool.parameters.properties,
              required: tool.parameters.required,
            },
          },
        },
      }))

      preparedTools = prepareToolsWithUsageControl(
        bedrockTools.map((t) => ({
          name: t.toolSpec?.name || '',
          description: t.toolSpec?.description || '',
          input_schema: t.toolSpec?.inputSchema?.json,
        })),
        request.tools,
        logger,
        'bedrock'
      )

      const { tools: filteredTools, toolChoice: preparedToolChoice } = preparedTools
      bedrockTools = filteredTools?.length
        ? filteredTools.map((tool) => ({
            toolSpec: {
              name: tool.name,
              description: tool.description,
              inputSchema: { json: tool.input_schema },
            },
          }))
        : undefined

      if (bedrockTools?.length) {
        if (preparedToolChoice !== 'none' && !canForceTools) {
          toolChoice = { auto: {} }
        } else if (preparedToolChoice === 'auto') {
          toolChoice = { auto: {} }
        } else if (preparedToolChoice === 'none') {
          toolChoice = undefined
          bedrockTools = undefined
        } else if (
          preparedToolChoice?.type === 'tool' &&
          typeof preparedToolChoice.name === 'string' &&
          preparedToolChoice.name.length > 0
        ) {
          toolChoice = { tool: { name: preparedToolChoice.name } }
          logger.info(`Using Bedrock tool_choice format: force tool "${preparedToolChoice.name}"`)
        } else if (
          preparedToolChoice?.type === 'function' &&
          typeof preparedToolChoice.function?.name === 'string' &&
          preparedToolChoice.function.name.length > 0
        ) {
          toolChoice = { tool: { name: preparedToolChoice.function.name } }
          logger.info(
            `Using Bedrock tool_choice format: force tool "${preparedToolChoice.function.name}"`
          )
        } else if (preparedToolChoice?.type === 'any') {
          toolChoice = { any: {} }
          logger.info('Using Bedrock tool_choice format: any tool')
        } else {
          throw new Error('Invalid Bedrock tool choice returned by tool preparation')
        }
      }
    } else if (structuredOutputTool) {
      bedrockTools = [structuredOutputTool]
      toolChoice = { tool: { name: structuredOutputToolName } }
      logger.info('Using structured_output tool as only tool (forced)')
    }

    /**
     * Cache checkpoints go on the static prefix once tools and system text are final, the
     * same placement as the Anthropic provider: after the last tool and the last system
     * block. Converse processes them tools → system → messages, so the conversation after
     * them can change without invalidating the cached prefix.
     */
    const cacheStaticPrefix = shouldCacheBedrockPrefix(request, canonicalModelId, modelCapabilities)
    const systemPromptWithSchema = cacheStaticPrefix
      ? withSystemCachePoint(systemContent)
      : systemContent
    // Only the block's own tools are a stable prefix; the lone forced `structured_output`
    // tool is request-specific, so it gets no breakpoint.
    const requestTools =
      cacheStaticPrefix && bedrockTools && request.tools?.length
        ? withToolsCachePoint(bedrockTools)
        : bedrockTools

    const hasToolContentInMessages = messages.some((msg) =>
      msg.content?.some(
        (block) =>
          ('toolUse' in block && block.toolUse) || ('toolResult' in block && block.toolResult)
      )
    )

    const toolConfig: ToolConfiguration | undefined = requestTools?.length
      ? {
          tools: requestTools,
          toolChoice,
        }
      : hasToolContentInMessages && request.tools?.length
        ? {
            tools: request.tools.map((tool) => ({
              toolSpec: {
                name: tool.id,
                description: tool.description,
                inputSchema: {
                  json: {
                    type: 'object',
                    properties: tool.parameters.properties,
                    required: tool.parameters.required,
                  },
                },
              },
            })),
            toolChoice: { auto: {} },
          }
        : undefined

    if (hasToolContentInMessages && !toolConfig) {
      throw new Error(
        'Messages contain tool use/result blocks but no tools were provided. ' +
          'Bedrock requires toolConfig when processing messages with tool content.'
      )
    }

    const inferenceConfig: { temperature?: number; maxTokens?: number } = {}
    // Claude's thinking is not compatible with temperature modifications.
    if (
      !thinkingRequest &&
      ((knownModel && modelCapabilities?.temperature) ||
        (!knownModel && request.temperature != null))
    ) {
      inferenceConfig.temperature = Number.parseFloat(String(request.temperature ?? 0.7))
    }
    const maxTokens = thinkingRequest?.maxTokens ?? requestedMaxTokens
    if (maxTokens != null) {
      inferenceConfig.maxTokens = maxTokens
    }

    /**
     * The live tool loop cannot honor responseFormat — structured output on
     * Bedrock rides a final forced `structured_output` tool call that only the
     * silent loop performs — so those requests fall back to the silent path.
     */
    const liveToolLoopSupported = !request.responseFormat

    if (request.stream && liveToolLoopSupported && bedrockTools && bedrockTools.length > 0) {
      logger.info('Using streaming tool loop for Bedrock request')

      const providerStartTime = Date.now()
      const providerStartTimeISO = new Date(providerStartTime).toISOString()
      const timeSegments: TimeSegment[] = []
      const forcedTools = preparedTools?.forcedTools || []

      return createStreamingExecution({
        model: request.model,
        providerStartTime,
        providerStartTimeISO,
        timing: {
          kind: 'accumulated',
          modelTime: 0,
          toolsTime: 0,
          firstResponseTime: 0,
          iterations: 1,
          timeSegments,
        },
        initialTokens: { input: 0, output: 0, total: 0 },
        initialCost: { total: 0.0, input: 0.0, output: 0.0 },
        isStreaming: true,
        streamFormat: 'agent-events-v1',
        createStream: ({ output, finalizeTiming }) =>
          createBedrockStreamingToolLoopStream({
            client,
            modelId: bedrockModelId,
            request,
            messages,
            system: systemPromptWithSchema.length > 0 ? systemPromptWithSchema : undefined,
            inferenceConfig,
            additionalModelRequestFields,
            bedrockTools: requestTools ?? bedrockTools,
            toolChoice,
            logger,
            timeSegments,
            forcedTools,
            onComplete: (result) => {
              output.content = result.content
              output.tokens = result.tokens
              output.cost = result.cost
              output.toolCalls = result.toolCalls as NormalizedBlockOutput['toolCalls']
              if (output.providerTiming) {
                output.providerTiming.modelTime = result.modelTime
                output.providerTiming.toolsTime = result.toolsTime
                output.providerTiming.firstResponseTime = result.firstResponseTime
                output.providerTiming.iterations = result.iterations
              }
              finalizeTiming()
            },
          }),
      })
    }

    if (request.stream && (!bedrockTools || bedrockTools.length === 0)) {
      logger.info('Using streaming response for Bedrock request (no tools)')

      const providerStartTime = Date.now()
      const providerStartTimeISO = new Date(providerStartTime).toISOString()

      const command = new ConverseStreamCommand(
        await prepareConversationGeneration(request, 'bedrock', {
          modelId: bedrockModelId,
          messages,
          system: systemPromptWithSchema.length > 0 ? systemPromptWithSchema : undefined,
          inferenceConfig,
          ...(additionalModelRequestFields ? { additionalModelRequestFields } : {}),
          outputConfig,
        })
      )

      const streamResponse = await client.send(
        command,
        request.abortSignal ? { abortSignal: request.abortSignal } : undefined
      )

      if (!streamResponse.stream) {
        throw new Error('No stream returned from Bedrock')
      }

      const bedrockStream = streamResponse.stream
      const streamingResult = createStreamingExecution({
        model: request.model,
        providerStartTime,
        providerStartTimeISO,
        timing: { kind: 'simple', segmentName: request.model },
        initialTokens: { input: 0, output: 0, total: 0 },
        initialCost: { total: 0.0, input: 0.0, output: 0.0 },
        isStreaming: true,
        streamFormat: 'agent-events-v1',
        createStream: ({ output, finalizeTiming }) =>
          createReadableStreamFromBedrockStream(bedrockStream, async (content, usage, message) => {
            await captureProviderConversationStep(
              request,
              'bedrock',
              message,
              toBedrockConversationUsage(usage, request.model),
              { requestHistory: messages }
            )
            const streamUsage = createBedrockUsageAccumulator(request.model)
            addBedrockUsage(streamUsage, usage)
            output.content = content
            output.tokens = buildBedrockUsageTokens(streamUsage)

            const costResult = buildBedrockUsageCost(streamUsage)
            output.cost = {
              input: costResult.input,
              output: costResult.output,
              total: costResult.total,
            }

            const thinking = getBedrockReasoningText(message.content ?? [])
            const segment = output.providerTiming?.timeSegments?.[0]
            if (segment && thinking) {
              segment.thinkingContent = thinking
            }

            finalizeTiming()
          }),
      })

      return streamingResult
    }

    const captureConversationResponse = async (
      response: ConverseResponse,
      requestHistory: readonly unknown[]
    ) => {
      const message = response.output?.message
      if (!message) return
      const structured =
        structuredOutputTool &&
        message.content?.find((block) => block.toolUse?.name === structuredOutputToolName)
      await captureProviderConversationStep(
        request,
        'bedrock',
        structured?.toolUse
          ? {
              role: 'assistant',
              content: [{ text: JSON.stringify(structured.toolUse.input, null, 2) }],
            }
          : message,
        toBedrockConversationUsage(response.usage, request.model),
        { requestHistory }
      )
    }

    const providerStartTime = Date.now()
    const providerStartTimeISO = new Date(providerStartTime).toISOString()

    try {
      const initialCallTime = Date.now()
      const originalToolChoice = toolChoice
      const forcedTools = preparedTools?.forcedTools || []
      let usedForcedTools: string[] = []

      const command = new ConverseCommand(
        await prepareConversationGeneration(request, 'bedrock', {
          modelId: bedrockModelId,
          messages,
          system: systemPromptWithSchema.length > 0 ? systemPromptWithSchema : undefined,
          inferenceConfig,
          ...(additionalModelRequestFields ? { additionalModelRequestFields } : {}),
          outputConfig,
          toolConfig,
        })
      )

      let currentResponse = await client.send(
        command,
        request.abortSignal ? { abortSignal: request.abortSignal } : undefined
      )
      await captureConversationResponse(currentResponse, messages)

      const firstResponseTime = Date.now() - initialCallTime

      let content = ''
      if (currentResponse.output?.message?.content) {
        const structuredOutputCall = currentResponse.output.message.content.find(
          (block): block is ContentBlock & { toolUse: ToolUseBlock } =>
            'toolUse' in block && block.toolUse?.name === structuredOutputToolName
        )

        if (structuredOutputCall && structuredOutputTool) {
          content = JSON.stringify(structuredOutputCall.toolUse.input, null, 2)
          logger.info('Extracted structured output from tool call')
        } else {
          const textBlocks = currentResponse.output.message.content.filter(
            (block): block is ContentBlock & { text: string } => 'text' in block
          )
          content = textBlocks.map((block) => block.text).join('\n')
        }
      }

      const usage = createBedrockUsageAccumulator(request.model)
      addBedrockUsage(usage, currentResponse.usage)

      const toolCalls: FunctionCallResponse[] = []
      const toolResults: Record<string, unknown>[] = []
      const currentMessages = [...messages]
      let iterationCount = 0
      let hasUsedForcedTool = false
      let modelTime = firstResponseTime
      let toolsTime = 0

      const timeSegments: TimeSegment[] = [
        {
          type: 'model',
          name: request.model,
          startTime: initialCallTime,
          endTime: initialCallTime + firstResponseTime,
          duration: firstResponseTime,
        },
      ]

      enrichLastModelSegmentFromBedrockResponse(timeSegments, currentResponse, {
        model: request.model,
      })

      const initialToolUseContentBlocks = (currentResponse.output?.message?.content || []).filter(
        (block): block is ContentBlock & { toolUse: ToolUseBlock } => 'toolUse' in block
      )
      const toolUseBlocks = initialToolUseContentBlocks.map((block) => ({
        name: block.toolUse.name || '',
      }))

      const firstCheckResult = checkForForcedToolUsage(
        toolUseBlocks,
        originalToolChoice,
        forcedTools,
        usedForcedTools
      )
      if (firstCheckResult) {
        hasUsedForcedTool = firstCheckResult.hasUsedForcedTool
        usedForcedTools = firstCheckResult.usedForcedTools
      }

      while (iterationCount < MAX_TOOL_ITERATIONS) {
        /**
         * The synthetic `structured_output` tool is the answer, not a tool to run: once the
         * model calls it, take its input and stop, as the forced extraction call below does.
         */
        const structuredOutputCall = structuredOutputTool
          ? currentResponse.output?.message?.content?.find(
              (block): block is ContentBlock & { toolUse: ToolUseBlock } =>
                'toolUse' in block && block.toolUse?.name === structuredOutputToolName
            )
          : undefined
        if (structuredOutputCall) {
          content = JSON.stringify(structuredOutputCall.toolUse.input, null, 2)
          break
        }

        const textContentBlocks = (currentResponse.output?.message?.content || []).filter(
          (block): block is ContentBlock & { text: string } => 'text' in block
        )
        const textContent = textContentBlocks.map((block) => block.text).join('\n')

        if (textContent) {
          content = textContent
        }

        const toolUseContentBlocks = (currentResponse.output?.message?.content || []).filter(
          (block): block is ContentBlock & { toolUse: ToolUseBlock } => 'toolUse' in block
        )
        const currentToolUses = toolUseContentBlocks.map((block) => block.toolUse)

        if (currentToolUses.length > 0 && currentResponse.stopReason !== 'tool_use') {
          throw new Error(
            `Bedrock returned tool use with stop reason ${currentResponse.stopReason ?? 'missing'}`
          )
        }
        if (currentToolUses.length === 0) {
          break
        }

        const toolsStartTime = Date.now()

        const toolExecutionPromises = currentToolUses.map(async (toolUse: ToolUseBlock) => {
          const toolCallStartTime = Date.now()
          const toolName = toolUse.name || ''
          const toolArgs = isRecordLike(toolUse.input)
            ? (toolUse.input as Record<string, unknown>)
            : undefined
          const toolUseId = toolUse.toolUseId || generateToolUseId(toolName)

          try {
            if (!toolArgs) {
              throw new Error(`Arguments for tool "${toolName}" must be an object`)
            }

            const tool = request.tools?.find((t) => t.id === toolName)
            if (!tool) {
              await recordProviderConversationToolError(
                request,
                toolUse.toolUseId,
                toolName,
                `Tool "${toolName}" is not available`
              )
              const toolCallEndTime = Date.now()
              return {
                toolUseId,
                toolName,
                toolArgs,
                toolParams: {},
                result: {
                  success: false,
                  output: undefined,
                  error: `Tool not found: ${toolName}`,
                },
                startTime: toolCallStartTime,
                endTime: toolCallEndTime,
                duration: toolCallEndTime - toolCallStartTime,
              }
            }

            const { toolParams, executionParams } = prepareToolExecution(
              tool,
              toolArgs,
              request,
              toolUse.toolUseId
            )
            const { rawResponse, modelResponse } = await executeProviderTool(
              toolName,
              executionParams,
              {
                signal: request.abortSignal,
              }
            )
            const toolCallEndTime = Date.now()

            return {
              toolUseId,
              toolName,
              toolArgs: toolArgs ?? {},
              toolParams,
              result: rawResponse,
              modelResult: modelResponse,
              startTime: toolCallStartTime,
              endTime: toolCallEndTime,
              duration: toolCallEndTime - toolCallStartTime,
            }
          } catch (error) {
            if (isAbortError(error) || request.abortSignal?.aborted) {
              throw error
            }
            const toolCallEndTime = Date.now()
            await recordProviderConversationToolError(
              request,
              toolUse.toolUseId,
              toolName,
              getErrorMessage(error, 'Tool execution failed')
            )
            logger.error('Error processing tool call:', { error, toolName })

            return {
              toolUseId,
              toolName,
              toolArgs,
              toolParams: {},
              result: {
                success: false,
                output: undefined,
                error: getErrorMessage(error, 'Tool execution failed'),
              },
              startTime: toolCallStartTime,
              endTime: toolCallEndTime,
              duration: toolCallEndTime - toolCallStartTime,
            }
          }
        })

        const executionResults = await Promise.all(toolExecutionPromises)

        // Bedrock rejects a blank text block on replay even when it produced
        // one itself, so drop whitespace-only text while echoing the rest.
        const assistantContent: ContentBlock[] = (
          currentResponse.output?.message?.content ?? []
        ).filter((block) => !('text' in block) || Boolean(block.text?.trim()))
        currentMessages.push({
          role: 'assistant' as ConversationRole,
          content: assistantContent,
        })

        const toolResultContent: ContentBlock[] = []

        for (const executionResult of executionResults) {
          const { toolUseId, toolName, toolParams, result, startTime, endTime, duration } =
            executionResult
          const modelResult =
            'modelResult' in executionResult && executionResult.modelResult
              ? executionResult.modelResult
              : result

          timeSegments.push({
            type: 'tool',
            name: toolName,
            startTime,
            endTime,
            duration,
          })

          let resultContent: unknown
          if (result.success) {
            if (isRecordLike(result.output)) {
              toolResults.push(result.output)
            }
            resultContent = result.output ?? null
          } else {
            resultContent = {
              error: true,
              message: result.error || 'Tool execution failed',
              tool: toolName,
            }
          }
          const modelResultContent = modelResult.success
            ? (modelResult.output ?? null)
            : {
                error: true,
                message: modelResult.error || 'Tool execution failed',
                tool: toolName,
              }

          toolCalls.push({
            name: toolName,
            arguments: toolParams,
            startTime: new Date(startTime).toISOString(),
            endTime: new Date(endTime).toISOString(),
            duration,
            result: resultContent,
            success: result.success,
          })

          const toolResultBlock: ToolResultBlock = {
            toolUseId,
            content: [{ text: JSON.stringify(modelResultContent) }],
            ...(supportsToolResultStatus(bedrockModelId)
              ? { status: modelResult.success ? 'success' : 'error' }
              : {}),
          }
          toolResultContent.push({ toolResult: toolResultBlock })
        }

        if (toolResultContent.length > 0) {
          currentMessages.push({
            role: 'user' as ConversationRole,
            content: toolResultContent,
          })
        }

        const thisToolsTime = Date.now() - toolsStartTime
        toolsTime += thisToolsTime

        let nextToolChoice = toolChoice
        if (typeof originalToolChoice === 'object' && hasUsedForcedTool && forcedTools.length > 0) {
          const remainingTools = forcedTools.filter((tool) => !usedForcedTools.includes(tool))

          if (remainingTools.length > 0) {
            nextToolChoice = { tool: { name: remainingTools[0] } }
            logger.info(`Forcing next tool: ${remainingTools[0]}`)
          } else {
            nextToolChoice = { auto: {} }
            logger.info('All forced tools have been used, switching to auto')
          }
        } else if (hasUsedForcedTool && typeof originalToolChoice === 'object') {
          nextToolChoice = { auto: {} }
          logger.info('Switching to auto tool choice after forced tool was used')
        }

        const nextModelStartTime = Date.now()

        const nextCommand = new ConverseCommand(
          await prepareConversationGeneration(request, 'bedrock', {
            modelId: bedrockModelId,
            messages: currentMessages,
            system: systemPromptWithSchema.length > 0 ? systemPromptWithSchema : undefined,
            inferenceConfig,
            ...(additionalModelRequestFields ? { additionalModelRequestFields } : {}),
            toolConfig: requestTools?.length
              ? { tools: requestTools, toolChoice: nextToolChoice }
              : undefined,
          })
        )

        currentResponse = await client.send(
          nextCommand,
          request.abortSignal ? { abortSignal: request.abortSignal } : undefined
        )

        await captureConversationResponse(currentResponse, currentMessages)

        const nextToolUseContentBlocks = (currentResponse.output?.message?.content || []).filter(
          (block): block is ContentBlock & { toolUse: ToolUseBlock } => 'toolUse' in block
        )
        const nextToolUseBlocks = nextToolUseContentBlocks.map((block) => ({
          name: block.toolUse.name || '',
        }))

        const nextCheckResult = checkForForcedToolUsage(
          nextToolUseBlocks,
          nextToolChoice,
          forcedTools,
          usedForcedTools
        )
        if (nextCheckResult) {
          hasUsedForcedTool = nextCheckResult.hasUsedForcedTool
          usedForcedTools = nextCheckResult.usedForcedTools
        }

        const nextModelEndTime = Date.now()
        const thisModelTime = nextModelEndTime - nextModelStartTime

        timeSegments.push({
          type: 'model',
          name: request.model,
          startTime: nextModelStartTime,
          endTime: nextModelEndTime,
          duration: thisModelTime,
        })

        enrichLastModelSegmentFromBedrockResponse(timeSegments, currentResponse, {
          model: request.model,
        })

        modelTime += thisModelTime

        addBedrockUsage(usage, currentResponse.usage)

        iterationCount++
      }

      if (structuredOutputTool && request.tools?.length) {
        logger.info('Making final call with forced structured_output tool')

        const structuredOutputStartTime = Date.now()

        const structuredOutputCommand = new ConverseCommand(
          await prepareConversationGeneration(request, 'bedrock', {
            modelId: bedrockModelId,
            messages: currentMessages,
            system: systemPromptWithSchema.length > 0 ? systemPromptWithSchema : undefined,
            inferenceConfig,
            ...(additionalModelRequestFields ? { additionalModelRequestFields } : {}),
            toolConfig: {
              tools: [structuredOutputTool],
              toolChoice: { tool: { name: structuredOutputToolName } },
            },
          })
        )

        const structuredResponse = await client.send(
          structuredOutputCommand,
          request.abortSignal ? { abortSignal: request.abortSignal } : undefined
        )
        await captureConversationResponse(structuredResponse, currentMessages)
        const structuredOutputEndTime = Date.now()

        timeSegments.push({
          type: 'model',
          name: 'Structured output extraction',
          startTime: structuredOutputStartTime,
          endTime: structuredOutputEndTime,
          duration: structuredOutputEndTime - structuredOutputStartTime,
        })

        enrichLastModelSegmentFromBedrockResponse(timeSegments, structuredResponse, {
          model: request.model,
        })

        modelTime += structuredOutputEndTime - structuredOutputStartTime

        const structuredOutputCall = structuredResponse.output?.message?.content?.find(
          (block): block is ContentBlock & { toolUse: ToolUseBlock } =>
            'toolUse' in block && block.toolUse?.name === structuredOutputToolName
        )

        if (structuredOutputCall) {
          content = JSON.stringify(structuredOutputCall.toolUse.input, null, 2)
          logger.info('Extracted structured output from forced tool call')
        } else {
          logger.warn('Structured output tool was forced but no tool call found in response')
        }

        addBedrockUsage(usage, structuredResponse.usage)
      }

      const providerEndTime = Date.now()
      const providerEndTimeISO = new Date(providerEndTime).toISOString()
      const totalDuration = providerEndTime - providerStartTime
      const tokens = buildBedrockUsageTokens(usage)
      const cost = buildBedrockUsageCost(usage)

      if (request.stream && !liveToolLoopSupported) {
        logger.info('Projecting settled Bedrock response after tool processing')
        const toolCost = sumToolCosts(toolResults)
        const streamingResult = createStreamingExecution({
          model: request.model,
          providerStartTime,
          providerStartTimeISO,
          timing: {
            kind: 'accumulated',
            modelTime,
            toolsTime,
            firstResponseTime,
            iterations: timeSegments.filter((segment) => segment.type === 'model').length,
            timeSegments,
          },
          initialTokens: tokens,
          initialCost: {
            input: cost.input,
            output: cost.output,
            toolCost: toolCost || undefined,
            total: cost.total + toolCost,
          },
          toolCalls:
            toolCalls.length > 0 ? { list: toolCalls, count: toolCalls.length } : undefined,
          isStreaming: true,
          streamFormat: 'agent-events-v1',
          createStream: ({ output, finalizeTiming }) => {
            output.content = content
            finalizeTiming()
            return createSettledAgentEventStream(content)
          },
        })

        return streamingResult
      }

      return {
        content,
        model: request.model,
        tokens,
        cost: {
          input: cost.input,
          output: cost.output,
          total: cost.total,
          pricing: cost.pricing,
        },
        toolCalls:
          toolCalls.length > 0
            ? toolCalls.map((tc) => ({
                name: tc.name,
                arguments: tc.arguments as Record<string, any>,
                startTime: tc.startTime,
                endTime: tc.endTime,
                duration: tc.duration,
                result: tc.result,
              }))
            : undefined,
        toolResults: toolResults.length > 0 ? toolResults : undefined,
        timing: {
          startTime: providerStartTimeISO,
          endTime: providerEndTimeISO,
          duration: totalDuration,
          modelTime,
          toolsTime,
          firstResponseTime,
          iterations: timeSegments.filter((segment) => segment.type === 'model').length,
          timeSegments,
        },
      }
    } catch (error) {
      const providerEndTime = Date.now()
      const providerEndTimeISO = new Date(providerEndTime).toISOString()
      const totalDuration = providerEndTime - providerStartTime

      logger[providerFailureLogLevel(error, request.abortSignal)]('Error in Bedrock request:', {
        error,
        duration: totalDuration,
      })

      if (
        isAbortError(error) ||
        request.abortSignal?.aborted ||
        isConversationContextError(error)
      ) {
        throw error
      }

      throw new ProviderError(
        toError(error).message,
        {
          startTime: providerStartTimeISO,
          endTime: providerEndTimeISO,
          duration: totalDuration,
        },
        { cause: error }
      )
    }
  },
}
