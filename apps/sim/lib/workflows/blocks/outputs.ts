import { createLogger } from '@sim/logger'
import { isRecordLike, toRecordOrNull } from '@sim/utils/object'
import type { CanonicalModeOverrides } from '@sim/workflow-code/catalog/canonical-index'
import {
  extractFieldsFromSchema,
  parseResponseFormatSafely,
} from '@/lib/core/utils/response-format'
import {
  MCP_STRUCTURED_CONTENT_OUTPUT,
  MCP_TOOL_OUTPUT_SCHEMA_SUBBLOCK,
  type McpToolOutputShape,
  parseMcpToolOutputSnapshot,
} from '@/lib/mcp/output-schema'
import { resolveMcpBlockConfig } from '@/lib/mcp/workflow-config'
import { getEvaluationAnswerOutput } from '@/lib/workflows/blocks/evaluation-outputs'
import { UNIFIED_START_OUTPUTS } from '@/lib/workflows/blocks/start-outputs'
import { hasPassRule, isAskedAsPassFail, metricOutputKey } from '@/lib/workflows/evaluator-metrics'
import { normalizeInputFormatValue } from '@/lib/workflows/input-format'
import { containsReference } from '@/lib/workflows/sanitization/references'
import { classifyStartBlockType, StartBlockPath } from '@/lib/workflows/triggers/triggers'
import { TRIGGER_TYPES } from '@/lib/workflows/triggers/types'
import {
  type InputFormatField,
  START_BLOCK_RESERVED_FIELDS,
  USER_FILE_ACCESSIBLE_PROPERTIES,
  USER_FILE_PROPERTY_TYPES,
} from '@/lib/workflows/types'
import { getBlock } from '@/blocks'
import {
  type BlockConfig,
  isHiddenFromDisplay,
  type OutputCondition,
  type OutputFieldDefinition,
  type PrimitiveValueType,
} from '@/blocks/types'
import { isHumanInTheLoopBlock } from '@/executor/constants'
import { isEvaluationModel } from '@/providers/models'
import { getToolOutputsMetadata } from '@/tools/metadata-outputs'
import { getTrigger, isTriggerValid } from '@/triggers'

const logger = createLogger('BlockOutputs')

type OutputDefinition = Record<string, OutputFieldDefinition>

interface SubBlockWithValue {
  value?: unknown
}

interface EffectiveOutputOptions {
  triggerMode?: boolean
  preferToolOutputs?: boolean
  includeHidden?: boolean
  /** The block's saved canonical modes, which pick the active member of a basic/advanced pair. */
  canonicalModes?: CanonicalModeOverrides
}

type ConditionValue = string | number | boolean

/**
 * Checks if a value is a valid primitive for condition comparison.
 */
function isConditionPrimitive(value: unknown): value is ConditionValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/**
 * Evaluates an output condition against subBlock values.
 * Returns true if the condition is met and the output should be shown.
 */
function evaluateOutputCondition(
  condition: OutputCondition,
  subBlocks: Record<string, SubBlockWithValue> | undefined
): boolean {
  if (!subBlocks) return false

  const fieldValue = subBlocks[condition.field]?.value

  const deferred =
    condition.allowReference && typeof fieldValue === 'string' && containsReference(fieldValue)
  let matches: boolean
  if (deferred) {
    matches = true
  } else if (Array.isArray(condition.value)) {
    // For array conditions, check if fieldValue is a valid primitive and included
    matches = isConditionPrimitive(fieldValue) && condition.value.includes(fieldValue)
  } else {
    matches = fieldValue === condition.value
  }

  if (condition.not && !deferred) {
    matches = !matches
  }

  if (condition.and) {
    const andFieldValue = subBlocks[condition.and.field]?.value
    let andMatches: boolean

    if (Array.isArray(condition.and.value)) {
      const primitiveMatch =
        isConditionPrimitive(andFieldValue) && condition.and.value.includes(andFieldValue)
      const undefinedMatch = andFieldValue === undefined && condition.and.value.includes(undefined)
      const nullMatch = andFieldValue === null && condition.and.value.includes(null)
      andMatches = primitiveMatch || undefinedMatch || nullMatch
    } else {
      andMatches = andFieldValue === condition.and.value
    }

    if (condition.and.not) {
      andMatches = !andMatches
    }

    matches = matches && andMatches
  }

  return matches
}

/**
 * Filters outputs based on their conditions and hiddenFromDisplay flag.
 * Returns a new OutputDefinition with only the outputs that should be shown.
 */
function filterOutputsByCondition(
  outputs: OutputDefinition,
  subBlocks: Record<string, SubBlockWithValue> | undefined,
  includeHidden = false
): OutputDefinition {
  const filtered: OutputDefinition = {}

  for (const [key, value] of Object.entries(outputs)) {
    if (!includeHidden && isHiddenFromDisplay(value)) continue

    if (!value || typeof value !== 'object' || !('condition' in value)) {
      filtered[key] = value
      continue
    }

    const condition = value.condition as OutputCondition | undefined
    const passes = !condition || evaluateOutputCondition(condition, subBlocks)

    if (passes) {
      if (includeHidden) {
        const { condition: _, ...rest } = value
        filtered[key] = rest
      } else {
        const { condition: _, hiddenFromDisplay: __, ...rest } = value
        filtered[key] = rest
      }
    }
  }

  return filtered
}

const CHAT_OUTPUTS: OutputDefinition = {
  input: { type: 'string', description: 'User message' },
  conversationId: { type: 'string', description: 'Conversation ID' },
  files: { type: 'file[]', description: 'Uploaded files' },
}

const START_RUN_METADATA_OUTPUT: OutputFieldDefinition = {
  type: 'json',
  description: 'Trusted run metadata (server-injected)',
  properties: {
    subject: {
      type: 'json',
      description:
        'Authenticated caller subject, or null for actorless runs such as workspace API keys and schedules',
      properties: {
        kind: {
          type: 'string',
          description: 'Subject kind: sim_user, authenticated_email, or external_user',
        },
        userId: { type: 'string', description: 'Sim user ID for a sim_user subject' },
        email: {
          type: 'string',
          description: 'Email for a Sim user or email-authenticated chat subject',
        },
        provider: { type: 'string', description: 'Provider for an external_user subject' },
        tenantId: {
          type: 'string',
          description: 'Provider tenant ID for an external_user subject',
        },
        subjectId: { type: 'string', description: 'Provider user ID for an external_user subject' },
      },
    },
    workspaceId: {
      type: 'string',
      description: 'Workspace ID of the invoking run (for custom blocks, the invoking workspace)',
    },
    workflowId: {
      type: 'string',
      description: 'ID of the invoking workflow (for custom blocks, the invoking workflow)',
    },
    executionId: {
      type: 'string',
      description: 'Execution ID (child workflows share the parent execution ID)',
    },
    executionType: {
      type: 'string',
      description: 'How the run started: manual, api, chat, mcp, copilot, table, or workflow',
    },
    executionMode: { type: 'string', description: 'Execution mode: sync, stream, or async' },
    startTime: { type: 'string', description: 'ISO timestamp when the execution started' },
  },
}

function applyInputFormatFields(
  inputFormat: InputFormatField[],
  outputs: OutputDefinition
): OutputDefinition {
  for (const field of inputFormat) {
    const fieldName = field?.name?.trim()
    if (!fieldName) continue

    outputs[fieldName] = {
      type: (field?.type || 'any') as any,
      description: `Field from input format`,
    }
  }

  return outputs
}

function hasInputFormat(blockConfig: BlockConfig): boolean {
  return blockConfig.subBlocks?.some((sb) => sb.type === 'input-format') || false
}

function getTriggerId(
  subBlocks: Record<string, SubBlockWithValue> | undefined,
  blockConfig: BlockConfig
): string | undefined {
  const selectedTriggerIdValue = subBlocks?.selectedTriggerId?.value
  const triggerIdValue = subBlocks?.triggerId?.value

  return (
    (typeof selectedTriggerIdValue === 'string' && isTriggerValid(selectedTriggerIdValue)
      ? selectedTriggerIdValue
      : undefined) ||
    (typeof triggerIdValue === 'string' && isTriggerValid(triggerIdValue)
      ? triggerIdValue
      : undefined) ||
    blockConfig.triggers?.available?.[0]
  )
}

function getUnifiedStartOutputs(
  subBlocks: Record<string, SubBlockWithValue> | undefined
): OutputDefinition {
  const outputs = { ...UNIFIED_START_OUTPUTS }
  const normalizedInputFormat = normalizeInputFormatValue(subBlocks?.inputFormat?.value)
  const withFields = applyInputFormatFields(normalizedInputFormat, outputs)

  const runMetadataValue = subBlocks?.runMetadata?.value
  if (runMetadataValue === true || runMetadataValue === 'true') {
    withFields.metadata = START_RUN_METADATA_OUTPUT
  }

  return withFields
}

function getLegacyStarterOutputs(
  subBlocks: Record<string, SubBlockWithValue> | undefined
): OutputDefinition {
  const startWorkflowValue = subBlocks?.startWorkflow?.value

  if (startWorkflowValue === 'chat') {
    return { ...CHAT_OUTPUTS }
  }

  if (
    startWorkflowValue === 'api' ||
    startWorkflowValue === 'run' ||
    startWorkflowValue === 'manual'
  ) {
    const normalizedInputFormat = normalizeInputFormatValue(subBlocks?.inputFormat?.value)
    return applyInputFormatFields(normalizedInputFormat, {})
  }

  return {}
}

function shouldClearBaseOutputs(
  blockType: string,
  normalizedInputFormat: InputFormatField[]
): boolean {
  if (blockType === TRIGGER_TYPES.API || blockType === TRIGGER_TYPES.INPUT) {
    return true
  }

  if (blockType === TRIGGER_TYPES.GENERIC_WEBHOOK && normalizedInputFormat.length > 0) {
    return true
  }

  return false
}

function applyInputFormatToOutputs(
  blockType: string,
  blockConfig: BlockConfig,
  subBlocks: Record<string, SubBlockWithValue> | undefined,
  baseOutputs: OutputDefinition
): OutputDefinition {
  if (!hasInputFormat(blockConfig) || !subBlocks?.inputFormat?.value) {
    return baseOutputs
  }

  const normalizedInputFormat = normalizeInputFormatValue(subBlocks.inputFormat.value)

  if (!Array.isArray(subBlocks.inputFormat.value)) {
    if (blockType === TRIGGER_TYPES.API || blockType === TRIGGER_TYPES.INPUT) {
      return {}
    }
    return baseOutputs
  }

  const shouldClear = shouldClearBaseOutputs(blockType, normalizedInputFormat)
  const outputs = shouldClear ? {} : { ...baseOutputs }

  return applyInputFormatFields(normalizedInputFormat, outputs)
}

export function getBlockOutputs(
  blockType: string,
  subBlocks?: Record<string, SubBlockWithValue>,
  triggerMode?: boolean,
  options?: { includeHidden?: boolean }
): OutputDefinition {
  const includeHidden = options?.includeHidden ?? false
  const blockConfig = getBlock(blockType)
  if (!blockConfig) return {}

  if (triggerMode && blockConfig.triggers?.enabled) {
    const triggerId = getTriggerId(subBlocks, blockConfig)
    if (triggerId && isTriggerValid(triggerId)) {
      const trigger = getTrigger(triggerId)
      if (trigger.outputs) {
        // TriggerOutput is compatible with OutputFieldDefinition at runtime.
        // Conditions narrow outputs to the selected trigger configuration
        // (e.g. the Sim trigger only surfaces execution fields for
        // execution-backed event types).
        return filterOutputsByCondition(
          trigger.outputs as OutputDefinition,
          subBlocks,
          includeHidden
        )
      }
    }
  }

  const startPath = classifyStartBlockType(blockType)

  if (startPath === StartBlockPath.UNIFIED) {
    return getUnifiedStartOutputs(subBlocks)
  }

  if (isHumanInTheLoopBlock(blockType)) {
    // Start with block config outputs (respects hiddenFromDisplay via filterOutputsByCondition)
    const baseOutputs = filterOutputsByCondition(
      { ...(blockConfig.outputs || {}) } as OutputDefinition,
      subBlocks,
      includeHidden
    )

    // Add inputFormat fields (resume form fields)
    const normalizedInputFormat = normalizeInputFormatValue(subBlocks?.inputFormat?.value)

    for (const field of normalizedInputFormat) {
      const fieldName = field?.name?.trim()
      if (!fieldName) continue

      baseOutputs[fieldName] = {
        type: (field?.type || 'any') as any,
        description: field?.description || `Field from resume form`,
      }
    }

    return baseOutputs
  }

  if (startPath === StartBlockPath.LEGACY_STARTER) {
    return getLegacyStarterOutputs(subBlocks)
  }

  const baseOutputs = { ...(blockConfig.outputs || {}) }
  const filteredOutputs = filterOutputsByCondition(baseOutputs, subBlocks, includeHidden)
  return applyInputFormatToOutputs(blockType, blockConfig, subBlocks, filteredOutputs)
}

export function getResponseFormatOutputs(
  subBlocks?: Record<string, SubBlockWithValue>,
  blockId = 'block'
): OutputDefinition | undefined {
  const responseFormatValue = subBlocks?.responseFormat?.value
  if (!responseFormatValue) return undefined

  const parsed = parseResponseFormatSafely(responseFormatValue, blockId)
  if (!parsed) return undefined

  const fields = extractFieldsFromSchema(parsed)
  if (fields.length === 0) return undefined

  const outputs: OutputDefinition = {}
  for (const field of fields) {
    outputs[field.name] = {
      type: (field.type || 'any') as any,
      description: field.description || `Field from Agent: ${field.name}`,
    }
  }

  return outputs
}

/**
 * The Evaluator's per-metric outputs: `<evaluator.NAME>` (a label's text, otherwise a number) and
 * `results.NAME`, listing only the fields the chosen model can fill.
 */
function getEvaluatorMetricOutputs(
  subBlocks?: Record<string, SubBlockWithValue>
): OutputDefinition | undefined {
  const metricsValue = subBlocks?.metrics?.value
  if (!Array.isArray(metricsValue)) return undefined
  const metrics = metricsValue.filter(
    (
      metric
    ): metric is { name: string; type?: unknown; minScore?: unknown; passLabels?: unknown } =>
      isRecordLike(metric) && typeof metric.name === 'string' && metric.name !== ''
  )
  if (metrics.length === 0) return undefined

  const model = subBlocks?.model?.value
  const modelIsReference = typeof model === 'string' && containsReference(model)
  const isDecision = typeof model === 'string' && isEvaluationModel(model)
  const withDecisionFields = isDecision || modelIsReference
  const withReason = !isDecision && subBlocks?.reasons?.value === true

  const resultFields = (
    metric: (typeof metrics)[number]
  ): Record<string, OutputFieldDefinition> => {
    const isLabel = metric.type === 'label'
    return {
      ...(isLabel ? { label: { type: 'string' } } : { score: { type: 'number' } }),
      ...(hasPassRule(metric) && { passed: { type: 'boolean' } }),
      ...(withDecisionFields &&
        !isAskedAsPassFail(metric) && {
          confidence: { type: 'number' },
          probabilities: { type: 'json' },
        }),
      ...(withReason && { reason: { type: 'string' } }),
    }
  }

  const outputs: OutputDefinition = {
    results: {
      type: 'json',
      description: 'Each metric by lowercased name',
      properties: Object.fromEntries(
        metrics.map((metric) => [
          metricOutputKey(metric.name),
          { type: 'json', properties: resultFields(metric) },
        ])
      ),
    },
  }
  for (const metric of metrics) {
    outputs[metricOutputKey(metric.name)] =
      metric.type === 'label'
        ? { type: 'string', description: `Label chosen for ${metric.name}` }
        : { type: 'number', description: `Metric score: ${metric.name}` }
  }

  return outputs
}

interface DeclaredOutputNode {
  type: PrimitiveValueType
  properties?: Record<string, DeclaredOutputNode>
  /** Fields beyond `properties` are allowed: a reference to one checks like any `json` path. */
  open?: true
  items?: DeclaredOutputNode
}

function toOutputNode(shape: McpToolOutputShape): DeclaredOutputNode {
  switch (shape.type) {
    case 'object':
      return shape.properties
        ? {
            type: 'json',
            properties: Object.fromEntries(
              Object.entries(shape.properties).map(([name, child]) => [name, toOutputNode(child)])
            ),
            ...(shape.open && { open: true }),
          }
        : { type: 'json' }
    case 'array':
      return shape.items ? { type: 'array', items: toOutputNode(shape.items) } : { type: 'array' }
    default:
      return { type: shape.type }
  }
}

/**
 * The `structuredContent` output of an MCP block whose operation declares an
 * output schema. Only a snapshot taken for the server and operation the block
 * targets now applies; anything else leaves the block's outputs as declared.
 */
export function getMcpStructuredContentOutputs(
  subBlocks?: Record<string, unknown>,
  canonicalModes?: CanonicalModeOverrides
): OutputDefinition | undefined {
  if (!subBlocks) return undefined
  const values = Object.fromEntries(
    Object.entries(subBlocks).map(([id, subBlock]) => [id, toRecordOrNull(subBlock)?.value])
  )
  const snapshot = parseMcpToolOutputSnapshot(values[MCP_TOOL_OUTPUT_SCHEMA_SUBBLOCK])
  if (!snapshot?.schema) return undefined
  let target: ReturnType<typeof resolveMcpBlockConfig>
  try {
    target = resolveMcpBlockConfig(values, canonicalModes)
  } catch {
    return undefined
  }
  if (
    target.action === 'list' ||
    target.server !== snapshot.server ||
    target.tool !== snapshot.tool
  ) {
    return undefined
  }
  return {
    [MCP_STRUCTURED_CONTENT_OUTPUT]: {
      ...toOutputNode(snapshot.schema),
      description: "Structured reply, typed by the operation's declared output schema",
    },
  }
}

export function getEffectiveBlockOutputs(
  blockType: string,
  subBlocks?: Record<string, SubBlockWithValue>,
  options?: EffectiveOutputOptions
): OutputDefinition {
  const triggerMode = options?.triggerMode ?? false
  const preferToolOutputs = options?.preferToolOutputs ?? !triggerMode
  const includeHidden = options?.includeHidden ?? false

  if (blockType === 'agent') {
    const model = subBlocks?.model?.value
    const mayEvaluate =
      typeof model === 'string' && (isEvaluationModel(model) || containsReference(model))
    if (mayEvaluate) {
      const outputs = getBlockOutputs('agent', subBlocks, false, { includeHidden })
      const answers = getEvaluationAnswerOutput(subBlocks?.evaluationQuestions?.value)
      return {
        ...outputs,
        ...(containsReference(model) ? getResponseFormatOutputs(subBlocks, 'agent') : undefined),
        ...(answers ? { answers } : undefined),
      }
    }
    const responseFormatOutputs = getResponseFormatOutputs(subBlocks, 'agent')
    if (responseFormatOutputs) return responseFormatOutputs
  }

  let baseOutputs: OutputDefinition
  if (triggerMode) {
    baseOutputs = getBlockOutputs(blockType, subBlocks, true, { includeHidden })
  } else if (preferToolOutputs) {
    const blockConfig = getBlock(blockType)
    const toolOutputs = blockConfig
      ? (getToolOutputs(blockConfig, subBlocks, { includeHidden }) as OutputDefinition)
      : {}
    baseOutputs =
      toolOutputs && Object.keys(toolOutputs).length > 0
        ? toolOutputs
        : getBlockOutputs(blockType, subBlocks, false, { includeHidden })
  } else {
    baseOutputs = getBlockOutputs(blockType, subBlocks, false, { includeHidden })
  }

  if (blockType === 'evaluator') {
    const metricOutputs = getEvaluatorMetricOutputs(subBlocks)
    if (metricOutputs) {
      return { ...baseOutputs, ...metricOutputs }
    }
  }

  if (blockType === 'mcp' && !triggerMode) {
    const structuredOutputs = getMcpStructuredContentOutputs(subBlocks, options?.canonicalModes)
    if (structuredOutputs) return { ...baseOutputs, ...structuredOutputs }
  }

  return baseOutputs
}

export function getEffectiveBlockOutputPaths(
  blockType: string,
  subBlocks?: Record<string, SubBlockWithValue>,
  options?: EffectiveOutputOptions
): string[] {
  const outputs = getEffectiveBlockOutputs(blockType, subBlocks, options)
  const paths = generateOutputPaths(outputs)

  if (blockType === TRIGGER_TYPES.START) {
    return paths.filter((path) => {
      const key = path.split('.')[0]
      return !shouldFilterReservedField(blockType, key, '', subBlocks)
    })
  }

  return paths
}

function shouldFilterReservedField(
  blockType: string,
  key: string,
  prefix: string,
  subBlocks: Record<string, SubBlockWithValue> | undefined
): boolean {
  if (blockType !== TRIGGER_TYPES.START || prefix) {
    return false
  }

  if (!START_BLOCK_RESERVED_FIELDS.includes(key as any)) {
    return false
  }

  const normalizedInputFormat = normalizeInputFormatValue(subBlocks?.inputFormat?.value)
  const isExplicitlyDefined = normalizedInputFormat.some((field) => field?.name?.trim() === key)

  return !isExplicitlyDefined
}

function expandFileTypeProperties(path: string): string[] {
  return USER_FILE_ACCESSIBLE_PROPERTIES.map((prop) => `${path}.${prop}`)
}

type FileOutputType = 'file' | 'file[]'

function isFileOutputDefinition(value: unknown): value is { type: FileOutputType } {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }

  const { type } = value as { type?: unknown }
  return type === 'file' || type === 'file[]'
}

function getFilePropertyType(outputs: OutputDefinition, pathParts: string[]): string | null {
  const lastPart = pathParts[pathParts.length - 1]
  if (!lastPart || !USER_FILE_PROPERTY_TYPES[lastPart as keyof typeof USER_FILE_PROPERTY_TYPES]) {
    return null
  }

  let current: unknown = outputs
  for (const part of pathParts.slice(0, -1)) {
    if (!current || typeof current !== 'object') {
      return null
    }
    current = (current as Record<string, unknown>)[part]
  }

  if (isFileOutputDefinition(current)) {
    return USER_FILE_PROPERTY_TYPES[lastPart as keyof typeof USER_FILE_PROPERTY_TYPES]
  }

  return null
}

function traverseOutputPath(outputs: OutputDefinition, pathParts: string[]): unknown {
  let current: unknown = outputs

  for (const part of pathParts) {
    if (!current || typeof current !== 'object') {
      return null
    }

    const currentObj = current as Record<string, unknown>

    if (
      'type' in currentObj &&
      (currentObj.type === 'object' || currentObj.type === 'json') &&
      'properties' in currentObj &&
      currentObj.properties &&
      typeof currentObj.properties === 'object'
    ) {
      const props = currentObj.properties as Record<string, unknown>
      if (part in props) {
        current = props[part]
      } else {
        return null
      }
    } else if (
      'type' in currentObj &&
      currentObj.type === 'array' &&
      'items' in currentObj &&
      currentObj.items &&
      typeof currentObj.items === 'object'
    ) {
      const items = currentObj.items as Record<string, unknown>
      if ('properties' in items && items.properties && typeof items.properties === 'object') {
        const itemProps = items.properties as Record<string, unknown>
        if (part in itemProps) {
          current = itemProps[part]
        } else {
          return null
        }
      } else {
        return null
      }
    } else if (part in currentObj) {
      current = currentObj[part]
    } else {
      return null
    }
  }

  return current
}

function extractType(value: unknown): string {
  if (!value) return 'any'

  if (typeof value === 'object' && 'type' in value) {
    const typeValue = (value as { type: unknown }).type
    return typeof typeValue === 'string' ? typeValue : 'any'
  }

  return typeof value === 'string' ? value : 'any'
}

export function getEffectiveBlockOutputType(
  blockType: string,
  outputPath: string,
  subBlocks?: Record<string, SubBlockWithValue>,
  options?: EffectiveOutputOptions
): string {
  const outputs = getEffectiveBlockOutputs(blockType, subBlocks, options)

  const cleanPath = outputPath.replace(/\[(\d+)\]/g, '')
  const pathParts = cleanPath.split('.').filter(Boolean)

  const filePropertyType = getFilePropertyType(outputs, pathParts)
  if (filePropertyType) {
    return filePropertyType
  }

  const value = traverseOutputPath(outputs, pathParts)
  return extractType(value)
}

/**
 * Recursively generates all output paths from an outputs schema.
 *
 * @param outputs - The outputs schema object
 * @param prefix - Current path prefix for recursion
 * @returns Array of dot-separated paths to all output fields
 */
function generateOutputPaths(outputs: Record<string, any>, prefix = ''): string[] {
  const paths: string[] = []

  for (const [key, value] of Object.entries(outputs)) {
    const currentPath = prefix ? `${prefix}.${key}` : key

    if (typeof value === 'string') {
      paths.push(currentPath)
    } else if (typeof value === 'object' && value !== null) {
      if ('type' in value && typeof value.type === 'string') {
        if (isFileOutputDefinition(value)) {
          paths.push(...expandFileTypeProperties(currentPath))
          continue
        }

        const hasNestedProperties =
          ((value.type === 'object' || value.type === 'json') && value.properties) ||
          (value.type === 'array' && value.items?.properties) ||
          (value.type === 'array' &&
            value.items &&
            typeof value.items === 'object' &&
            !('type' in value.items))

        if (!hasNestedProperties) {
          paths.push(currentPath)
        }

        if ((value.type === 'object' || value.type === 'json') && value.properties) {
          paths.push(...generateOutputPaths(value.properties, currentPath))
        } else if (value.type === 'array' && value.items?.properties) {
          paths.push(...generateOutputPaths(value.items.properties, currentPath))
        } else if (
          value.type === 'array' &&
          value.items &&
          typeof value.items === 'object' &&
          !('type' in value.items)
        ) {
          paths.push(...generateOutputPaths(value.items, currentPath))
        }
      } else {
        const subPaths = generateOutputPaths(value, currentPath)
        paths.push(...subPaths)
      }
    } else {
      paths.push(currentPath)
    }
  }

  return paths
}

/**
 * Gets the tool outputs for a block operation.
 *
 * @param blockConfig - The block configuration containing tools config
 * @param subBlocks - SubBlock values to pass to the tool selector
 * @returns Outputs schema for the tool, or empty object on error
 */
function getToolOutputs(
  blockConfig: BlockConfig,
  subBlocks?: Record<string, SubBlockWithValue>,
  options?: { includeHidden?: boolean }
): Record<string, any> {
  const includeHidden = options?.includeHidden ?? false
  if (!blockConfig?.tools?.config?.tool) return {}

  try {
    // Build params object from subBlock values for tool selector
    // This allows tool selectors to use any field (operation, provider, etc.)
    const params: Record<string, any> = {}
    if (subBlocks) {
      for (const [key, subBlock] of Object.entries(subBlocks)) {
        params[key] = subBlock.value
      }
    }

    const toolId = blockConfig.tools.config.tool(params)
    if (!toolId) return {}

    const toolOutputs = getToolOutputsMetadata(toolId)
    if (!toolOutputs) return {}
    if (includeHidden) {
      return toolOutputs
    }
    return Object.fromEntries(
      Object.entries(toolOutputs).filter(([_, def]) => !isHiddenFromDisplay(def))
    )
  } catch (error) {
    logger.warn('Failed to get tool outputs', { error })
    return {}
  }
}

/**
 * Generates output paths from a schema definition.
 *
 * @param outputs - The outputs schema object
 * @returns Array of dot-separated paths to all output fields
 */
export function getOutputPathsFromSchema(outputs: Record<string, any>): string[] {
  return generateOutputPaths(outputs)
}
