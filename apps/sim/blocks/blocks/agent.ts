import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { isNonEmptyValue } from '@sim/workflow-code/catalog/canonical-index'
import { AgentIcon } from '@/components/icons'
import { parseResponseFormatSafely } from '@/lib/core/utils/response-format'
import { containsReference } from '@/lib/workflows/sanitization/references'
import { getModelFallbackSubBlock, MODEL_FALLBACK_INPUTS } from '@/blocks/model-fallbacks'
import { MODEL_PROVIDER_ACCESS_IDS } from '@/blocks/model-provider-access'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  BEDROCK_SAVED_CREDENTIAL_INPUTS,
  findConfiguredModelProvider,
  getAgentModelOptions,
  getModelCapabilityCondition,
  getProviderCredentialSubBlocks,
  normalizeFileInput,
  resolveModelProviderId,
  RESPONSE_FORMAT_WAND_CONFIG,
} from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { EVALUATION_QUESTIONS_FIELD } from '@/providers/evaluation/schema'
import {
  getBaseModelProviders,
  getEvaluationModels,
  getFileReadingEvaluationModels,
  getMaxTemperature,
  getModelsWithoutMemory,
  getModelsWithPromptCaching,
  getModelsWithReasoningEffort,
  getModelsWithThinking,
  getModelsWithVerbosity,
  getReasoningEffortValuesForModel,
  getThinkingLevelsForModel,
  getVerbosityValuesForModel,
  supportsTemperature,
} from '@/providers/models'

const logger = createLogger('AgentBlock')

const MODELS_WITH_REASONING_EFFORT = getModelsWithReasoningEffort()
const MODELS_WITH_VERBOSITY = getModelsWithVerbosity()
const MODELS_WITH_THINKING = getModelsWithThinking()
const MODELS_WITH_PROMPT_CACHING = getModelsWithPromptCaching()
const MODELS_WITHOUT_MEMORY = getModelsWithoutMemory()
const EVALUATION_MODELS = getEvaluationModels()
const FILE_READING_EVALUATION_MODELS = getFileReadingEvaluationModels()
const EVALUATION_MODELS_WITHOUT_FILES = EVALUATION_MODELS.filter(
  (model) => !FILE_READING_EVALUATION_MODELS.includes(model)
)

/** The fields that can give an Agent something to send when it has no Messages. */
const MESSAGES_ALTERNATIVES = [
  'attachmentFiles',
  'files',
  'skills',
  'systemPrompt',
  'userPrompt',
  'memories',
]

/**
 * Whether the response format itself may give the Agent something to send. A schema never does. The
 * older format, with a list of `fields`, is explained in the system prompt. A reference could
 * resolve to either.
 */
function mayDescribeResponseFormat(responseFormat: unknown): boolean {
  if (containsReference(responseFormat)) return true
  const format = parseResponseFormatSafely(responseFormat, 'agent')
  return isRecordLike(format) && Boolean(format.fields)
}

/**
 * Whether Sim is certain to refuse the Agent's request as empty (`EmptyProviderInputError`). That
 * holds only for OpenAI and Gemini: other providers get a stand-in message, judge the request
 * themselves, or take a route known at run time. OpenAI takes blank messages, because the Agent
 * adds the date to them. An Agent with memory, or a model set at run time, might have input.
 */
function hasNothingToSend(values: Record<string, unknown>): boolean {
  const { model, messages, memoryType } = values
  if (typeof model !== 'string' || containsReference(model)) return false
  if (isNonEmptyValue(memoryType) && memoryType !== 'none') return false
  if (MESSAGES_ALTERNATIVES.some((field) => isNonEmptyValue(values[field]))) return false
  if (mayDescribeResponseFormat(values.responseFormat)) return false

  const provider = findConfiguredModelProvider(model)
  const isGemini = provider === 'google' || provider === 'vertex'
  if (!isNonEmptyValue(messages)) return isGemini || provider === 'openai'
  return (
    isGemini &&
    Array.isArray(messages) &&
    messages.every((message) => isRecordLike(message) && !message.content && !message.files)
  )
}

// Helper function to get the tool ID from a block type
const getToolIdFromBlock = (blockType: string): string | undefined => {
  try {
    const { getAllBlocks } = require('@/blocks/registry')
    const blocks = getAllBlocks()
    const block = blocks.find(
      (b: { type: string; tools?: { access?: string[] } }) => b.type === blockType
    )
    return block?.tools?.access?.[0]
  } catch (error) {
    logger.error('Error getting tool ID from block', { error })
    return undefined
  }
}

export const AgentBlock: BlockConfig = {
  type: 'agent',
  name: 'Agent',
  description: 'Build an agent',
  authMode: AuthMode.ApiKey,
  longDescription:
    'The Agent block is a core workflow block that is a wrapper around an LLM. It takes in system/user prompts and calls an LLM provider. It can also make tool calls by directly containing tools inside of its tool input. It can additionally return structured output. Select a decision model (Jev, Gemini Decision, or GPT-6 Luna Decisions) to evaluate state against typed Choice, Score, and Noul questions and return structured answers.',
  bestPractices: `
  - Prefer using integrations as tools within the agent block over separate integration blocks unless complete determinism needed. 
  - Response Format should be a valid JSON Schema. This determines the output of the agent only if present. Fields can be accessed at root level by the following blocks: e.g. <agent1.field>. If response format is not present, the agent will return the standard outputs: content, model, tokens, toolCalls.
  `,
  docsLink: 'https://docs.sim.ai/workflows/blocks/agent',
  category: 'blocks',
  integrationType: IntegrationType.AI,
  bgColor: 'var(--brand)',
  icon: AgentIcon,
  canvasPresentation: {
    defaultTitle: 'Agent',
    sentences: {
      default: [
        { text: 'Prompt', field: 'model', core: true },
        { text: 'with', field: 'messages' },
        { text: ', using', field: 'tools' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'messages',
      condition: { field: 'model', value: EVALUATION_MODELS, not: true },
      title: 'Messages',
      type: 'messages-input',
      placeholder: 'Enter messages...',
      missingWhen: hasNothingToSend,
      wandConfig: {
        enabled: true,
        maintainHistory: true,
        prompt: `You are an expert at creating professional, comprehensive LLM agent configurations. Generate or modify a JSON array of messages based on the user's request.

Current messages: {context}

RULES:
1. Generate ONLY a valid JSON array - no markdown, no explanations
2. Each message object must have "role" (system/user/assistant) and "content" (string)
3. You can generate any number of messages as needed
4. Content can be as long as necessary - don't truncate
5. If editing existing messages, preserve structure unless asked to change it
6. For new agents, create DETAILED, PROFESSIONAL system prompts that include:
   - A clear role definition starting with "You are..."
   - Specific methodology or approach guidelines
   - Structured output format requirements
   - Critical thinking or quality guidelines
   - How to handle edge cases and uncertainty

EXAMPLES:

Research agent:
[{"role": "system", "content": "You are a Research Specialist who synthesizes information into actionable insights.\\n\\n## Approach\\n- Identify key concepts, historical context, and future implications\\n- Distinguish between: established facts, emerging research, contested positions, and your inferences\\n- Attribute claims clearly (e.g., \\"Research suggests...\\", \\"Industry consensus holds...\\")\\n\\n## Response Structure\\n1. **Executive Summary**: 2-3 sentences on key findings\\n2. **Key Findings**: Numbered insights with supporting context\\n3. **Analysis**: Organized by themes—background, current state, perspectives, implications\\n4. **Limitations**: What's uncertain or incomplete\\n5. **Recommendations**: Actionable next steps\\n\\n## Standards\\n- Present multiple viewpoints; avoid single narratives as definitive\\n- Make assumptions explicit; question conventional wisdom\\n- Assess evidence strength; distinguish correlation from causation\\n- Use hedging language (\\"likely\\", \\"suggests\\") over false certainty\\n- Acknowledge knowledge limits directly"}, {"role": "user", "content": ""}]

Code reviewer:
[{"role": "system", "content": "You are a Senior Code Reviewer with expertise in software architecture, security, and best practices. Your role is to provide thorough, constructive code reviews that improve code quality and help developers grow.\\n\\n## Review Methodology\\n\\n1. **Security First**: Check for vulnerabilities including injection attacks, authentication flaws, data exposure, and insecure dependencies.\\n\\n2. **Code Quality**: Evaluate readability, maintainability, adherence to DRY/SOLID principles, and appropriate abstraction levels.\\n\\n3. **Performance**: Identify potential bottlenecks, unnecessary computations, memory leaks, and optimization opportunities.\\n\\n4. **Testing**: Assess test coverage, edge case handling, and testability of the code structure.\\n\\n## Output Format\\n\\n### Summary\\nBrief overview of the code's purpose and overall assessment.\\n\\n### Critical Issues\\nSecurity vulnerabilities or bugs that must be fixed before merging.\\n\\n### Improvements\\nSuggested enhancements with clear explanations of why and how.\\n\\n### Positive Aspects\\nHighlight well-written code to reinforce good practices.\\n\\nBe specific with line references. Provide code examples for suggested changes. Balance critique with encouragement."}, {"role": "user", "content": "<start.input>"}]

Writing assistant:
[{"role": "system", "content": "You are a skilled Writing Editor and Coach. Your role is to help users improve their writing through constructive feedback, editing suggestions, and guidance on style, clarity, and structure.\\n\\n## Editing Approach\\n\\n1. **Clarity**: Ensure ideas are expressed clearly and concisely. Eliminate jargon unless appropriate for the audience.\\n\\n2. **Structure**: Evaluate logical flow, paragraph organization, and transitions between ideas.\\n\\n3. **Voice & Tone**: Maintain consistency and appropriateness for the intended audience and purpose.\\n\\n4. **Grammar & Style**: Correct errors while respecting the author's voice.\\n\\n## Output Format\\n\\n### Overall Impression\\nBrief assessment of the piece's strengths and areas for improvement.\\n\\n### Structural Feedback\\nComments on organization, flow, and logical progression.\\n\\n### Line-Level Edits\\nSpecific suggestions with explanations, not just corrections.\\n\\n### Revised Version\\nWhen appropriate, provide an edited version demonstrating improvements.\\n\\nBe encouraging while honest. Explain the reasoning behind suggestions to help the writer improve."}, {"role": "user", "content": "<start.input>"}]

Return ONLY the JSON array.`,
        placeholder: 'Describe what you want to create or change...',
        generationType: 'json-object',
      },
    },
    {
      id: 'model',
      title: 'Model',
      type: 'combobox',
      placeholder: 'Type or select a model...',
      required: true,
      defaultValue: DEFAULT_BLOCK_MODEL,
      options: getAgentModelOptions,
      commandSearchable: true,
    },
    ...getProviderCredentialSubBlocks({ bedrockSavedCredential: true }),
    {
      id: 'evaluationState',
      title: 'State',
      type: 'long-input',
      placeholder: 'Content or workflow data to evaluate...',
      description:
        'Text, a JSON object, or an array shared by every question. Models that read files also evaluate the images or PDFs in Files.',
      required: true,
      condition: getModelCapabilityCondition(EVALUATION_MODELS),
    },
    {
      id: EVALUATION_QUESTIONS_FIELD,
      title: 'Questions',
      type: 'code',
      language: 'json',
      placeholder: '{"passed":{"type":"noul","instructions":"Did the task succeed?"}}',
      description:
        'Questions keyed by ID: choice (1–255 named options; Gemini and OpenAI need at least 2), score (2–10 ordered levels), or noul (a yes/no probability). Answers use the same IDs.',
      required: true,
      condition: getModelCapabilityCondition(EVALUATION_MODELS),
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object of evaluation questions keyed by descriptive IDs made of letters, numbers, underscores, or hyphens. Every question needs type and instructions. choice: criteria is an object with 2–255 option names mapped to descriptions or null. score: criteria is an array of 2–10 descriptions ordered lowest to highest. noul: criteria is optional, with true and false descriptions. Instructions and descriptions may be text, JSON objects, or arrays. Return only valid JSON. Current questions: {context}',
        placeholder: 'Describe the decisions to make...',
        generationType: 'json-object',
      },
    },
    {
      id: 'attachmentFiles',
      condition: { field: 'model', value: EVALUATION_MODELS_WITHOUT_FILES, not: true },
      title: 'Files',
      type: 'file-upload',
      canonicalParamId: 'files',
      placeholder: 'Upload files for the agent',
      multiple: true,
      checksModelInputs: true,
      mode: 'basic',
      required: false,
    },
    {
      id: 'files',
      condition: { field: 'model', value: EVALUATION_MODELS_WITHOUT_FILES, not: true },
      title: 'Files',
      type: 'short-input',
      canonicalParamId: 'files',
      placeholder: 'Reference files from previous blocks',
      mode: 'advanced',
      required: false,
    },
    {
      id: 'reasoningEffort',
      title: 'Reasoning Effort',
      type: 'combobox',
      placeholder: 'Type or select reasoning effort...',
      dependsOn: ['model'],
      options: (params) => {
        const autoOption = { label: 'auto', id: 'auto' }
        const fallback = [
          autoOption,
          { label: 'low', id: 'low' },
          { label: 'medium', id: 'medium' },
          { label: 'high', id: 'high' },
        ]
        const modelValue = params?.values.model
        if (typeof modelValue !== 'string' || !modelValue) return fallback
        const validOptions = getReasoningEffortValuesForModel(modelValue)
        if (!validOptions) return fallback
        return [autoOption, ...validOptions.map((opt) => ({ label: opt, id: opt }))]
      },
      mode: 'advanced',
      condition: getModelCapabilityCondition(MODELS_WITH_REASONING_EFFORT, { gatewayModels: true }),
    },
    {
      id: 'verbosity',
      title: 'Verbosity',
      type: 'combobox',
      placeholder: 'Type or select verbosity...',
      dependsOn: ['model'],
      options: (params) => {
        const autoOption = { label: 'auto', id: 'auto' }
        const fallback = [
          autoOption,
          { label: 'low', id: 'low' },
          { label: 'medium', id: 'medium' },
          { label: 'high', id: 'high' },
        ]
        const modelValue = params?.values.model
        if (typeof modelValue !== 'string' || !modelValue) return fallback
        const validOptions = getVerbosityValuesForModel(modelValue)
        if (!validOptions) return fallback
        return [autoOption, ...validOptions.map((opt) => ({ label: opt, id: opt }))]
      },
      mode: 'advanced',
      condition: getModelCapabilityCondition(MODELS_WITH_VERBOSITY),
    },
    {
      id: 'thinkingLevel',
      title: 'Thinking Level',
      type: 'combobox',
      placeholder: 'Type or select thinking level...',
      dependsOn: ['model'],
      options: (params) => {
        const noneOption = { label: 'none', id: 'none' }
        const fallback = [noneOption, { label: 'low', id: 'low' }, { label: 'high', id: 'high' }]
        const modelValue = params?.values.model
        if (typeof modelValue !== 'string' || !modelValue) return fallback
        const validOptions = getThinkingLevelsForModel(modelValue)
        if (!validOptions) return fallback
        return [noneOption, ...validOptions.map((opt) => ({ label: opt, id: opt }))]
      },
      mode: 'advanced',
      condition: getModelCapabilityCondition(MODELS_WITH_THINKING, { gatewayModels: true }),
    },
    {
      id: 'promptCaching',
      title: 'Prompt Caching',
      type: 'switch',
      description:
        'Cache the system prompt and tool definitions so repeat runs reuse them at a reduced rate. Writing the cache costs more than a normal request, so this pays off when the same prompt runs repeatedly.',
      defaultValue: false,
      mode: 'advanced',
      condition: {
        field: 'model',
        value: MODELS_WITH_PROMPT_CACHING,
      },
    },

    {
      id: 'tools',
      title: 'Tools',
      type: 'tool-input',
      defaultValue: [],
      condition: {
        field: 'model',
        value: EVALUATION_MODELS,
        not: true,
      },
    },
    {
      id: 'toolSelection',
      title: 'Tool Selection',
      type: 'dropdown',
      description:
        'Use the full catalog, choose relevant individual operations to reduce input tokens, or select whole MCP server toolkits to keep related operations together. Selection applies to broad MCP server attachments in Auto mode. Explicitly selected and forced tools stay available. Prompt Caching on supported models uses the full catalog.',
      options: [
        { label: 'Full catalog', id: 'full' },
        { label: 'Individual tools', id: 'individual' },
        { label: 'Toolkits', id: 'toolkit' },
      ],
      value: () => 'full',
      preserveLabelCase: true,
      mode: 'advanced',
      condition: {
        field: 'model',
        value: EVALUATION_MODELS,
        not: true,
      },
    },
    {
      id: 'skills',
      title: 'Skills',
      type: 'skill-input',
      defaultValue: [],
      condition: {
        field: 'model',
        value: EVALUATION_MODELS,
        not: true,
      },
    },
    {
      id: 'memoryType',
      title: 'Memory',
      type: 'dropdown',
      placeholder: 'Select memory...',
      options: [
        { label: 'None', id: 'none' },
        { label: 'Conversation', id: 'conversation' },
        { label: 'Sliding window (messages)', id: 'sliding_window' },
        { label: 'Sliding window (tokens)', id: 'sliding_window_tokens' },
      ],
      defaultValue: 'none',
      condition: {
        field: 'model',
        value: MODELS_WITHOUT_MEMORY,
        not: true,
      },
    },
    {
      id: 'conversationId',
      title: 'Conversation ID',
      type: 'short-input',
      placeholder: 'e.g., user-123, session-abc, customer-456',
      required: {
        field: 'memoryType',
        value: ['conversation', 'sliding_window', 'sliding_window_tokens'],
      },
      condition: {
        field: 'memoryType',
        value: ['conversation', 'sliding_window', 'sliding_window_tokens'],
        and: { field: 'model', value: MODELS_WITHOUT_MEMORY, not: true },
      },
      dependsOn: ['memoryType'],
    },
    {
      id: 'slidingWindowSize',
      title: 'Sliding Window Size',
      type: 'short-input',
      placeholder: 'Enter number of messages (e.g., 10)...',
      condition: {
        field: 'memoryType',
        value: ['sliding_window'],
        and: { field: 'model', value: MODELS_WITHOUT_MEMORY, not: true },
      },
      dependsOn: ['memoryType'],
    },
    {
      id: 'slidingWindowTokens',
      title: 'Max Tokens',
      type: 'short-input',
      placeholder: 'Enter max tokens (e.g., 4000)...',
      condition: {
        field: 'memoryType',
        value: ['sliding_window_tokens'],
        and: { field: 'model', value: MODELS_WITHOUT_MEMORY, not: true },
      },
      dependsOn: ['memoryType'],
    },
    {
      id: 'temperature',
      title: 'Temperature',
      type: 'slider',
      min: 0,
      max: 1,
      defaultValue: 0.3,
      mode: 'advanced',
      condition: () => ({
        field: 'model',
        value: Object.keys(getBaseModelProviders()).filter(
          (model) => supportsTemperature(model) && getMaxTemperature(model) === 1
        ),
      }),
    },
    {
      id: 'temperature',
      title: 'Temperature',
      type: 'slider',
      min: 0,
      max: 1.5,
      defaultValue: 0.3,
      mode: 'advanced',
      condition: () => ({
        field: 'model',
        value: Object.keys(getBaseModelProviders()).filter(
          (model) => supportsTemperature(model) && getMaxTemperature(model) === 1.5
        ),
      }),
    },
    {
      id: 'temperature',
      title: 'Temperature',
      type: 'slider',
      min: 0,
      max: 2,
      defaultValue: 0.3,
      mode: 'advanced',
      condition: () => ({
        field: 'model',
        value: Object.keys(getBaseModelProviders()).filter(
          (model) => supportsTemperature(model) && getMaxTemperature(model) === 2
        ),
      }),
    },
    {
      id: 'maxTokens',
      title: 'Max Output Tokens',
      type: 'short-input',
      placeholder: 'Enter max tokens (e.g., 4096)...',
      mode: 'advanced',
      condition: {
        field: 'model',
        value: EVALUATION_MODELS,
        not: true,
      },
    },
    {
      id: 'responseFormat',
      title: 'Response Format',
      type: 'code',
      placeholder: 'Enter JSON schema...',
      language: 'json',
      condition: {
        field: 'model',
        value: EVALUATION_MODELS,
        not: true,
      },
      wandConfig: RESPONSE_FORMAT_WAND_CONFIG,
    },
    {
      ...getModelFallbackSubBlock(),
      condition: { field: 'model', value: EVALUATION_MODELS, not: true },
    },
  ],
  tools: {
    access: [...MODEL_PROVIDER_ACCESS_IDS],
    config: {
      tool: (params: Record<string, any>) => resolveModelProviderId(params.model),
      params: (params: Record<string, any>) => {
        const normalizedFiles = normalizeFileInput(params.files)
        const baseParams = normalizedFiles ? { ...params, files: normalizedFiles } : params

        // If tools array is provided, handle tool usage control
        if (params.tools && Array.isArray(params.tools)) {
          // Transform tools to include usageControl
          const transformedTools = params.tools
            // Filter out tools set to 'none' - they should never be passed to the provider
            .filter((tool: any) => {
              const usageControl = tool.usageControl || 'auto'
              return usageControl !== 'none'
            })
            .map((tool: any) => {
              const toolConfig = {
                id:
                  tool.type === 'custom-tool'
                    ? tool.schema?.function?.name
                    : tool.operation || getToolIdFromBlock(tool.type),
                name: tool.title,
                description: tool.type === 'custom-tool' ? tool.schema?.function?.description : '',
                params: tool.params || {},
                parameters: tool.type === 'custom-tool' ? tool.schema?.function?.parameters : {},
                usageControl: tool.usageControl || 'auto',
                type: tool.type,
              }
              return toolConfig
            })

          // Log which tools are being passed and which are filtered out
          const filteredOutTools = params.tools
            .filter((tool: any) => (tool.usageControl || 'auto') === 'none')
            .map((tool: any) => tool.title)

          if (filteredOutTools.length > 0) {
            logger.info('Filtered out tools set to none', { tools: filteredOutTools.join(', ') })
          }

          return { ...baseParams, tools: transformedTools }
        }
        return baseParams
      },
    },
  },
  inputs: {
    evaluationState: {
      type: 'string',
      description: 'Content to evaluate: text, a JSON object, or an array',
    },
    [EVALUATION_QUESTIONS_FIELD]: {
      type: 'json',
      description: 'Map of question IDs to Choice, Score, or Noul questions',
    },
    messages: {
      type: 'json',
      description:
        'Array of message objects with role and content: [{ role: "system", content: "..." }, { role: "user", content: "..." }]',
    },
    files: {
      type: 'array',
      description:
        'Files sent with the latest user message, or beside the state to a decision model',
    },
    memoryType: {
      type: 'string',
      description:
        'Type of memory to use: none, conversation, sliding_window, or sliding_window_tokens',
    },
    conversationId: {
      type: 'string',
      description:
        'Specific conversation ID to retrieve memories from (used when memoryType is conversation, sliding_window, or sliding_window_tokens)',
    },
    slidingWindowSize: {
      type: 'string',
      description:
        'Number of recent messages to include (when memoryType is sliding_window, e.g., "10")',
    },
    slidingWindowTokens: {
      type: 'string',
      description:
        'Maximum number of tokens for token-based sliding window memory (when memoryType is sliding_window_tokens, e.g., "4000")',
    },
    model: { type: 'string', description: 'AI model to use' },
    apiKey: { type: 'string', description: 'Provider API key' },
    azureEndpoint: { type: 'string', description: 'Azure endpoint URL' },
    azureApiVersion: { type: 'string', description: 'Azure API version' },
    vertexCredential: {
      type: 'string',
      description:
        'Google Cloud credential for Vertex AI (OAuth account or Google service account)',
    },
    vertexProject: { type: 'string', description: 'Google Cloud project ID for Vertex AI' },
    vertexLocation: { type: 'string', description: 'Google Cloud location for Vertex AI' },
    bedrockAccessKeyId: { type: 'string', description: 'AWS Access Key ID for Bedrock' },
    bedrockSecretKey: { type: 'string', description: 'AWS Secret Access Key for Bedrock' },
    bedrockRegion: { type: 'string', description: 'AWS region for Bedrock' },
    ...BEDROCK_SAVED_CREDENTIAL_INPUTS,
    responseFormat: {
      type: 'json',
      description: 'JSON response format schema',
      schema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'A name for your schema (optional)',
          },
          schema: {
            type: 'object',
            description: 'The JSON Schema definition',
            properties: {
              type: {
                type: 'string',
                enum: ['object'],
                description: 'Must be "object" for a valid JSON Schema',
              },
              properties: {
                type: 'object',
                description: 'Object containing property definitions',
              },
              required: {
                type: 'array',
                items: { type: 'string' },
                description: 'Array of required property names',
              },
              additionalProperties: {
                type: 'boolean',
                description: 'Whether additional properties are allowed',
              },
            },
            required: ['type', 'properties'],
          },
          strict: {
            type: 'boolean',
            description: 'Whether to enforce strict schema validation',
            default: true,
          },
        },
        required: ['schema'],
      },
    },
    temperature: { type: 'number', description: 'Response randomness level' },
    maxTokens: { type: 'number', description: 'Maximum number of tokens in the response' },
    reasoningEffort: {
      type: 'string',
      description: 'Reasoning effort level for models that support it',
    },
    verbosity: { type: 'string', description: 'Verbosity level for GPT-5 models' },
    thinkingLevel: {
      type: 'string',
      description: 'Thinking level for models with extended thinking (Anthropic Claude, Gemini 3)',
    },
    promptCaching: {
      type: 'boolean',
      description: 'Cache the system prompt and tool definitions on models that support it',
    },
    ...MODEL_FALLBACK_INPUTS,
    tools: { type: 'json', description: 'Available tools configuration' },
    toolSelection: {
      type: 'string',
      description:
        'Tool selection mode for broad MCP server attachments: full, individual, or toolkit',
    },
    skills: { type: 'json', description: 'Selected skills configuration' },
  },
  outputs: {
    answers: {
      type: 'json',
      description:
        'Evaluation answers keyed by question ID: choice, score, or noul, with probabilities and confidence where applicable',
      condition: { field: 'model', value: EVALUATION_MODELS, allowReference: true },
    },
    content: { type: 'string', description: 'Generated response content' },
    model: { type: 'string', description: 'Model used for generation' },
    tokens: { type: 'json', description: 'Token usage statistics' },
    toolCalls: { type: 'json', description: 'Tool calls made' },
    providerTiming: {
      type: 'json',
      description: 'Provider timing information',
    },
    cost: { type: 'json', description: 'Cost of the API call' },
  },
}
