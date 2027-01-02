import { createLogger, type Logger } from '@sim/logger'
import { canonicalJson, isPlainRecord, omit } from '@sim/utils/object'
import {
  buildCanonicalIndex,
  type CanonicalGroup,
  type CanonicalModeOverrides,
  getCanonicalValues,
  isCanonicalPair,
  isNonEmptyValue,
  resolveCanonicalMode,
  scopeCanonicalModesForTool,
} from '@sim/workflow-code/catalog/canonical-index'
import type OpenAI from 'openai'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import { formatCreditCost } from '@/lib/billing/credits/conversion'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import {
  normalizeRecord,
  normalizeStringRecord,
  normalizeWorkflowVariables,
} from '@/lib/core/utils/records'
import type { CustomBlockToolBinding } from '@/lib/workflows/custom-blocks/operations'
import { isFileFieldType, type WorkflowInputField } from '@/lib/workflows/input-format'
import { resolveActiveCanonicalValue } from '@/lib/workflows/subblocks/visibility'
import {
  createConditionHiddenCheck,
  omitConditionHiddenParams,
} from '@/lib/workflows/tool-input/hidden-params'
import { resolveBlockToolId } from '@/lib/workflows/tool-input/identity'
import { getPasswordParamIds } from '@/lib/workflows/tool-input/password-params'
import { assembleCustomBlockInputMapping, isCustomBlockType } from '@/blocks/custom/build-config'
import type { BlockToolParamsContext, SubBlockConfig } from '@/blocks/types'
import { isCustomTool } from '@/executor/constants'
import { isModelBlacklisted } from '@/providers/model-blacklist'
import {
  findProviderFromModel,
  getComputerUseModels,
  getHostedModels,
  getModelsWithoutMemory,
  getModelsWithPromptCaching,
  getModelsWithReasoningEffort,
  getModelsWithThinking,
  getModelsWithVerbosity,
  getProviderDefaultModel as getProviderDefaultModelFromDefinitions,
  getProviderModels,
  isAutoModel,
  isKnownModelLevelValue,
  PROVIDER_DEFINITIONS,
  resolveTuningModelId,
  SIM_AUTO_MODEL_ID,
  updateLiteLLMModels,
  updateOllamaModels,
  updateVLLMModels,
} from '@/providers/models'
import {
  getModelPricing as getRegisteredModelPricing,
  resolveModelTokenPricing,
} from '@/providers/pricing'
import { collectToolResourceBindings, registerProviderToolBindings } from '@/providers/tool-binding'
import {
  getProviderToolInputProvenance,
  getProviderToolModelInputRegistry,
  registerPreparedProviderToolInputProvenance,
} from '@/providers/tool-input-provenance'
import { toolOutputCost } from '@/providers/tool-output-cost'
import { mapToolCallParams } from '@/providers/tool-params-error'
import type { ModelPricing, ProviderId, ProviderToolConfig } from '@/providers/types'
import { projectBoundFunctionParams } from '@/tools/function/bound-code'
import { isNonEmpty, mergeToolParameters, stripModelBlockedParams } from '@/tools/merge-params'
import { maskParamSecrets, SecretScanDepthError } from '@/tools/param-secrets'
import { buildToolParamShapes, decodeToolParams, encodeToolParamValue } from '@/tools/param-shape'
import type { WorkflowToolExecutionContext } from '@/tools/types'

const logger = createLogger('ProviderUtils')

/**
 * Checks if a workflow description is a default/placeholder description
 */
function isDefaultWorkflowDescription(
  description: string | null | undefined,
  name?: string
): boolean {
  if (!description) return true
  const normalizedDesc = description.toLowerCase().trim()
  return (
    description === name ||
    normalizedDesc === 'new workflow' ||
    normalizedDesc === 'your first workflow - start building here!'
  )
}

/** Reads workflow metadata through the authorized application operation. */
async function fetchWorkflowMetadata(
  workflowId: string,
  executionContext: WorkflowToolExecutionContext | undefined,
  readWorkflowMetadata?: (
    workflowId: string,
    context: WorkflowToolExecutionContext
  ) => Promise<{ name: string; description: string | null }>
): Promise<{ name: string; description: string | null } | null> {
  try {
    if (!executionContext?.executorDelegationOrigin || !readWorkflowMetadata) {
      throw new Error('Workflow metadata enrichment requires trusted execution authority')
    }
    return await readWorkflowMetadata(workflowId, executionContext)
  } catch (error) {
    logger.error('Error fetching workflow metadata:', error)
    return null
  }
}

/**
 * Client-safe provider metadata.
 * This object contains only model lists and patterns - no executeRequest implementations.
 * For server-side execution, use @/providers/registry.
 */
interface ProviderMetadata {
  id: string
  name: string
  description: string
  version: string
  models: string[]
  defaultModel: string
  computerUseModels?: string[]
  modelPatterns?: RegExp[]
}

/**
 * Build provider metadata from PROVIDER_DEFINITIONS.
 * This is client-safe as it doesn't import any provider implementations.
 */
function buildProviderMetadata(providerId: ProviderId): ProviderMetadata {
  const def = PROVIDER_DEFINITIONS[providerId]
  return {
    id: providerId,
    name: def?.name || providerId,
    description: def?.description || '',
    version: '1.0.0',
    models: getProviderModels(providerId),
    defaultModel: getProviderDefaultModelFromDefinitions(providerId),
    modelPatterns: def?.modelPatterns,
  }
}

const providers: Record<ProviderId, ProviderMetadata> = {
  ollama: buildProviderMetadata('ollama'),
  'ollama-cloud': buildProviderMetadata('ollama-cloud'),
  vllm: buildProviderMetadata('vllm'),
  litellm: buildProviderMetadata('litellm'),
  openai: {
    ...buildProviderMetadata('openai'),
    computerUseModels: ['computer-use-preview'],
  },
  anthropic: {
    ...buildProviderMetadata('anthropic'),
    computerUseModels: getComputerUseModels().filter((model) =>
      getProviderModels('anthropic').includes(model)
    ),
  },
  google: buildProviderMetadata('google'),
  vertex: buildProviderMetadata('vertex'),
  'azure-openai': buildProviderMetadata('azure-openai'),
  'azure-anthropic': buildProviderMetadata('azure-anthropic'),
  deepseek: buildProviderMetadata('deepseek'),
  xai: buildProviderMetadata('xai'),
  cerebras: buildProviderMetadata('cerebras'),
  groq: buildProviderMetadata('groq'),
  sakana: buildProviderMetadata('sakana'),
  typesafe: buildProviderMetadata('typesafe'),
  nvidia: buildProviderMetadata('nvidia'),
  meta: buildProviderMetadata('meta'),
  zai: buildProviderMetadata('zai'),
  kimi: buildProviderMetadata('kimi'),
  kie: buildProviderMetadata('kie'),
  mistral: buildProviderMetadata('mistral'),
  bedrock: buildProviderMetadata('bedrock'),
  openrouter: buildProviderMetadata('openrouter'),
  fireworks: buildProviderMetadata('fireworks'),
  together: buildProviderMetadata('together'),
  baseten: buildProviderMetadata('baseten'),
  nebius: buildProviderMetadata('nebius'),
  thinkingmachines: buildProviderMetadata('thinkingmachines'),
  minimax: buildProviderMetadata('minimax'),
  alibaba: buildProviderMetadata('alibaba'),
  'vercel-ai-gateway': buildProviderMetadata('vercel-ai-gateway'),
}

export function updateOllamaProviderModels(models: string[]): void {
  updateOllamaModels(models)
  providers.ollama.models = getProviderModels('ollama')
}

export function updateVLLMProviderModels(models: string[]): void {
  updateVLLMModels(models)
  providers.vllm.models = getProviderModels('vllm')
}

export function updateLiteLLMProviderModels(models: string[]): void {
  updateLiteLLMModels(models)
  providers.litellm.models = getProviderModels('litellm')
}

export async function updateOpenRouterProviderModels(models: string[]): Promise<void> {
  const { updateOpenRouterModels } = await import('@/providers/models')
  updateOpenRouterModels(models)
  providers.openrouter.models = getProviderModels('openrouter')
}

export async function updateFireworksProviderModels(models: string[]): Promise<void> {
  const { updateFireworksModels } = await import('@/providers/models')
  updateFireworksModels(models)
  providers.fireworks.models = getProviderModels('fireworks')
}

export async function updateOllamaCloudProviderModels(models: string[]): Promise<void> {
  const { updateOllamaCloudModels } = await import('@/providers/models')
  updateOllamaCloudModels(models)
  providers['ollama-cloud'].models = getProviderModels('ollama-cloud')
}

export async function updateTogetherProviderModels(models: string[]): Promise<void> {
  const { updateTogetherModels } = await import('@/providers/models')
  updateTogetherModels(models)
  providers.together.models = getProviderModels('together')
}

export async function updateBasetenProviderModels(models: string[]): Promise<void> {
  const { updateBasetenModels } = await import('@/providers/models')
  updateBasetenModels(models)
  providers.baseten.models = getProviderModels('baseten')
}

export async function updateVercelAIGatewayProviderModels(models: string[]): Promise<void> {
  const { updateVercelAIGatewayModels } = await import('@/providers/models')
  updateVercelAIGatewayModels(models)
  providers['vercel-ai-gateway'].models = getProviderModels('vercel-ai-gateway')
}

export function getBaseModelProviders(): Record<string, ProviderId> {
  const allProviders = Object.entries(providers)
    .filter(
      ([providerId]) =>
        providerId !== 'ollama' &&
        providerId !== 'ollama-cloud' &&
        providerId !== 'vllm' &&
        providerId !== 'litellm' &&
        providerId !== 'openrouter' &&
        providerId !== 'fireworks' &&
        providerId !== 'together' &&
        providerId !== 'baseten' &&
        providerId !== 'vercel-ai-gateway'
    )
    .reduce(
      (map, [providerId, config]) => {
        config.models.forEach((model) => {
          map[model.toLowerCase()] = providerId as ProviderId
        })
        return map
      },
      {} as Record<string, ProviderId>
    )

  return filterBlacklistedModelsFromProviderMap(allProviders)
}

function filterBlacklistedModelsFromProviderMap(
  providerMap: Record<string, ProviderId>
): Record<string, ProviderId> {
  const filtered: Record<string, ProviderId> = {}
  for (const [model, providerId] of Object.entries(providerMap)) {
    if (isModelProviderHidden(providerId)) {
      continue
    }
    if (!isModelBlacklisted(model)) {
      filtered[model] = providerId
    }
  }
  return filtered
}

/**
 * The provider that serves `model`, defaulting an unrecognised id to Ollama.
 *
 * Throws for a provider the deployment hides (`isModelProviderHidden`), a blacklisted model, and
 * sim-auto: the pseudo-model has no provider of its own until the model router
 * (`lib/model-router`) swaps in a concrete one at execution time, so answering Ollama for it
 * would send `sim-auto` to a server that has never heard of it.
 */
export function getProviderFromModel(model: string): ProviderId {
  if (isAutoModel(model)) {
    throw new Error(`${SIM_AUTO_MODEL_ID} has no provider until the model router resolves it`)
  }

  const normalizedModel = model.toLowerCase()

  let providerId = findProviderFromModel(model)

  if (!providerId) {
    logger.warn(`No provider found for model: ${model}, defaulting to ollama`)
    providerId = 'ollama'
  }

  if (isModelProviderHidden(providerId)) {
    throw new Error(`Provider "${providerId}" is not available`)
  }

  if (isModelBlacklisted(normalizedModel)) {
    throw new Error(`Model "${model}" is not available`)
  }

  return providerId
}

export function getAllProviderIds(): ProviderId[] {
  return Object.keys(providers) as ProviderId[]
}

export function filterBlacklistedModels(models: string[]): string[] {
  return models.filter((model) => !isModelBlacklisted(model))
}

/**
 * Generates prompt instructions for structured JSON output from a JSON schema.
 * Used as a fallback when native structured outputs are not supported.
 */
export function generateSchemaInstructions(schema: any, schemaName?: string): string {
  const name = schemaName || 'response'
  return `IMPORTANT: You must respond with a valid JSON object that conforms to the following schema.
Do not include any text before or after the JSON object. Only output the JSON.

Schema name: ${name}
JSON Schema:
${JSON.stringify(schema, null, 2)}

Your response must be valid JSON that exactly matches this schema structure.`
}

export function generateStructuredOutputInstructions(responseFormat: any): string {
  if (!responseFormat) return ''

  if (responseFormat.schema || (responseFormat.type === 'object' && responseFormat.properties)) {
    return ''
  }

  if (!responseFormat.fields) return ''

  function generateFieldStructure(field: any): string {
    if (field.type === 'object' && field.properties) {
      return `{
    ${Object.entries(field.properties)
      .map(([key, prop]: [string, any]) => `"${key}": ${prop.type === 'number' ? '0' : '"value"'}`)
      .join(',\n    ')}
  }`
    }
    return field.type === 'string'
      ? '"value"'
      : field.type === 'number'
        ? '0'
        : field.type === 'boolean'
          ? 'true/false'
          : '[]'
  }

  const exampleFormat = responseFormat.fields
    .map((field: any) => `  "${field.name}": ${generateFieldStructure(field)}`)
    .join(',\n')

  const fieldDescriptions = responseFormat.fields
    .map((field: any) => {
      let desc = `${field.name} (${field.type})`
      if (field.description) desc += `: ${field.description}`
      if (field.type === 'object' && field.properties) {
        desc += '\nProperties:'
        Object.entries(field.properties).forEach(([key, prop]: [string, any]) => {
          desc += `\n  - ${key} (${(prop as any).type}): ${(prop as any).description || ''}`
        })
      }
      return desc
    })
    .join('\n')

  return `
Please provide your response in the following JSON format:
{
${exampleFormat}
}

Field descriptions:
${fieldDescriptions}

Your response MUST be valid JSON and include all the specified fields with their correct types.
Each metric should be an object containing 'score' (number) and 'reasoning' (string).`
}

/**
 * Resolves canonical pair ids (e.g. `tableId`, `knowledgeBaseId`) from a tool's
 * raw params, preferring the active basic/advanced selector subblock source over
 * a previously resolved canonical value.
 *
 * Selector subblocks persist their value under the subblock id (e.g.
 * `tableSelector`), not the canonical id, so any lookup that keys off the
 * canonical id — like {@link collectToolResourceBindings} below — must resolve it first.
 * Mode selection mirrors {@link transformBlockTool}'s execution-time
 * `paramsTransform` so the resolved id matches the params the tool actually runs
 * with. When the active selector has no value, the original canonical value is
 * preserved for direct-id callers and nested tools in advanced mode.
 *
 * @returns The params with canonical resource ids resolved (non-destructive)
 */
function resolveCanonicalResourceParams(
  params: Record<string, any>,
  canonicalGroups: CanonicalGroup[],
  scopedCanonicalModes?: CanonicalModeOverrides
): Record<string, any> {
  if (canonicalGroups.length === 0) return params
  const resolved = { ...params }
  for (const group of canonicalGroups) {
    // Route through the canonical SOT: an explicit scoped override wins, else the value heuristic -
    // no `?? 'basic'` (which ignored an advanced-only value when basic was empty).
    const explicitMode = scopedCanonicalModes?.[group.canonicalId]
    const chosen = resolveActiveCanonicalValue(
      group,
      params,
      explicitMode ? { [group.canonicalId]: explicitMode } : undefined
    )
    if (chosen !== undefined) resolved[group.canonicalId] = chosen
  }
  return resolved
}

/** JSON-schema type for a workflow input field (LLM tool schema). */
function inputFieldSchemaType(fieldType: string): string {
  switch (fieldType) {
    case 'number':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'object':
      return 'object'
    case 'array':
      return 'array'
    default:
      return 'string'
  }
}

/**
 * Build the LLM tool schema for a custom block used as an agent tool: a single
 * `inputMapping` object whose properties are the block's deployed input fields,
 * keyed by the field's stable id (so it lines up with `assembleCustomBlockInputMapping`
 * and the child's id→name remap) and marked required per the publisher's overrides.
 * `file[]` fields are omitted — the model can't synthesize uploaded-file descriptors.
 */
function buildCustomBlockInputMappingSchema(
  blockName: string,
  inputFields: WorkflowInputField[],
  requiredInputIds: string[]
): ProviderToolConfig['parameters'] {
  const requiredSet = new Set(requiredInputIds)
  const properties: Record<string, any> = {}
  const requiredFields: string[] = []
  for (const field of inputFields) {
    if (isFileFieldType(field.type)) continue
    const key = field.id ?? field.name
    properties[key] = {
      type: inputFieldSchemaType(field.type),
      description: field.description ? `${field.name} — ${field.description}` : field.name,
    }
    if (requiredSet.has(key)) requiredFields.push(key)
  }
  return {
    type: 'object',
    properties: {
      inputMapping: {
        type: 'object',
        description: `Input values for ${blockName}`,
        properties,
        required: requiredFields,
      },
    },
    required: requiredFields.length > 0 ? ['inputMapping'] : [],
  }
}

/**
 * Every value a field can be seeded with before anyone touches it, encoded as a tool row stores
 * it: `value()` with and without the operation (the editor and a tool row call it with none, the
 * API builder with the written values), `defaultValue`, a choice's first option, and an unset
 * switch's off.
 */
export function seededToolParamValues(
  subBlock: Pick<SubBlockConfig, 'type' | 'value' | 'defaultValue' | 'options'>,
  values: Record<string, unknown>
): Set<string> {
  const seeds = new Set<string>()
  const add = (value: unknown) => {
    const encoded = encodeToolParamValue(value)
    if (encoded !== '') seeds.add(encoded)
  }
  if (typeof subBlock.value === 'function') {
    for (const input of [values, {}]) {
      try {
        add(subBlock.value(input))
      } catch {}
    }
  }
  add(subBlock.defaultValue)
  if (subBlock.type === 'dropdown' || subBlock.type === 'combobox') {
    try {
      const options =
        typeof subBlock.options === 'function' ? subBlock.options({ values }) : subBlock.options
      add(options?.find((option) => !option.hidden)?.id)
    } catch {}
  }
  if (subBlock.type === 'switch' && subBlock.defaultValue === undefined) add(false)
  return seeds
}

/**
 * The block-only fields a tool row holds at a seeded value. Such a field was never chosen, so a
 * model argument for the tool param it maps to still wins; a field set to anything else pins.
 */
export function findSeededBlockFields(
  subBlocks: readonly SubBlockConfig[],
  storedParams: Record<string, unknown>,
  toolParamIds: ReadonlySet<string>,
  operation: string | undefined
): Set<string> {
  const values = { ...storedParams, ...(operation ? { operation } : {}) }
  const seeded = new Set<string>()
  const operationField = subBlocks.find((subBlock) => subBlock.id === 'operation')
  const isHidden = createConditionHiddenCheck(
    operationField ? [operationField] : [],
    storedParams,
    operation
  )
  for (const subBlock of subBlocks) {
    if (subBlock.id === 'operation' || toolParamIds.has(subBlock.id)) continue
    if (!Object.hasOwn(storedParams, subBlock.id)) continue
    const storedValue = storedParams[subBlock.id]
    const stored = encodeToolParamValue(storedValue)
    if (stored === '') continue
    // Only the definition the operation shows: a duplicate id elsewhere seeds other values.
    if (isNonEmptyValue(storedValue) && isHidden(subBlock)) continue
    if (seededToolParamValues(subBlock, values).has(stored)) seeded.add(subBlock.id)
  }
  return seeded
}

type BlockToolParamsFn = (
  params: Record<string, any>,
  context?: BlockToolParamsContext
) => Record<string, any>

/**
 * Builds the transform that turns a tool row's stored sub-block values into the
 * arguments a block's tool actually expects.
 *
 * Four steps, in an order each of which is load-bearing:
 *
 * 1. Collapse canonical basic/advanced pairs onto the canonical id, so a value stored
 *    under `manualChannel` becomes the `channel` the tool declares. The active member is
 *    picked from the decoded values, as the canvas sees them: a builder the user emptied
 *    is stored as `'[]'`, which reads as filled until it decodes to `[]`, and would
 *    otherwise hide the model's argument for the other member.
 * 2. Decode the stringified values back to their real shapes, and expand a
 *    `checkbox-list` onto its option params. After the collapse so a pair is decoded
 *    once under its canonical id, and BEFORE the block's `params` function because
 *    several blocks consume the value inside it — `if (includeAttachments)` on the
 *    string `'false'` is the bug this closes.
 * 3. Run the block's own `tools.config.params` mapping.
 * 4. Parse `json`/`array` block inputs, the same loop `GenericBlockHandler` runs on the
 *    canvas; it covers keys the tool itself does not declare.
 *
 * Shared so every surface that executes a block tool applies the identical pipeline —
 * the agent block, Pi's local tools, and the Human block v2. The Human block v1 ran
 * none of it, which is why it needed a new version rather than a fix in place.
 */
export function buildBlockToolParamsTransform(config: {
  operation?: string
  blockSubBlocks: SubBlockConfig[] | undefined
  blockParamsFn: BlockToolParamsFn | undefined
  blockInputDefs: Record<string, unknown> | undefined
  toolParams: Record<string, { type?: string }> | undefined
  canonicalGroups: CanonicalGroup[]
  scopedCanonicalModes: CanonicalModeOverrides | undefined
  /** The params the tool row stores; their non-empty ids reach the mapper as `pinnedParams`. */
  storedParams?: Record<string, unknown>
}): {
  paramsTransform: BlockToolParamsFn | undefined
  jsonShapedParamKeys: string[]
} {
  const {
    operation,
    blockSubBlocks,
    blockParamsFn,
    blockInputDefs,
    toolParams,
    canonicalGroups,
    scopedCanonicalModes,
    storedParams,
  } = config
  const storedIds = Object.entries(storedParams ?? {})
    .filter(([, value]) => isNonEmpty(value))
    .map(([paramId]) => paramId)
  const storedIdSet = new Set(storedIds)
  const toolParamIds = new Set(Object.keys(toolParams ?? {}))
  // A block-only field still at its seeded value was never chosen, so it does not pin.
  const seededFields = findSeededBlockFields(
    blockSubBlocks ?? [],
    storedParams ?? {},
    toolParamIds,
    operation
  )
  const pinnedParams = new Set(storedIds.filter((paramId) => !seededFields.has(paramId)))
  const chosenBlockFields = [...pinnedParams].filter(
    (paramId) => paramId !== 'operation' && !toolParamIds.has(paramId)
  )

  /**
   * The value shape of every key this tool can receive. Keyed by the sub-block that
   * produced the encoding — not by the tool's declared type — because a `dropdown`
   * collecting a `boolean` param stores a string on the canvas too, and the block's
   * `params` function compares it as one.
   */
  const paramShapes = buildToolParamShapes(blockSubBlocks ?? [], toolParams)

  const needsTransform =
    blockParamsFn || blockInputDefs || canonicalGroups.length > 0 || paramShapes.size > 0

  const paramsTransform = needsTransform
    ? (params: Record<string, any>): Record<string, any> => {
        // Pinned values last, so a mapper that walks its params lets them overwrite the model's.
        // The decode and canonical steps below keep this order.
        const byPinned = (pinned: boolean) =>
          Object.entries(params).filter(([paramId]) => pinnedParams.has(paramId) === pinned)
        let result = Object.fromEntries([...byPinned(false), ...byPinned(true)])
        const decodedMembers = decodeToolParams(params, paramShapes)
        const pinnedMembers = Object.fromEntries(
          Object.entries(decodedMembers).filter(([paramId]) => pinnedParams.has(paramId))
        )

        for (const group of canonicalGroups) {
          // Route through the canonical SOT: an explicit scoped override wins, else the value
          // heuristic - no `?? 'basic'` (which dropped an advanced-only value when basic was empty).
          // A member the tool row pins decides the mode, so the model cannot outvote it by
          // filling the other member.
          const explicitMode = scopedCanonicalModes?.[group.canonicalId]
          // `isNonEmptyValue`, as `resolveCanonicalMode` reads it: an emptied builder pins nothing.
          const pinsAMember = [group.basicId, ...group.advancedIds].some(
            (memberId) =>
              memberId !== undefined &&
              pinnedParams.has(memberId) &&
              isNonEmptyValue(decodedMembers[memberId])
          )
          const sourceIds = [group.basicId, ...group.advancedIds].filter(Boolean) as string[]
          // Members left at their seeds yield to the model's own value for the canonical param,
          // whichever mode the row saved.
          const modelNamesIt =
            !storedIdSet.has(group.canonicalId) &&
            isNonEmptyValue(params[group.canonicalId]) &&
            sourceIds.every(
              (memberId) => !isNonEmptyValue(decodedMembers[memberId]) || seededFields.has(memberId)
            )
          if (modelNamesIt) {
            result = { ...omit(result, sourceIds), [group.canonicalId]: params[group.canonicalId] }
            continue
          }
          const mode = resolveCanonicalMode(
            group,
            pinsAMember ? pinnedMembers : decodedMembers,
            explicitMode ? { [group.canonicalId]: explicitMode } : undefined
          )
          const { basicValue, advancedValue } = getCanonicalValues(group, result)
          const chosen = mode === 'advanced' ? advancedValue : basicValue

          result = omit(result, sourceIds)

          if (chosen !== undefined) {
            result[group.canonicalId] = chosen
          }
        }

        result = decodeToolParams(result, paramShapes, blockSubBlocks ?? [])

        /** Use the executor's partial reference shape before upload-oriented block mappers. */
        const toFileReference = (value: unknown) =>
          typeof value === 'string' && value.length > 0 ? { id: value } : value
        for (const [key, param] of Object.entries(toolParams ?? {})) {
          if ((param.type === 'file' || param.type === 'file[]') && result[key] != null) {
            result[key] = Array.isArray(result[key])
              ? result[key].map(toFileReference)
              : toFileReference(result[key])
          }
        }

        if (blockParamsFn) {
          const context = { operation, pinnedParams }
          const mapWith = (input: typeof result): typeof result => ({
            ...input,
            ...blockParamsFn(input, context),
          })
          const tryMap = (input: typeof result) => {
            try {
              return mapWith(input)
            } catch {
              return undefined
            }
          }
          const modelArgIds = Object.keys(params).filter((paramId) => !storedIdSet.has(paramId))
          const seedsReached =
            modelArgIds.length > 0 && [...seededFields].some((id) => Object.hasOwn(result, id))
          // The mapper may write to its input, so the later runs start from a copy.
          const inputs = { ...result }
          result = mapWith(result)
          // A model argument loses only to a value the person chose. Where a seeded field decided
          // the mapped value and no chosen field did, the model's argument wins instead.
          const unseeded = seedsReached ? tryMap(omit(inputs, [...seededFields])) : undefined
          if (unseeded) {
            const differs = (output: typeof result, paramId: string) =>
              !Object.is(output[paramId], result[paramId]) &&
              canonicalJson(output[paramId]) !== canonicalJson(result[paramId])
            let withoutEachChoice: Array<typeof result> | undefined
            for (const paramId of modelArgIds) {
              if (!differs(unseeded, paramId)) continue
              withoutEachChoice ??= chosenBlockFields
                .filter((fieldId) => Object.hasOwn(inputs, fieldId))
                .map((fieldId) => tryMap(omit(inputs, [fieldId])))
                .filter((output) => output !== undefined)
              // A value a chosen field feeds stays, such as a pinned filter under a seeded mode,
              // unless it is a seeded field's own value that a chosen field merely switched on.
              const mapped = canonicalJson(result[paramId])
              const echoesASeed = [...seededFields].some(
                (fieldId) => canonicalJson(inputs[fieldId]) === mapped
              )
              const followsAChoice = withoutEachChoice.some((output) => differs(output, paramId))
              if (echoesASeed || !followsAChoice) result[paramId] = unseeded[paramId]
            }
          }
        }

        if (blockInputDefs) {
          for (const [key, schema] of Object.entries(blockInputDefs)) {
            const value = result[key]
            if (typeof value === 'string' && value.trim().length > 0) {
              const inputType =
                typeof schema === 'object' && schema ? (schema as { type?: unknown }).type : schema
              if (inputType === 'json' || inputType === 'array') {
                try {
                  result[key] = JSON.parse(value.trim())
                } catch {
                  // Not valid JSON — keep as string
                }
              }
            }
          }
        }

        return result
      }
    : undefined

  const jsonShapedParamKeys = [...paramShapes]
    .filter(([, shape]) => shape === 'json')
    .map(([paramId]) => paramId)

  return { paramsTransform, jsonShapedParamKeys }
}

/** Reads a multi-select value that may still be JSON-encoded from `StoredTool.params`. */
function readMountedSecretNames(raw: unknown): string[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      // A bare name rather than a list — treat it as a single entry.
      return value ? [value as string] : []
    }
  }
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string' && name.length > 0)
    : []
}

export async function transformBlockTool(
  block: any,
  options: {
    selectedOperation?: string
    getAllBlocks: () => any[]
    getTool: (toolId: string) => any
    getToolAsync?: (toolId: string) => Promise<any>
    canonicalModes?: Record<string, 'basic' | 'advanced'>
    enrichmentContext?: WorkflowToolExecutionContext
    readWorkflowInputFields?: (
      workflowId: string,
      context: WorkflowToolExecutionContext
    ) => Promise<Array<{ name: string; type: string; description?: string }>>
    readWorkflowMetadata?: (
      workflowId: string,
      context: WorkflowToolExecutionContext
    ) => Promise<{ name: string; description: string | null }>
    /**
     * Server-only resolver for a custom (deploy-as-block) tool's binding (bound
     * workflow + input schema), org-scoped to the consumer. Injected as a dependency
     * — like `getAllBlocks`/`getTool` — so this client-reachable module never imports
     * the DB-backed `operations` module. Omit for non-server callers that can't
     * resolve authority; a custom block is then simply not offered as a tool.
     */
    resolveCustomBlockBinding?: (blockType: string) => Promise<CustomBlockToolBinding | null>
    /**
     * Position of this tool within its parent agent block's `tool-input` array. Canonical-mode
     * overrides are stored scoped by this index (`${toolIndex}:${canonicalId}`) rather than by
     * `block.type`, so that two tool entries of the same type (e.g. two Table tools) don't share
     * a canonical-mode override. Omit for tools with no such array position (e.g. Pi local tools).
     */
    toolIndex?: number
  }
): Promise<ProviderToolConfig | null> {
  const {
    selectedOperation,
    getAllBlocks,
    getTool,
    getToolAsync,
    canonicalModes,
    enrichmentContext,
    readWorkflowInputFields,
    readWorkflowMetadata,
    toolIndex,
  } = options
  const scopedCanonicalModes = scopeCanonicalModesForTool(canonicalModes, toolIndex, block.type)

  const blockDef = getAllBlocks().find((b: any) => b.type === block.type)
  if (!blockDef) {
    logger.warn(`Block definition not found for type: ${block.type}`)
    return null
  }

  // Custom (deploy-as-block) blocks resolve to the generic `workflow_executor`, but
  // as an agent tool they must run through the authority boundary (owner identity,
  // latest deployment, curated outputs) — not the plain workflow executor. Route
  // them to the dedicated in-process `deployed_block_executor` tool, carrying the
  // block TYPE (never a source workflow id) so authority is re-resolved server-side.
  // Dynamic imports keep the DB/executor dependency graph out of client bundles.
  if (isCustomBlockType(block.type)) {
    const binding = await options.resolveCustomBlockBinding?.(block.type)
    if (!binding) {
      logger.warn(`Custom block tool binding not resolved for type: ${block.type}`)
      return null
    }
    const customToolConfig = getTool('deployed_block_executor')
    if (!customToolConfig) {
      logger.warn('deployed_block_executor tool not registered')
      return null
    }
    // From the BINDING, not `blockDef.subBlocks`: the server overlay builds custom-block
    // configs with `inputFields: []`, so on the execution path the block config carries no
    // field sub-blocks and the decode would silently no-op, handing the child workflow the
    // string 'false' for a boolean input.
    const inputMapping = assembleCustomBlockInputMapping(block.params || {}, binding.inputFields)
    // A `file[]` field is omitted from the model schema (the model can't synthesize
    // upload descriptors). If such a field is REQUIRED and the user hasn't
    // pre-filled it on the block, no invocation could ever satisfy the child's
    // required-input check — so don't offer an unusable tool at all.
    const prefilled = JSON.parse(inputMapping) as Record<string, unknown>
    const requiredIds = new Set(binding.requiredInputIds)
    const unfillableFileField = binding.inputFields.find((field) => {
      const key = field.id ?? field.name
      return isFileFieldType(field.type) && requiredIds.has(key) && !(key in prefilled)
    })
    if (unfillableFileField) {
      logger.warn(
        `Custom block ${block.type} not offered as a tool: required file input "${unfillableFileField.name}" has no preset value and cannot be supplied by the model`
      )
      return null
    }
    return {
      id: customToolConfig.id,
      // The description comes from the block itself — never the source workflow's metadata,
      // which the consumer has no access to.
      description: blockDef.description || customToolConfig.description,
      params: {
        blockType: block.type,
        inputMapping,
      },
      // The projection has to assemble its copy from the same fields, or the two mappings
      // decode differently and the provenance comparison reads that as a shape divergence.
      customBlockInputFields: binding.inputFields,
      parameters: buildCustomBlockInputMappingSchema(
        blockDef.name,
        binding.inputFields,
        binding.requiredInputIds
      ),
    }
  }

  let toolId: string | null = null

  try {
    toolId = resolveBlockToolId(blockDef, block.params ?? {}, selectedOperation)
  } catch (error) {
    logger.error('Error selecting tool for block', {
      blockType: block.type,
      operation: selectedOperation,
      error,
    })
    return null
  }

  if (!toolId) {
    logger.warn(`No tool ID found for block: ${block.type}`)
    return null
  }

  let toolConfig: any

  if (isCustomTool(toolId) && getToolAsync) {
    toolConfig = await getToolAsync(toolId)
  } else {
    toolConfig = getTool(toolId)
  }

  if (!toolConfig) {
    logger.warn(`Tool config not found for ID: ${toolId}`)
    return null
  }

  const { createLLMToolSchema } = await import('@/tools/params')

  const operation =
    selectedOperation ??
    (typeof block.params?.operation === 'string' ? block.params.operation : undefined)
  const userProvidedParams = omitConditionHiddenParams(
    blockDef.subBlocks,
    block.params || {},
    operation
  )

  const canonicalGroups: CanonicalGroup[] = blockDef?.subBlocks
    ? // canonical-index-unscoped: an agent tool resolves against `block.params`, which only ever
      // holds action-surface values — a tool is never invoked in trigger mode.
      Object.values(buildCanonicalIndex(blockDef.subBlocks).groupsById).filter(isCanonicalPair)
    : []

  const resolvedResourceParams = resolveCanonicalResourceParams(
    userProvidedParams,
    canonicalGroups,
    scopedCanonicalModes
  )

  // A pair member left at its seed does not fill its canonical param, so the model is offered it.
  const seededFields = findSeededBlockFields(
    blockDef.subBlocks,
    userProvidedParams,
    new Set(Object.keys(toolConfig.params)),
    operation
  )
  const offeredResourceParams =
    seededFields.size > 0
      ? resolveCanonicalResourceParams(
          omit(userProvidedParams, [...seededFields]),
          canonicalGroups,
          scopedCanonicalModes
        )
      : resolvedResourceParams

  const {
    schema: llmSchema,
    enrichedDescription,
    modelBlockedParams,
  } = await createLLMToolSchema(
    toolConfig,
    offeredResourceParams,
    enrichmentContext,
    readWorkflowInputFields
  )

  let toolDescription = enrichedDescription || toolConfig.description
  let workflowLabel: string | undefined

  if (toolId === 'workflow_executor' && resolvedResourceParams.workflowId) {
    const workflowMetadata = await fetchWorkflowMetadata(
      resolvedResourceParams.workflowId,
      enrichmentContext,
      readWorkflowMetadata
    )
    if (workflowMetadata) {
      workflowLabel = workflowMetadata.name
      if (
        workflowMetadata.description &&
        !isDefaultWorkflowDescription(workflowMetadata.description, workflowMetadata.name)
      ) {
        toolDescription = workflowMetadata.description
      }
    }
  } else if (toolId === 'function_execute') {
    if (resolvedResourceParams.secretScope === 'selected') {
      // Scoping alone would leave the model guessing: the secrets are injected
      // server-side and nothing else advertises them. Names only — values never
      // enter the provider request, matching the copilot's workspace-context rule.
      // `StoredTool.params` holds strings, so a multi-select arrives JSON-encoded;
      // the executor's paramsTransform parses it later, but this runs before that.
      const mounted = readMountedSecretNames(resolvedResourceParams.mountedSecrets)
      toolDescription = mounted.length
        ? `${toolDescription}\n\nWorkspace secret names available to this code: ${mounted.join(', ')}. Reference one with the exact {{NAME}} syntax. Its value is bound only while the code executes and is not included in the model request. No other secrets are readable.`
        : `${toolDescription}\n\nThis code has no access to workspace secrets.`
    }
  }

  const { paramsTransform, jsonShapedParamKeys } = buildBlockToolParamsTransform({
    operation,
    blockSubBlocks: blockDef?.subBlocks,
    blockParamsFn: blockDef?.tools?.config?.params as BlockToolParamsFn | undefined,
    blockInputDefs: blockDef?.inputs as Record<string, unknown> | undefined,
    toolParams: toolConfig.params,
    canonicalGroups,
    scopedCanonicalModes,
    storedParams: userProvidedParams,
  })

  // The model is offered only the tool's own params. A block-only field it sends anyway (one the
  // mapper prefers over a tool param the person pinned) would steer the transform past that value.
  const blockSubBlocks = (blockDef?.subBlocks ?? []) as SubBlockConfig[]
  const blockOnlyFieldIds = blockSubBlocks
    .map(({ id }) => id)
    .filter((id) => !Object.hasOwn(toolConfig.params, id))

  const providerTool: ProviderToolConfig = {
    id: toolConfig.id,
    description: toolDescription,
    params: userProvidedParams,
    parameters: llmSchema,
    modelBlockedParams: [...new Set([...(modelBlockedParams ?? []), ...blockOnlyFieldIds])],
    passwordParams: [...getPasswordParamIds(blockSubBlocks)],
    paramsTransform,
    ...(jsonShapedParamKeys.length > 0 && { jsonShapedParamKeys }),
  }

  // A tool that rewrote its own description from a bound param already names that resource, so the
  // duplicate labeller must not state it twice. Keyed off the declaration rather than the rendered
  // text; the inequality catches an enricher that returned the description unchanged.
  const selfDescribedParamId =
    enrichedDescription && enrichedDescription !== toolConfig.description
      ? toolConfig.toolEnrichment?.dependsOn
      : undefined

  registerProviderToolBindings(
    providerTool,
    collectToolResourceBindings({
      subBlocks: blockDef?.subBlocks,
      userProvidedParams,
      resolvedResourceParams,
      selfDescribedParamId,
      workflowLabel,
    })
  )

  return providerTool
}

/**
 * Calculate cost for token usage based on model pricing
 *
 * @param model The model name
 * @param promptTokens Number of prompt tokens used
 * @param completionTokens Number of completion tokens used
 * @param useCachedInput Whether to use cached input pricing (default: false)
 * @param customMultiplier Optional custom multiplier to override the default cost multiplier
 * @returns Cost calculation results with input, output and total costs
 */
export function calculateCost(
  model: string,
  promptTokens = 0,
  completionTokens = 0,
  useCachedInput = false,
  inputMultiplier?: number,
  outputMultiplier?: number
) {
  const pricing = getRegisteredModelPricing(model)

  if (!pricing) {
    const defaultPricing = {
      input: 1.0,
      cachedInput: 0.5,
      output: 5.0,
      updatedAt: '2025-03-21',
    }
    return {
      input: 0,
      output: 0,
      total: 0,
      pricing: defaultPricing,
    }
  }

  const tokenPricing = resolveModelTokenPricing(pricing, promptTokens)
  const inputCost =
    promptTokens *
    (useCachedInput && tokenPricing.cachedInput
      ? tokenPricing.cachedInput / 1_000_000
      : tokenPricing.input / 1_000_000)

  const outputCost = completionTokens * (tokenPricing.output / 1_000_000)
  const finalInputCost = inputCost * (inputMultiplier ?? 1)
  const finalOutputCost = outputCost * (outputMultiplier ?? 1)
  const finalTotalCost = finalInputCost + finalOutputCost

  return {
    input: Number.parseFloat(finalInputCost.toFixed(8)),
    output: Number.parseFloat(finalOutputCost.toFixed(8)),
    total: Number.parseFloat(finalTotalCost.toFixed(8)),
    pricing,
  }
}

/**
 * Recursively enforces OpenAI strict-mode requirements on a JSON schema:
 * - Sets `additionalProperties: false` on every object type.
 * - Forces `required` to include ALL property keys.
 *
 * Required for any OpenAI-compatible backend that validates strict structured
 * outputs (OpenAI, Azure OpenAI, and OpenAI routes behind proxies like LiteLLM),
 * which reject schemas missing these constraints with an HTTP 400.
 */
export function enforceStrictSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return schema

  const result = { ...schema }

  if (result.type === 'object') {
    result.additionalProperties = false

    if (result.properties && typeof result.properties === 'object') {
      const propKeys = Object.keys(result.properties as Record<string, unknown>)
      result.required = propKeys
      result.properties = Object.fromEntries(
        Object.entries(result.properties as Record<string, unknown>).map(([key, value]) => [
          key,
          enforceStrictSchema(value as Record<string, unknown>),
        ])
      )
    }
  }

  if (result.type === 'array' && result.items) {
    result.items = enforceStrictSchema(result.items as Record<string, unknown>)
  }

  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(result[keyword])) {
      result[keyword] = (result[keyword] as Record<string, unknown>[]).map(enforceStrictSchema)
    }
  }

  for (const defKey of ['$defs', 'definitions']) {
    if (result[defKey] && typeof result[defKey] === 'object') {
      result[defKey] = Object.fromEntries(
        Object.entries(result[defKey] as Record<string, unknown>).map(([key, value]) => [
          key,
          enforceStrictSchema(value as Record<string, unknown>),
        ])
      )
    }
  }

  return result
}

/**
 * Sums the `cost.total` from each tool result returned during a provider tool loop.
 * Tool results may carry a `cost` object injected by `applyHostedKeyCostToResult`.
 */
export function sumToolCosts(toolResults?: Record<string, unknown>[]): number {
  return (toolResults ?? []).reduce((total, output) => total + toolOutputCost(output), 0)
}

export function getModelPricing(modelId: string): ModelPricing | null {
  return getRegisteredModelPricing(modelId)
}

/**
 * Format cost as a credit string for display.
 * Internally cost is in USD; this converts to credits (1 USD = 200 credits).
 *
 * @param cost Cost in USD
 * @returns Formatted credit string (e.g. "200 credits", "<1 credit", "0 credits")
 */
export function formatCost(cost: number): string {
  return formatCreditCost(cost) ?? '—'
}

/**
 * Determine if model usage should be billed to the user
 *
 * @param model The model name
 * @returns true if the usage should be billed to the user
 */
export function shouldBillModelUsage(model: string): boolean {
  const hostedModels = getHostedModels()
  return hostedModels.some((hostedModel) => model.toLowerCase() === hostedModel.toLowerCase())
}

/**
 * Placeholder returned for providers that use their own credential mechanism
 * rather than a user-supplied API key (e.g. AWS Bedrock via IAM/instance profiles).
 * Must be truthy so upstream key-presence checks don't reject it.
 */
export const PROVIDER_PLACEHOLDER_KEY = 'provider-uses-own-credentials'

/**
 * Prepares tool configuration for provider requests with consistent tool usage control behavior
 *
 * @param tools Array of tools in provider-specific format
 * @param providerTools Original tool configurations with usage control settings
 * @param logger Logger instance to use for logging
 * @param provider Optional provider ID to adjust format for specific providers
 * @returns Object with prepared tools and tool_choice settings
 */
export function prepareToolsWithUsageControl(
  tools: any[] | undefined,
  providerTools: any[] | undefined,
  logger: any,
  provider?: string
): {
  tools: any[] | undefined
  toolChoice:
    | 'auto'
    | 'none'
    | { type: 'function'; function: { name: string } }
    | { type: 'tool'; name: string }
    | { type: 'any'; any: { model: string; name: string } }
    | undefined
  toolConfig?: {
    functionCallingConfig: {
      mode: 'AUTO' | 'ANY' | 'NONE'
      allowedFunctionNames?: string[]
    }
  }
  hasFilteredTools: boolean
  forcedTools: string[]
} {
  if (!tools || tools.length === 0) {
    return {
      tools: undefined,
      toolChoice: undefined,
      hasFilteredTools: false,
      forcedTools: [],
    }
  }

  const filteredTools = tools.filter((tool) => {
    const toolId = tool.function?.name || tool.name
    const toolConfig = providerTools?.find((t) => t.id === toolId)
    return toolConfig?.usageControl !== 'none'
  })

  const hasFilteredTools = filteredTools.length < tools.length
  if (hasFilteredTools) {
    logger.info(
      `Filtered out ${tools.length - filteredTools.length} tools with usageControl='none'`
    )
  }

  if (filteredTools.length === 0) {
    logger.info('All tools were filtered out due to usageControl="none"')
    return {
      tools: undefined,
      toolChoice: undefined,
      hasFilteredTools: true,
      forcedTools: [],
    }
  }

  const forcedTools = providerTools?.filter((tool) => tool.usageControl === 'force') || []
  const forcedToolIds = forcedTools.map((tool) => tool.id)

  let toolChoice:
    | 'auto'
    | 'none'
    | { type: 'function'; function: { name: string } }
    | { type: 'tool'; name: string }
    | { type: 'any'; any: { model: string; name: string } } = 'auto'

  let toolConfig:
    | {
        functionCallingConfig: {
          mode: 'AUTO' | 'ANY' | 'NONE'
          allowedFunctionNames?: string[]
        }
      }
    | undefined

  if (forcedTools.length > 0) {
    const forcedTool = forcedTools[0]

    if (provider === 'anthropic') {
      toolChoice = {
        type: 'tool',
        name: forcedTool.id,
      }
    } else if (provider === 'google') {
      toolConfig = {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: forcedTools.length === 1 ? [forcedTool.id] : forcedToolIds,
        },
      }
      toolChoice = 'auto'
    } else {
      toolChoice = {
        type: 'function',
        function: { name: forcedTool.id },
      }
    }

    logger.info(`Forcing use of tool: ${forcedTool.id}`)

    if (forcedTools.length > 1) {
      logger.info(
        `Multiple tools set to 'force' mode (${forcedToolIds.join(', ')}). Will cycle through them sequentially.`
      )
    }
  } else {
    toolChoice = 'auto'
    if (provider === 'google') {
      toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
    }
    logger.info('Setting tool_choice to auto - letting model decide which tools to use')
  }

  return {
    tools: filteredTools,
    toolChoice,
    toolConfig,
    hasFilteredTools,
    forcedTools: forcedToolIds,
  }
}

/**
 * Narrows the SDK's `ChatCompletionMessageToolCall` union to its function variant.
 *
 * v5 of the `openai` SDK widened that union with a `custom` tool call carrying no `function`
 * field, so every `.function` access needs narrowing first. Sim only ever declares function
 * tools, so a custom call should not arrive.
 *
 * Deliberately tests for the `function` payload rather than `type === 'function'`: many
 * OpenAI-compatible vendors omit `type` on tool calls entirely, and discriminating on it would
 * silently drop every tool call those providers return. Total by construction, because these
 * same gateways are the ones that emit a malformed `tool_calls` entry, and this now runs on
 * every tool-bearing response.
 */
export function isFunctionToolCall(
  toolCall: OpenAI.Chat.Completions.ChatCompletionMessageToolCall
): toolCall is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall {
  return (
    typeof toolCall === 'object' &&
    toolCall !== null &&
    'function' in toolCall &&
    toolCall.function != null
  )
}

/**
 * Checks if a forced tool has been used in a response and manages the tool_choice accordingly
 *
 * @param toolCallsResponse Array of tool calls in the response
 * @param originalToolChoice The original tool_choice setting used in the request
 * @param logger Logger instance to use for logging
 * @param provider Optional provider ID to adjust format for specific providers
 * @param forcedTools Array of all tool IDs that should be forced in sequence
 * @param usedForcedTools Array of tool IDs that have already been used
 * @returns Object containing tracking information and next tool choice
 */
export function trackForcedToolUsage(
  toolCallsResponse: any[] | undefined,
  originalToolChoice: any,
  logger: any,
  provider?: string,
  forcedTools: string[] = [],
  usedForcedTools: string[] = []
): {
  hasUsedForcedTool: boolean
  usedForcedTools: string[]
  nextToolChoice?:
    | 'auto'
    | { type: 'function'; function: { name: string } }
    | { type: 'tool'; name: string }
    | { type: 'any'; any: { model: string; name: string } }
    | null
  nextToolConfig?: {
    functionCallingConfig: {
      mode: 'AUTO' | 'ANY' | 'NONE'
      allowedFunctionNames?: string[]
    }
  }
} {
  let hasUsedForcedTool = false
  let nextToolChoice = originalToolChoice
  let nextToolConfig:
    | {
        functionCallingConfig: {
          mode: 'AUTO' | 'ANY' | 'NONE'
          allowedFunctionNames?: string[]
        }
      }
    | undefined

  const updatedUsedForcedTools = [...usedForcedTools]

  const isGoogleFormat = provider === 'google'

  let forcedToolNames: string[] = []
  if (isGoogleFormat && originalToolChoice?.functionCallingConfig?.allowedFunctionNames) {
    forcedToolNames = originalToolChoice.functionCallingConfig.allowedFunctionNames
  } else if (
    typeof originalToolChoice === 'object' &&
    (originalToolChoice?.function?.name ||
      (originalToolChoice?.type === 'tool' && originalToolChoice?.name) ||
      (originalToolChoice?.type === 'any' && originalToolChoice?.any?.name))
  ) {
    forcedToolNames = [
      originalToolChoice?.function?.name ||
        originalToolChoice?.name ||
        originalToolChoice?.any?.name,
    ].filter(Boolean)
  }

  if (forcedToolNames.length > 0 && toolCallsResponse && toolCallsResponse.length > 0) {
    const toolNames = toolCallsResponse.map((tc) => tc.function?.name || tc.name || tc.id)

    const toolNameSet = new Set(toolNames)
    const usedTools = forcedToolNames.filter((toolName) => toolNameSet.has(toolName))

    if (usedTools.length > 0) {
      hasUsedForcedTool = true
      updatedUsedForcedTools.push(...usedTools)

      const usedSet = new Set(updatedUsedForcedTools)
      const remainingTools = forcedTools.filter((tool) => !usedSet.has(tool))

      if (remainingTools.length > 0) {
        const nextToolToForce = remainingTools[0]

        if (provider === 'anthropic') {
          nextToolChoice = {
            type: 'tool',
            name: nextToolToForce,
          }
        } else if (provider === 'google') {
          nextToolConfig = {
            functionCallingConfig: {
              mode: 'ANY',
              allowedFunctionNames:
                remainingTools.length === 1 ? [nextToolToForce] : remainingTools,
            },
          }
        } else {
          nextToolChoice = {
            type: 'function',
            function: { name: nextToolToForce },
          }
        }

        logger.info(
          `Forced tool(s) ${usedTools.join(', ')} used, switching to next forced tool(s): ${remainingTools.join(', ')}`
        )
      } else {
        if (provider === 'anthropic') {
          nextToolChoice = null
        } else if (provider === 'google') {
          nextToolConfig = { functionCallingConfig: { mode: 'AUTO' } }
        } else {
          nextToolChoice = 'auto'
        }

        logger.info('All forced tools have been used, switching to auto mode for future iterations')
      }
    }
  }

  return {
    hasUsedForcedTool,
    usedForcedTools: updatedUsedForcedTools,
    nextToolChoice: hasUsedForcedTool ? nextToolChoice : originalToolChoice,
    nextToolConfig: isGoogleFormat
      ? hasUsedForcedTool
        ? nextToolConfig
        : originalToolChoice
      : undefined,
  }
}

const MODELS_WITH_REASONING_EFFORT = getModelsWithReasoningEffort()
const MODELS_WITH_VERBOSITY = getModelsWithVerbosity()
const MODELS_WITH_THINKING = getModelsWithThinking()
const MODELS_WITH_PROMPT_CACHING = getModelsWithPromptCaching()
export const MODELS_WITHOUT_MEMORY = getModelsWithoutMemory()

/**
 * Levels the pickers offer on top of what a model declares. `auto` means "say nothing" and
 * `none` means "explicitly off"; provider adapters special-case both, so neither is an
 * unrecognized level.
 */
const MODEL_LEVEL_SENTINELS = new Set(['auto', 'none'])

/**
 * Renders a tuning level for a log line or an error message.
 *
 * The agent block's reasoning effort, verbosity, and thinking level fields accept variable and
 * environment references, so an unrecognized level is not necessarily a mistyped level — it is
 * whatever the reference resolved to, up to and including secret content. Only a level the
 * catalogue declares somewhere is safe to echo; anything else is reported by length alone,
 * which still distinguishes a stray level from a resolved blob.
 *
 * Every site that puts a caller-supplied level into a message must go through this.
 */
export function describeModelLevel(value: string | undefined): string {
  if (!value) return '(unset)'
  const isSafe = MODEL_LEVEL_SENTINELS.has(value) || isKnownModelLevelValue(value)
  return isSafe ? value : `[redacted ${value.length} chars]`
}

export function supportsReasoningEffort(model: string): boolean {
  return MODELS_WITH_REASONING_EFFORT.includes(resolveTuningModelId(model).toLowerCase())
}

export function supportsVerbosity(model: string): boolean {
  return MODELS_WITH_VERBOSITY.includes(model.toLowerCase())
}

export function supportsThinking(model: string): boolean {
  return MODELS_WITH_THINKING.includes(resolveTuningModelId(model).toLowerCase())
}

/** Whether the model accepts caller-placed prompt-cache breakpoints. */
export function supportsPromptCaching(model: string): boolean {
  return MODELS_WITH_PROMPT_CACHING.includes(model.toLowerCase())
}

/**
 * Reduces a Gemini model reference to its bare lowercase ID (`gemini-3.8-flash`). Accepts bare
 * Gemini IDs, google/ or vertex/ prefixes, and Google publisher resource names.
 */
export function toBareGeminiModelId(model: string): string {
  return model
    .toLowerCase()
    .replace(/^vertex\//, '')
    .replace(
      /^(?:google\/|(?:projects\/[^/]+\/locations\/[^/]+\/)?publishers\/google\/models\/)/,
      ''
    )
}

/** Gemini models released after Gemini 4 whose IDs carry no version number. */
const UNVERSIONED_GEMINI_MODELS = /^gemini-helium(?:-|$)/

/** The Gemini generation in a model ID, or 0 when the ID is not a Gemini model that states one. */
function geminiGeneration(model: string): number {
  const id = toBareGeminiModelId(model)
  if (UNVERSIONED_GEMINI_MODELS.test(id)) return 4
  return Number(id.match(/^gemini-(\d+)(?:[.-]|$)/)?.[1] ?? 0)
}

/** Accepts bare Gemini IDs, google/ or vertex/ prefixes, and Google publisher resource names. */
export function isGemini3OrLaterModel(model: string): boolean {
  return geminiGeneration(model) >= 3
}

/** Accepts the same ID forms as {@link isGemini3OrLaterModel}. */
export function isGemini4OrLaterModel(model: string): boolean {
  return geminiGeneration(model) >= 4
}

/**
 * The copy of a tool call's params a run reports in `toolCalls[].arguments`, which every caller of
 * the workflow receives. `params` already shows each resolved secret as its `{{NAME}}`; this masks
 * credential and password fields, their values and the secrets resolved into this call wherever
 * they reappear, as a dry run's request record does, but leaves text that only looks like a credential
 * as the model wrote it. Params too
 * deeply nested to vouch for are recorded as nothing.
 */
function recordToolParams(
  params: Record<string, unknown>,
  secrets: Parameters<typeof maskParamSecrets>[1]
): Record<string, unknown> {
  try {
    const masked = maskParamSecrets(params, secrets)
    return isPlainRecord(masked) ? masked : {}
  } catch (error) {
    if (error instanceof SecretScanDepthError) return {}
    throw error
  }
}

/**
 * Prepares one model tool call: `executionParams` is what the tool runs with, and `toolParams`
 * is the copy providers record in the block's `toolCalls` output, which holds no secret value.
 */
export function prepareToolExecution(
  tool: {
    id?: string
    params?: Record<string, any>
    parameters?: Record<string, any>
    modelBlockedParams?: string[]
    passwordParams?: readonly string[]
    paramsTransform?: (params: Record<string, any>) => Record<string, any>
  },
  llmArgs: Record<string, any>,
  request: {
    resolveToolInvocationId?: (
      providerCallId: string | undefined,
      toolId: string
    ) => string | undefined
    workflowId?: string
    workspaceId?: string
    chatId?: string
    userId?: string
    environmentVariables?: Record<string, any>
    workflowVariables?: Record<string, any>
    blockData?: Record<string, any>
    blockNameMapping?: Record<string, string>
    isDeployedContext?: boolean
    callChain?: string[]
    billingAttribution?: BillingAttributionSnapshot
    /** Invoking run's execution id — see `ProviderRequest.executionId`. */
    executionId?: string
    /** Invoking agent block's id — see `ProviderRequest.blockId`. */
    blockId?: string
    /**
     * The model's own id for this tool call. It is what makes a keyed tool's
     * idempotency token distinguishing on the agent path: one agent block can
     * issue the same tool several times inside one execution, and `executionId`
     * plus `blockId` alone would collapse them into a single token the provider
     * would dedupe down to one delivery. Stable across retries because it is read
     * from the model's response rather than minted per attempt.
     */
    invocationId?: string
  },
  /**
   * The model's own id for this tool call, read from the provider's response.
   *
   * Required rather than optional — `string | undefined` — so the argument
   * cannot be forgotten. A provider with no model-supplied id must pass
   * `undefined` explicitly and take the loud fallback; omitting it entirely
   * would silently leave `invocationId` unset, which is the unstable-token path
   * this parameter exists to close.
   */
  toolCallId: string | undefined
): {
  toolParams: Record<string, any>
  executionParams: Record<string, any>
} {
  // Providers are supposed to emit only declared arguments, but nothing enforces
  // it on the parsed tool call — and `mergeToolParameters` seeds its result from
  // the model's args, so an undeclared key survives whenever the user's value is
  // empty. That is a privilege escalation for `user-only` params: a Function tool
  // scoped to "Selected secrets" with an empty list is an explicit deny, and a
  // model emitting `mountedSecrets: ['STRIPE_KEY']` would otherwise mount it.
  const modelParams = stripModelBlockedParams(tool.modelBlockedParams, llmArgs)
  const modelInputRegistry = getProviderToolModelInputRegistry(tool)
  const modelReferenceResolution = modelInputRegistry?.resolveModelExposedEnvReferences(modelParams)
  if (modelReferenceResolution && !modelReferenceResolution.complete) {
    throw new Error('Agent tool input environment references could not be safely resolved')
  }
  const resolvedModelParams = modelReferenceResolution?.value ?? modelParams
  const mergedParams = mergeToolParameters(tool.params || {}, resolvedModelParams)
  const inputProvenance = getProviderToolInputProvenance(tool)
  let inputRegistry = inputProvenance?.registry.forkForInputPaths([inputProvenance.sourcePath])
  if (modelReferenceResolution?.matched) {
    if (inputRegistry) {
      inputRegistry.mergeToolCallRegistry(modelReferenceResolution.registry)
    } else {
      inputRegistry = modelReferenceResolution.registry
    }
  }
  if (inputRegistry && !inputRegistry.isComplete()) {
    throw new Error('Agent tool input environment references could not be safely resolved')
  }
  let projectedToolParams = inputRegistry
    ? mergeToolParameters(inputProvenance?.projectedParams ?? tool.params ?? {}, modelParams)
    : undefined

  const toolParams = mapToolCallParams(tool, mergedParams)
  if (tool.paramsTransform && projectedToolParams && inputRegistry) {
    try {
      projectedToolParams = tool.paramsTransform(projectedToolParams)
    } catch {
      inputRegistry.markIncomplete('tool-params-transform-failed')
      projectedToolParams = undefined
    }
  }

  const invocationId =
    request.resolveToolInvocationId?.(toolCallId, tool.id ?? '') ??
    toolCallId ??
    request.invocationId
  const executionParams = {
    ...toolParams,
    ...(request.workflowId || request.billingAttribution
      ? {
          _context: {
            ...(request.workflowId ? { workflowId: request.workflowId } : {}),
            ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
            ...(request.chatId ? { chatId: request.chatId } : {}),
            ...(request.userId ? { userId: request.userId } : {}),
            ...(request.isDeployedContext !== undefined
              ? { isDeployedContext: request.isDeployedContext }
              : {}),
            ...(request.callChain ? { callChain: request.callChain } : {}),
            ...(request.executionId ? { executionId: request.executionId } : {}),
            ...(request.blockId ? { blockId: request.blockId } : {}),
            ...(invocationId ? { invocationId } : {}),
            ...(request.billingAttribution
              ? { billingAttribution: request.billingAttribution }
              : {}),
          },
        }
      : {}),
    ...(request.environmentVariables
      ? { envVars: normalizeStringRecord(request.environmentVariables) }
      : {}),
    ...(request.workflowVariables
      ? { workflowVariables: normalizeWorkflowVariables(request.workflowVariables) }
      : {}),
    ...(request.blockData ? { blockData: normalizeRecord(request.blockData) } : {}),
    ...(request.blockNameMapping
      ? { blockNameMapping: normalizeStringRecord(request.blockNameMapping) }
      : {}),
    ...(tool.parameters ? { _toolSchema: tool.parameters } : {}),
  }

  if (inputRegistry) {
    const inputPaths = [['params']] as const
    if (projectedToolParams) {
      inputRegistry.recordTransformedInputProjection(
        { params: toolParams },
        { params: projectedToolParams }
      )
    }
    registerPreparedProviderToolInputProvenance(executionParams, {
      registry: inputRegistry,
      inputPaths,
    })
  }

  return {
    toolParams: recordToolParams(
      projectBoundFunctionParams(inputRegistry ? (projectedToolParams ?? modelParams) : toolParams),
      {
        sources: [mergedParams, toolParams],
        passwordFields: new Set(tool.passwordParams),
        knownSecrets: inputRegistry?.getActiveMatches().map(({ plaintext }) => plaintext),
      }
    ),
    executionParams,
  }
}

/**
 * Checks if a forced tool was used in an OpenAI-compatible response and updates tracking.
 * This is a shared utility used by OpenAI-compatible providers:
 * OpenAI, Groq, DeepSeek, xAI, OpenRouter, Mistral, Ollama, vLLM, Azure OpenAI, Cerebras
 *
 * @param response - The API response containing tool calls
 * @param toolChoice - The tool choice configuration (string or object)
 * @param providerName - Name of the provider for logging purposes
 * @param forcedTools - Array of forced tool names
 * @param usedForcedTools - Array of already used forced tools
 * @param customLogger - Optional custom logger instance
 * @returns Object with hasUsedForcedTool flag and updated usedForcedTools array
 */
export function checkForForcedToolUsageOpenAI(
  response: OpenAI.Chat.Completions.ChatCompletion,
  toolChoice: string | { type: string; function?: { name: string }; name?: string },
  providerName: string,
  forcedTools: string[],
  usedForcedTools: string[],
  customLogger?: Logger
): { hasUsedForcedTool: boolean; usedForcedTools: string[] } {
  const checkLogger = customLogger || createLogger(`${providerName}Utils`)
  let hasUsedForcedTool = false
  let updatedUsedForcedTools = [...usedForcedTools]

  const toolCallsResponse =
    typeof toolChoice === 'object'
      ? response.choices?.[0]?.message?.tool_calls?.filter(isFunctionToolCall)
      : undefined
  if (toolCallsResponse?.length) {
    const result = trackForcedToolUsage(
      toolCallsResponse,
      toolChoice,
      checkLogger,
      providerName.toLowerCase().replace(/\s+/g, '-'),
      forcedTools,
      updatedUsedForcedTools
    )
    hasUsedForcedTool = result.hasUsedForcedTool
    updatedUsedForcedTools = result.usedForcedTools
  }

  return { hasUsedForcedTool, usedForcedTools: updatedUsedForcedTools }
}
