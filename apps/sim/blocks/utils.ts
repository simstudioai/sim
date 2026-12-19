import type { ComponentType } from 'react'
import { toError } from '@sim/utils/errors'
import { SimAutoIcon } from '@/components/icons'
import { getDeploymentShape } from '@/lib/core/config/deployment-shape'
import { isOllamaConfigured } from '@/lib/core/config/env-flags'
import { getScopesForService } from '@/lib/oauth/utils'
import type { SelectorKey } from '@/lib/selectors/manifest'
import { containsReference } from '@/lib/workflows/sanitization/references'
import { getDependsOnFields } from '@/lib/workflows/subblocks/dependencies'
import {
  holdsOwnDeploymentSuppliedCredential,
  isTriggerModeSubBlock,
} from '@/lib/workflows/subblocks/visibility'
import type {
  BlockConfig,
  BlockToolParamsContext,
  OutputFieldDefinition,
  SubBlockConfig,
} from '@/blocks/types'
import { runsOnWorkspaceKey } from '@/providers/byok-only'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { resolveModelDefaults } from '@/providers/deployment-default-model'
import {
  findProviderFromModel,
  getBaseModelProviders,
  getEvaluationModels,
  getHostedModels,
  getModelSunsetStatus,
  getProviderIcon,
  getProviderModels,
  isAutoModel,
  isCustomModelId,
  orderModelIdsByReleaseDate,
  resolveTuningModelId,
  SIM_AUTO_MODEL_ID,
} from '@/providers/models'
import { getOpenModelPresentation } from '@/providers/open-models'
import { isPiSupportedModel } from '@/providers/pi-providers'
import {
  TOOL_CALL_PARAMS_REJECTED_MESSAGE,
  ToolCallParamsError,
} from '@/providers/tool-params-error'
import type { ProviderId } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'
import { useProvidersStore } from '@/stores/providers/store'
import {
  SAVED_CREDENTIAL_OAUTH,
  type SavedCredentialService,
} from '@/tools/shared/saved-credentials'
import { IGNORED_COLUMNS_OUTPUT } from '@/tools/table/types'

export const AZURE_MODELS = [
  ...getProviderModels('azure-openai'),
  ...getProviderModels('azure-anthropic'),
]

/**
 * Standard subblocks for Google service account impersonation.
 * Uses a reactive condition that fetches the credential by ID to check if it's
 * a service account — works in both block editor and agent tool-input contexts.
 */
export const SERVICE_ACCOUNT_SUBBLOCKS: SubBlockConfig[] = [
  {
    id: 'impersonateUserEmail',
    title: 'Impersonated Account',
    type: 'short-input',
    placeholder: 'Email to impersonate (for service accounts)',
    paramVisibility: 'user-only',
    reactiveCondition: {
      watchFields: ['oauthCredential'],
      requiredType: 'service_account',
    },
    mode: 'both',
  },
]

/** The saved-credential picker; {@link withSavedCredential} completes the standard fields. */
interface SavedCredentialPicker {
  id: 'credential'
  type: 'oauth-input'
  serviceId: SavedCredentialService
  title: string
  credentialKind?: 'service-account' | 'any'
}

interface SavedCredentialOptions {
  /** Selectors that authenticate from the replaced fields, mapped to their saved-credential twins. */
  selectorKeys?: Partial<Record<SelectorKey, SelectorKey>>
  /** Replaces the tool params builder when the legacy one validates the replaced fields. */
  params?: NonNullable<BlockConfig['tools']['config']>['params']
  /**
   * When the credential is required. Defaults to the replaced secret's own
   * `required`; a block whose operations also run without a key (public
   * endpoints, keyless self-hosted servers) passes a condition or `false`.
   */
  required?: SubBlockConfig['required']
  /**
   * Where the picker shows. Defaults to the replaced secret's own `condition`;
   * `null` shows it in every operation, for a block whose replaced fields show
   * differently (a key every operation sends beside one only some send).
   */
  condition?: SubBlockConfig['condition'] | null
}

/**
 * The fields of a credential-only successor to a block that takes inline
 * secrets. The legacy block keeps its own definition and keeps running; the
 * successor spreads it, then these fields swap its secret fields for a
 * saved-credential picker right under the operation picker (or where the
 * secret was, when the block has none). Fields that depended on
 * a replaced secret depend on the credential instead.
 */
export function withSavedCredential(
  legacy: BlockConfig,
  picker: SavedCredentialPicker,
  options: SavedCredentialOptions = {}
): Pick<BlockConfig, 'subBlocks' | 'inputs' | 'tools'> {
  const replaced = new Set<string>(
    SAVED_CREDENTIAL_OAUTH[picker.serviceId].credentialSuppliedParams
  )
  // Trigger fields can share a secret's id (a webhook registers with its own key);
  // they belong to the trigger, not the tools, so they are left exactly as they are.
  // A basic/advanced pair shares its canonical id, so both halves are replaced.
  const isReplaced = (subBlock: SubBlockConfig) =>
    replaced.has(subBlock.canonicalParamId ?? subBlock.id) && !isTriggerModeSubBlock(subBlock)
  const at = legacy.subBlocks.findIndex(isReplaced)
  if (at === -1) {
    throw new Error(`Block "${legacy.type}" has none of the fields a saved credential replaces`)
  }

  // The picker shows and is required exactly where the secrets it replaces were,
  // unless the successor states where; replaced fields must agree on whatever it inherits.
  const { condition: secretCondition, required: secretRequired } = legacy.subBlocks[at]
  const inherited = (subBlock: SubBlockConfig) =>
    JSON.stringify([
      options.condition === undefined ? (subBlock.condition ?? null) : null,
      options.required === undefined ? (subBlock.required ?? null) : null,
    ])
  if (new Set(legacy.subBlocks.filter(isReplaced).map(inherited)).size > 1) {
    throw new Error(`Block "${legacy.type}": the replaced secrets show or require differently`)
  }
  const condition = options.condition === null ? undefined : (options.condition ?? secretCondition)
  const conditionFields = (value: SubBlockConfig['condition']): string[] =>
    value && typeof value !== 'function'
      ? [value.field, ...conditionFields(value.and as SubBlockConfig['condition'])]
      : []
  if (
    typeof condition === 'function' ||
    conditionFields(condition).some((field) => replaced.has(field))
  ) {
    throw new Error(
      `Block "${legacy.type}": the picker's condition cannot depend on a replaced secret`
    )
  }
  const required = options.required ?? secretRequired ?? true

  const usedSelectorKeys = new Set<string>()
  const subBlocks = legacy.subBlocks
    .filter((subBlock) => !isReplaced(subBlock))
    .map((subBlock) =>
      isTriggerModeSubBlock(subBlock)
        ? subBlock
        : dependOnCredential(subBlock, replaced, options.selectorKeys, usedSelectorKeys)
    )
  const unusedSelectorKeys = Object.keys(options.selectorKeys ?? {}).filter(
    (key) => !usedSelectorKeys.has(key)
  )
  if (unusedSelectorKeys.length > 0) {
    throw new Error(
      `Block "${legacy.type}": unused selector twins ${unusedSelectorKeys.join(', ')}`
    )
  }
  // Under the operation picker because that is the first field a user sets.
  const operationAt = subBlocks.findIndex(
    (subBlock) => subBlock.id === 'operation' && !isTriggerModeSubBlock(subBlock)
  )
  subBlocks.splice(
    operationAt === -1 ? at : operationAt + 1,
    0,
    {
      ...picker,
      credentialKind: picker.credentialKind ?? 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      // 'AWS Credential' → 'Select AWS credential': sentence case, brand casing kept.
      placeholder: `Select ${picker.title.replace(/\s(\S+)$/, (_, noun: string) => ` ${noun.toLowerCase()}`)}`,
      ...(condition ? { condition } : {}),
      required,
    },
    {
      id: 'manualCredential',
      title: picker.title,
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      ...(condition ? { condition } : {}),
      required,
    }
  )

  const inputs = Object.fromEntries(
    Object.entries(legacy.inputs).filter(([key]) => !replaced.has(key))
  )
  const { params } = options
  const config = legacy.tools.config
  let tools = legacy.tools
  if (params) {
    if (!config) throw new Error(`Block "${legacy.type}" has no tool params builder to replace`)
    tools = { ...legacy.tools, config: { ...config, params } }
  }

  return {
    subBlocks,
    inputs: { oauthCredential: { type: 'string', description: `${picker.title} ID` }, ...inputs },
    tools,
  }
}

function dependOnCredential(
  subBlock: SubBlockConfig,
  replaced: ReadonlySet<string>,
  selectorKeys: SavedCredentialOptions['selectorKeys'],
  usedSelectorKeys: Set<string>
): SubBlockConfig {
  const { dependsOn } = subBlock
  if (!dependsOn) return subBlock
  if (!getDependsOnFields(dependsOn).some((field) => replaced.has(field))) return subBlock

  const selectorKey = subBlock.selectorKey && selectorKeys?.[subBlock.selectorKey]
  if (subBlock.selectorKey && !selectorKey) {
    throw new Error(`Selector "${subBlock.selectorKey}" needs a saved-credential twin`)
  }
  if (subBlock.selectorKey) usedSelectorKeys.add(subBlock.selectorKey)
  const swap = (list: string[]) =>
    list.some((field) => replaced.has(field))
      ? ['credential', ...list.filter((field) => !replaced.has(field) && field !== 'credential')]
      : list
  return {
    ...subBlock,
    ...(selectorKey ? { selectorKey } : {}),
    dependsOn: Array.isArray(dependsOn)
      ? swap(dependsOn)
      : {
          ...(dependsOn.all ? { all: swap(dependsOn.all) } : {}),
          ...(dependsOn.any ? { any: swap(dependsOn.any) } : {}),
        },
  }
}

/**
 * Model options for a combobox whose block sends the chosen model straight to its provider:
 * every provider source, without the sim-auto pseudo-model, which only a block that runs
 * the model router can resolve.
 */
export function getModelOptions() {
  return buildModelOptions({ includeEvaluation: false, includeAuto: false })
}

/**
 * {@link getModelOptions} plus Auto (hosted only), for a block whose handler resolves
 * sim-auto through the model router before any provider lookup (the legacy Router).
 */
export function getModelOptionsWithAuto() {
  return buildModelOptions({ includeEvaluation: false, includeAuto: true })
}

/** Router and Evaluator support Auto, and evaluation models answer them as typed questions. */
export function getDecisionModelOptions() {
  return buildModelOptions({ includeEvaluation: true, includeAuto: true })
}

/** Agent supports Auto and both conversational and native evaluation models. */
export function getAgentModelOptions() {
  return buildModelOptions({ includeEvaluation: true, includeAuto: true })
}

/**
 * The model-option sources whose values editing validation checks against Sim's model
 * catalog, and whether each offers Auto (so accepts sim-auto on hosted Sim).
 *
 * {@link getAgentModelOptions} is deliberately absent: the agent's model field also takes
 * free-typed ids (Bedrock inference profiles, fine-tunes) and retired ids, so validation
 * passes its values through unchanged.
 */
export const MODEL_OPTION_SOURCES: ReadonlyMap<unknown, { auto: boolean }> = new Map([
  [getModelOptions, { auto: false }],
  [getModelOptionsWithAuto, { auto: true }],
  [getDecisionModelOptions, { auto: true }],
])

/**
 * A model picker option. `label` stays the exact model id, which is what the block catalog
 * publishes; an open model that several providers serve adds a readable `displayLabel`, a
 * `detail` naming the host, and `searchTerms` for the lab and host, which only pickers read.
 * The option order is the published order too, so pickers cluster an open model's hosts
 * themselves (`clusterOpenModelHosts`).
 */
interface ModelOption {
  label: string
  id: string
  icon?: ComponentType<{ className?: string }>
  displayLabel?: string
  detail?: string
  searchTerms?: readonly string[]
}

/** Whether a sub-block is a model field offering Sim's model catalog, as the model blocks' are. */
export function isCatalogModelField(subBlock: Pick<SubBlockConfig, 'id' | 'options'>): boolean {
  return (
    subBlock.id === 'model' &&
    (MODEL_OPTION_SOURCES.has(subBlock.options) || subBlock.options === getAgentModelOptions)
  )
}

/** Whether a sub-block is a model field whose options offer Auto (Agent, Router, Evaluator). */
export function offersAutoModel(subBlock: Pick<SubBlockConfig, 'id' | 'options'>): boolean {
  return (
    subBlock.id === 'model' &&
    (subBlock.options === getAgentModelOptions ||
      MODEL_OPTION_SOURCES.get(subBlock.options)?.auto === true)
  )
}

/**
 * The model a model field declaring `declared` starts on and, when empty, runs on this
 * deployment: the built-in defaults map to the deployment's (`resolveModelDefaults`), resolved
 * from the server's settings on the server and read off the server-projected deployment shape in
 * the browser, where those settings are absent. Any other declared default stands for itself.
 */
export function resolveDeclaredModelDefault(declared: string): string {
  const modelDefaults =
    typeof window === 'undefined' ? resolveModelDefaults() : getDeploymentShape().modelDefaults
  return modelDefaults?.[declared] ?? declared
}

/**
 * The models a new block's model field starts on, most preferred first: Auto on hosted Sim
 * where the field offers it, then the field's declared default, which a built-in default maps to
 * the deployment's ({@link resolveDeclaredModelDefault}). A caller takes the
 * first one the workspace's permission group allows, so a group that denies Auto still gets
 * a model. Self-hosted deployments have no Auto, so they keep the declared default.
 */
export function getModelFieldDefaults(
  subBlock: Pick<SubBlockConfig, 'id' | 'options' | 'defaultValue'>
): string[] {
  const declared =
    typeof subBlock.defaultValue === 'string'
      ? [resolveDeclaredModelDefault(subBlock.defaultValue)]
      : []
  return getDeploymentShape().hosted && offersAutoModel(subBlock)
    ? [SIM_AUTO_MODEL_ID, ...declared]
    : declared
}

function buildModelOptions({
  includeEvaluation,
  includeAuto,
}: {
  includeEvaluation: boolean
  includeAuto: boolean
}) {
  const providersState = useProvidersStore.getState()
  const baseModels = orderModelIdsByReleaseDate(providersState.providers.base.models)
  const ollamaModels = providersState.providers.ollama.models
  const ollamaCloudModels = providersState.providers['ollama-cloud'].models
  const vllmModels = providersState.providers.vllm.models
  const litellmModels = providersState.providers.litellm.models
  const openrouterModels = providersState.providers.openrouter.models
  const fireworksModels = providersState.providers.fireworks.models
  const togetherModels = providersState.providers.together.models
  const basetenModels = providersState.providers.baseten.models
  const vercelAIGatewayModels = providersState.providers['vercel-ai-gateway'].models
  const allModels = Array.from(
    new Set([
      ...baseModels,
      ...ollamaModels,
      ...ollamaCloudModels,
      ...vllmModels,
      ...litellmModels,
      ...openrouterModels,
      ...fireworksModels,
      ...togetherModels,
      ...basetenModels,
      ...vercelAIGatewayModels,
    ])
  )

  const evaluationModels = new Set(getEvaluationModels())
  const options: ModelOption[] = allModels
    .filter(
      (model) =>
        getModelSunsetStatus(model) !== 'deprecated' &&
        (includeEvaluation || !evaluationModels.has(model))
    )
    // Evaluation models go last: a field whose default is unavailable takes the first option.
    .sort((a, b) => Number(evaluationModels.has(a)) - Number(evaluationModels.has(b)))
    .map((model) => {
      const icon = getProviderIcon(model)
      const openModel = getOpenModelPresentation(model)
      return {
        label: model,
        id: model,
        ...(icon && { icon }),
        ...(openModel && {
          displayLabel: openModel.name,
          detail: openModel.host,
          searchTerms: openModel.searchTerms,
        }),
      }
    })

  // Hosted-only automatic model, and the default for new blocks there, so it
  // leads the list.
  if (includeAuto && getDeploymentShape().hosted) {
    options.unshift({ label: 'Auto', id: SIM_AUTO_MODEL_ID, icon: SimAutoIcon })
  }

  return options
}

/**
 * Model options filtered to exact provider/model pairs in Pi's pinned catalog.
 * Unresolved or blacklisted models (which `getProviderFromModel` can throw on)
 * are excluded.
 */
export function getPiModelOptions() {
  return getModelOptions().filter((option) => {
    try {
      return isPiSupportedModel(getProviderFromModel(option.id), option.id)
    } catch {
      return false
    }
  })
}

function getProviderFromStore(model: string): string | null {
  const { providers } = useProvidersStore.getState()
  const normalized = model.toLowerCase()
  for (const [key, state] of Object.entries(providers)) {
    if (state.models.some((m: string) => m.toLowerCase() === normalized)) {
      return key
    }
  }
  return null
}

/**
 * Whether this browser knows of an Ollama instance. `isOllamaConfigured` reads the
 * server-only `OLLAMA_URL` env var, which is always undefined in the browser —
 * there the providers store (populated from the server's model list, which is
 * non-empty only when Ollama is configured) is the signal.
 */
function hasOllamaInstance(): boolean {
  if (isOllamaConfigured) return true
  return useProvidersStore.getState().providers.ollama.models.length > 0
}

/** The `model` value a condition matches when no model is chosen. */
const NO_MODEL_SELECTED = '__no_model_selected__'

/**
 * A `required` result meaning "required once a model is chosen", decided without reading the
 * block's values, so the workflow SDK and public catalogs can project it as data.
 */
const REQUIRED_WHERE_SHOWN = { field: 'model', value: NO_MODEL_SELECTED, not: true } as const

function buildModelVisibilityCondition(model: string, shouldShow: boolean) {
  if (!model) {
    return { field: 'model', value: NO_MODEL_SELECTED }
  }

  return shouldShow ? { field: 'model', value: model } : { field: 'model', value: model, not: true }
}

/**
 * Whether the block must show an API Key field for `model` on this deployment:
 * false for hosted models on hosted Sim (BYOK or the platform key serve them),
 * for providers with their own credential fields, and for local servers.
 */
export function shouldRequireApiKeyForModel(model: string): boolean {
  const normalizedModel = model.trim().toLowerCase()
  if (!normalizedModel) return false

  const { hosted, azureConfigured } = getDeploymentShape()
  // On hosted Sim the auto pseudo-model resolves server-side to a hosted pool
  // model. On self-hosted it exists only via imported workflows and always
  // falls back to the default Anthropic model, so the key field must show.
  if (isAutoModel(normalizedModel)) return !hosted

  if (hosted) {
    const hostedModels = getHostedModels()
    if (hostedModels.some((m) => m.toLowerCase() === normalizedModel)) return false
  }

  if (normalizedModel.startsWith('vertex/') || normalizedModel.startsWith('bedrock/')) {
    return false
  }
  if (
    azureConfigured &&
    (normalizedModel.startsWith('azure/') ||
      normalizedModel.startsWith('azure-openai/') ||
      normalizedModel.startsWith('azure-anthropic/') ||
      AZURE_MODELS.some((m) => m.toLowerCase() === normalizedModel))
  ) {
    return false
  }
  if (
    normalizedModel.startsWith('ollama/') ||
    normalizedModel.startsWith('vllm/') ||
    normalizedModel.startsWith('litellm/')
  ) {
    return false
  }

  if (isCustomModelId(normalizedModel)) return true

  const storeProvider = getProviderFromStore(normalizedModel)
  if (storeProvider === 'ollama' || storeProvider === 'vllm' || storeProvider === 'litellm')
    return false
  if (storeProvider) return true

  if (hasOllamaInstance()) {
    if (normalizedModel.includes('/')) return true
    if (normalizedModel in getBaseModelProviders()) return true
    return false
  }

  return true
}

/** Provider recorded when the model's own lookup throws (a blacklisted provider or model). */
const SERIALIZATION_FALLBACK_PROVIDER: ProviderId = 'openai'

/**
 * Best-effort provider id for a model a block has not executed yet, for serialization and
 * the editor's tool-usage control. Editor decisions about the provider the user configured
 * use {@link findConfiguredModelProvider} instead.
 *
 * Serialization runs before variable resolution, and every model block's handler
 * re-derives the provider from the *resolved* model without ever reading this
 * value — so it only has to be shape-correct, and it must never throw. Three cases
 * reach here that {@link getBaseModelProviders} cannot answer: `model` may be unset or
 * still hold a `<variable.x>` reference, it may be sim-auto, which has no provider until
 * the model router resolves it, and gateway providers (OpenRouter, vLLM, LiteLLM, Ollama, …)
 * are deliberately absent from that map even when the model id is perfectly valid. The
 * first two answer as the deployment's default model; anything else is left to
 * `getProviderFromModel`, which defaults an unrecognised id to `ollama` rather than
 * failing with an error the user cannot act on.
 *
 * The remaining throw is a blacklisted provider or model, which is env-driven and
 * can name the default itself — so recovery returns
 * {@link SERIALIZATION_FALLBACK_PROVIDER} outright rather than resolving a second
 * time through the function that just threw.
 */
export function resolveModelProviderId(model: unknown): ProviderId {
  const candidate =
    typeof model === 'string' && model && !containsReference(model) && !isAutoModel(model)
      ? model
      : resolveDeclaredModelDefault(DEFAULT_BLOCK_MODEL)

  try {
    return getProviderFromModel(candidate)
  } catch {
    return SERIALIZATION_FALLBACK_PROVIDER
  }
}

/**
 * The provider a model value names as written, or `null` when it names none yet: sim-auto,
 * which the model router resolves at execution and may route to any pool provider, or a
 * blacklisted model. Unlike {@link resolveModelProviderId} it never substitutes the default
 * model, so a reference keeps its explicit namespace (`openrouter/<variable.x>`). The editor
 * uses it for decisions that follow the configured provider: clearing the API key when the
 * provider changes, and how large an attachment the model is known to accept.
 */
export function findConfiguredModelProvider(model: string): ProviderId | null {
  try {
    return getProviderFromModel(model)
  } catch {
    return null
  }
}

/**
 * Visibility condition for a model-tuning field that only some models accept, such as
 * reasoning effort or verbosity. Gates on the capability list, but keeps the field visible
 * when `model` itself holds a variable or block reference — the concrete model id is only
 * known at execution time then, so matching a reference against a static list would hide
 * the field for every workflow that binds its model dynamically. With `gatewayModels`, a
 * gateway model (Vercel AI Gateway) shows the field when its upstream catalogue model has it.
 */
export function getModelCapabilityCondition(
  capableModels: string[],
  options: { gatewayModels?: boolean } = {}
) {
  return (values?: Record<string, unknown>) => {
    const model = typeof values?.model === 'string' ? values.model : ''
    if (containsReference(model)) {
      return buildModelVisibilityCondition(model, true)
    }
    if (options.gatewayModels) {
      const tuningModel = resolveTuningModelId(model).toLowerCase()
      if (tuningModel !== model.toLowerCase() && capableModels.includes(tuningModel)) {
        return buildModelVisibilityCondition(model, true)
      }
    }
    return { field: 'model', value: capableModels }
  }
}

/**
 * Get the API key condition for provider credential subblocks.
 * Handles hosted vs self-hosted environments and excludes providers that don't need API key.
 */
export function getApiKeyCondition() {
  return (values?: Record<string, unknown>) => {
    const model = typeof values?.model === 'string' ? values.model : ''
    const shouldShow = shouldRequireApiKeyForModel(model) || keepsOwnAzureCredentials(model, values)
    return buildModelVisibilityCondition(model, shouldShow)
  }
}

/**
 * An Azure block that holds its own endpoint, version or key keeps its API Key field where the
 * deployment supplies Azure, so the key it signs with is never swapped for the deployment's.
 */
function keepsOwnAzureCredentials(
  model: string,
  values: Record<string, unknown> | undefined
): boolean {
  if (!getDeploymentShape().azureConfigured) return false
  const provider = findProviderFromModel(model.trim())
  if (provider !== 'azure-openai' && provider !== 'azure-anthropic') return false
  return holdsOwnDeploymentSuppliedCredential('azureConfigured', values)
}

/**
 * Whether the API Key field must be filled where it shows. A provider that runs on the workspace's
 * BYOK key ({@link runsOnWorkspaceKey}) needs nothing typed here; the field stays visible, and a
 * key typed into it is used when the workspace has no BYOK key. A run with no key anywhere fails
 * with `MissingApiKeyError`, which names both places.
 */
export function getApiKeyRequiredCondition() {
  return (values?: Record<string, unknown>) => {
    const model = typeof values?.model === 'string' ? values.model : ''
    // A reference after the namespace still names its provider; a bare reference names none.
    const literalProvider = model && !containsReference(model.split('/')[0])
    const provider = literalProvider ? findConfiguredModelProvider(model) : null
    if (provider && runsOnWorkspaceKey(provider, getDeploymentShape().hosted)) {
      return { field: 'model', value: model, not: true }
    }
    return REQUIRED_WHERE_SHOWN
  }
}

/**
 * Visibility condition for the Cohere reranker API key field on the Knowledge block.
 * Hidden on hosted Sim (platform supplies the key via workspace BYOK or rotating env keys)
 * and on self-hosted deployments whose server holds `COHERE_API_KEY` (or
 * `COHERE_API_KEY_1/2/3`), which the deployment shape reports as `cohereConfigured`.
 * Otherwise shown (and required) whenever reranking is enabled for a search operation,
 * mirroring the agent block's `getApiKeyCondition` pattern.
 */
export function getCohereRerankerApiKeyCondition() {
  return () => {
    const { hosted, cohereConfigured } = getDeploymentShape()
    if (hosted || cohereConfigured) {
      return { field: 'operation', value: '__never_show__' }
    }
    return {
      field: 'operation',
      value: 'search',
      and: { field: 'rerankerEnabled', value: true },
    }
  }
}

/**
 * Whether `model` can only run with credentials that live on the block beyond an
 * API key: a Vertex credential, Bedrock AWS keys, or an Azure endpoint,
 * unless the deployment supplies them server-side (the same deployment-shape
 * facts that hide those fields). The fields render only while the block's own
 * `model` is in that provider family, so nothing outside the family can inherit them.
 */
export function requiresProviderFamilyCredentials(model: string): boolean {
  return providerRequiresFamilyCredentials(findProviderFromModel(model.trim()))
}

/**
 * The provider-keyed half of {@link requiresProviderFamilyCredentials}, for a
 * caller that has already resolved the provider and must not pay for a second
 * catalog scan.
 */
export function providerRequiresFamilyCredentials(provider: string | null | undefined): boolean {
  if (provider === 'vertex') return true
  if (provider === 'bedrock') return getDeploymentShape().bedrockDeploymentCredentials !== true
  if (provider === 'azure-openai' || provider === 'azure-anthropic') {
    return !getDeploymentShape().azureConfigured
  }
  return false
}

function getModelProviderCondition(...providerIds: ProviderId[]) {
  return (values?: Record<string, unknown>) => {
    const model = typeof values?.model === 'string' ? values.model : ''
    const provider = findProviderFromModel(model.trim())
    return buildModelVisibilityCondition(model, provider !== null && providerIds.includes(provider))
  }
}

/**
 * Whether a block's Bedrock call signs with a saved AWS credential. The one rule
 * behind both the fields a block shows and serializes and the credential its
 * call uses: only an explicit `bedrockAuthMode: 'credential'` selects one, so a
 * block saved before the mode existed (no `bedrockAuthMode`) keeps its access keys.
 */
function usesSavedBedrockCredential(values: { bedrockAuthMode?: unknown } | undefined): boolean {
  return values?.bedrockAuthMode === 'credential'
}

/**
 * Bedrock fields shown for one AWS authentication mode, decided by
 * {@link usesSavedBedrockCredential}. Like {@link getModelProviderCondition}, the
 * answer is folded into a single `model` clause.
 */
function getBedrockAuthModeCondition(mode: 'access_keys' | 'credential') {
  return (values?: Record<string, unknown>) => {
    const model = typeof values?.model === 'string' ? values.model : ''
    return buildModelVisibilityCondition(
      model,
      findProviderFromModel(model.trim()) === 'bedrock' &&
        usesSavedBedrockCredential(values) === (mode === 'credential')
    )
  }
}

/**
 * The saved AWS credential ID a block's Bedrock call signs with, or undefined
 * when the block uses access keys (see {@link usesSavedBedrockCredential}). A
 * block set to a saved credential whose ID resolves blank (an empty reference)
 * is refused, so its call never falls back to inline keys or the deployment's
 * own AWS credentials.
 */
export function getSelectedBedrockCredential(values: {
  bedrockAuthMode?: unknown
  bedrockCredential?: unknown
}): string | undefined {
  if (!usesSavedBedrockCredential(values)) return undefined
  const credentialId =
    typeof values.bedrockCredential === 'string' ? values.bedrockCredential.trim() : ''
  if (credentialId) return credentialId
  throw new Error(
    'Select an AWS credential for Bedrock, or switch AWS Authentication to access keys'
  )
}

/**
 * The Bedrock fields of {@link getProviderCredentialSubBlocks}. With
 * `savedCredential`, an AWS Authentication choice swaps the access keys for a
 * saved AWS credential; without it the block keeps its access keys alone.
 */
function getBedrockCredentialSubBlocks(savedCredential: boolean): SubBlockConfig[] {
  const accessKeyCondition = savedCredential
    ? getBedrockAuthModeCondition('access_keys')
    : getModelProviderCondition('bedrock')
  const savedCredentialSubBlocks: SubBlockConfig[] = [
    {
      id: 'bedrockAuthMode',
      title: 'AWS Authentication',
      type: 'dropdown',
      options: [
        { label: 'Access keys', id: 'access_keys' },
        { label: 'Saved AWS credential', id: 'credential' },
      ],
      value: () => 'access_keys',
      connectionDroppable: false,
      condition: getModelProviderCondition('bedrock'),
    },
    {
      id: 'bedrockCredential',
      title: 'AWS Credential',
      type: 'oauth-input',
      serviceId: 'aws',
      canonicalParamId: 'bedrockCredential',
      credentialKind: 'service-account',
      mode: 'basic',
      placeholder: 'Select AWS credential',
      required: true,
      condition: getBedrockAuthModeCondition('credential'),
    },
    {
      id: 'bedrockManualCredential',
      title: 'AWS Credential',
      type: 'short-input',
      canonicalParamId: 'bedrockCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
      condition: getBedrockAuthModeCondition('credential'),
    },
  ]
  return [
    ...(savedCredential ? savedCredentialSubBlocks : []),
    {
      id: 'bedrockAccessKeyId',
      title: 'AWS Access Key ID',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your AWS Access Key ID',
      connectionDroppable: false,
      required: true,
      hideWhenDeploymentSupplies: 'bedrockDeploymentCredentials',
      condition: accessKeyCondition,
    },
    {
      id: 'bedrockSecretKey',
      title: 'AWS Secret Access Key',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your AWS Secret Access Key',
      connectionDroppable: false,
      required: true,
      hideWhenDeploymentSupplies: 'bedrockDeploymentCredentials',
      condition: accessKeyCondition,
    },
    {
      id: 'bedrockRegion',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'us-east-1',
      connectionDroppable: false,
      condition: getModelProviderCondition('bedrock'),
    },
  ]
}

/**
 * Returns the standard provider credential subblocks used by LLM-based blocks.
 * This includes: Vertex AI OAuth, API Key, Azure (OpenAI + Anthropic), Vertex AI config, and Bedrock config.
 *
 * Pass `bedrockSavedCredential` only from a block that forwards
 * {@link getSelectedBedrockCredential} to its Bedrock call and spreads
 * {@link BEDROCK_SAVED_CREDENTIAL_INPUTS}; any other block keeps Bedrock access keys only.
 *
 * Usage: Spread into your block's subBlocks array after block-specific fields
 */
export function getProviderCredentialSubBlocks(
  options: { bedrockSavedCredential?: boolean } = {}
): SubBlockConfig[] {
  return [
    {
      id: 'vertexCredential',
      title: 'Google Cloud Account',
      type: 'oauth-input',
      serviceId: 'vertex-ai',
      canonicalParamId: 'vertexCredential',
      credentialKind: 'any',
      mode: 'basic',
      requiredScopes: getScopesForService('vertex-ai'),
      placeholder: 'Select Google Cloud account',
      required: true,
      condition: getModelProviderCondition('vertex'),
    },
    {
      id: 'vertexManualCredential',
      title: 'Google Cloud Account',
      type: 'short-input',
      canonicalParamId: 'vertexCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
      condition: getModelProviderCondition('vertex'),
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your API key',
      password: true,
      connectionDroppable: false,
      required: getApiKeyRequiredCondition(),
      condition: getApiKeyCondition(),
    },
    {
      id: 'azureEndpoint',
      title: 'Azure Endpoint',
      type: 'short-input',
      password: true,
      placeholder: 'https://your-resource.services.ai.azure.com',
      connectionDroppable: false,
      hideWhenDeploymentSupplies: 'azureConfigured',
      condition: getModelProviderCondition('azure-openai', 'azure-anthropic'),
    },
    {
      id: 'azureApiVersion',
      title: 'Azure API Version',
      type: 'short-input',
      placeholder: 'Enter API version',
      connectionDroppable: false,
      hideWhenDeploymentSupplies: 'azureConfigured',
      condition: getModelProviderCondition('azure-openai', 'azure-anthropic'),
    },
    {
      id: 'vertexProject',
      title: 'Vertex AI Project',
      type: 'short-input',
      password: true,
      placeholder: 'your-gcp-project-id',
      connectionDroppable: false,
      required: true,
      condition: getModelProviderCondition('vertex'),
    },
    {
      id: 'vertexLocation',
      title: 'Vertex AI Location',
      type: 'short-input',
      placeholder: 'global',
      connectionDroppable: false,
      required: true,
      condition: getModelProviderCondition('vertex'),
    },
    ...getBedrockCredentialSubBlocks(options.bedrockSavedCredential ?? false),
  ]
}

/**
 * Returns the standard input definitions for provider credentials.
 * Use this in your block's inputs definition.
 */
export const PROVIDER_CREDENTIAL_INPUTS = {
  apiKey: { type: 'string', description: 'Provider API key' },
  azureEndpoint: { type: 'string', description: 'Azure endpoint URL' },
  azureApiVersion: { type: 'string', description: 'Azure API version' },
  vertexProject: { type: 'string', description: 'Google Cloud project ID for Vertex AI' },
  vertexLocation: { type: 'string', description: 'Google Cloud location for Vertex AI' },
  vertexCredential: {
    type: 'string',
    description:
      'Google Cloud credential ID for Vertex AI (OAuth account or Google service account)',
  },
  bedrockAccessKeyId: { type: 'string', description: 'AWS Access Key ID for Bedrock' },
  bedrockSecretKey: { type: 'string', description: 'AWS Secret Access Key for Bedrock' },
  bedrockRegion: { type: 'string', description: 'AWS region for Bedrock' },
} as const

/**
 * Input definitions for a saved AWS credential on Bedrock. Spread only by a
 * block that also passes `bedrockSavedCredential` to
 * {@link getProviderCredentialSubBlocks} and forwards the credential to its call.
 */
export const BEDROCK_SAVED_CREDENTIAL_INPUTS = {
  bedrockAuthMode: {
    type: 'string',
    description: "How Bedrock authenticates: 'access_keys' (default) or 'credential'",
  },
  bedrockCredential: {
    type: 'string',
    description:
      "Saved AWS credential ID for Bedrock, used instead of access keys when bedrockAuthMode is 'credential'",
  },
} as const

/**
 * Create a versioned tool selector from an existing tool selector.
 *
 * This is useful for `*_v2` blocks where the operation UI remains the same, but
 * the underlying tool IDs are suffixed (e.g. `cursor_launch_agent` -> `cursor_launch_agent_v2`).
 *
 * @example
 * tools: {
 *   config: {
 *     tool: createVersionedToolSelector({
 *       baseToolSelector: (params) => params.operation,
 *       suffix: '_v2',
 *       fallbackToolId: 'cursor_launch_agent_v2',
 *     }),
 *   },
 * }
 */
export function createVersionedToolSelector<TParams extends Record<string, any>>(args: {
  baseToolSelector: (params: TParams) => string
  suffix: `_${string}`
  fallbackToolId: string
}): (params: TParams) => string {
  const { baseToolSelector, suffix, fallbackToolId } = args

  return (params: TParams) => {
    try {
      const baseToolId = baseToolSelector(params)
      if (!baseToolId || typeof baseToolId !== 'string') return fallbackToolId
      return baseToolId.endsWith(suffix) ? baseToolId : `${baseToolId}${suffix}`
    } catch {
      return fallbackToolId
    }
  }
}

interface ParseOptionalNumberInputOptions {
  integer?: boolean
  max?: number
  min?: number
}

/**
 * Parses an optional JSON-capable block input value.
 * Returns `undefined` for empty values and throws a helpful error for invalid JSON strings.
 */
export function parseOptionalJsonInput<T = unknown>(value: unknown, label: string): T | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length === 0) {
      return undefined
    }

    try {
      return JSON.parse(trimmed) as T
    } catch (error) {
      throw new Error(`Invalid JSON for ${label}: ${toError(error).message}`)
    }
  }

  return value as T
}

interface DropdownOption {
  label: string
  id: string
}

/**
 * The option an optional dropdown on an update operation leads with, so someone who picked a value
 * can return to leaving the provider's value alone. An untouched optional field is already unset;
 * the `''` it stores also stays valid for blocks saved with "No change" chosen.
 */
export const NO_CHANGE_OPTION: DropdownOption = { label: 'No change', id: '' }

/**
 * Options for an optional dropdown that create and update operations share. A known
 * `seedingOperations` operation lists `options` alone; any other operation leads with "No change".
 * Called without values (Copilot validation, catalogs), "No change" goes last so the listed default
 * stays first. A create default is declared separately, with `defaultFor`, and the field takes
 * `dependsOn: ['operation']` so switching the operation resets it.
 */
export function noChangeOptionsUnless(
  seedingOperations: readonly string[],
  options: readonly DropdownOption[]
): (params?: { values: Record<string, unknown> }) => DropdownOption[] {
  return (params) => {
    if (!params) return [...options, NO_CHANGE_OPTION]
    const operation = params.values.operation
    return typeof operation === 'string' && seedingOperations.includes(operation)
      ? [...options]
      : [NO_CHANGE_OPTION, ...options]
  }
}

/**
 * A default that applies only on the listed operations, for a field that create and update
 * operations share: a create gets `value`, and an update leaves the field unset so it does not
 * overwrite the provider's value. Use it as a field's `value` or `fillWhenShown`, and give the field
 * `dependsOn: ['operation']` so switching the operation resets it (`blocks.test.ts` checks this).
 */
export function defaultFor<T extends string | number | boolean>(
  operations: readonly string[],
  value: T
): (params?: Record<string, unknown>) => T | undefined {
  return (params) => {
    const operation = params?.operation
    return typeof operation === 'string' && operations.includes(operation) ? value : undefined
  }
}

const COLUMN_SELECTION_LABEL = 'Columns to Return'

function parseColumnSelection(raw: unknown): string[] | undefined {
  const parsed = parseOptionalJsonInput<unknown>(raw, COLUMN_SELECTION_LABEL)
  if (parsed === undefined || parsed === null) return undefined
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid ${COLUMN_SELECTION_LABEL}: expected a list of column ids or names`)
  }
  if (parsed.length === 0) return undefined
  const columns = parsed.map((column) => (typeof column === 'string' ? column.trim() : ''))
  if (columns.some((column) => column.length === 0)) {
    throw new Error(
      `Invalid ${COLUMN_SELECTION_LABEL}: every entry must be a non-empty column id or name`
    )
  }
  return columns
}

/**
 * Resolves a Table block's "Columns to Return" for a query. The canvas selection wins; a
 * model-supplied `columns` (Agent tool use) is the fallback, so an empty canvas value does not
 * clobber it. Only an absent value (`undefined`, `null`, `''`, or `[]`) means "all columns";
 * anything else must be a list of column ids/names, and a malformed value fails fast rather than
 * silently widening a deliberately narrowed query. A JSON string is accepted because an
 * agent-authored block config serializes arrays that way.
 */
export function resolveTableColumnSelection(params: {
  outputColumns?: unknown
  columns?: unknown
}): string[] | undefined {
  return parseColumnSelection(params.outputColumns) ?? parseColumnSelection(params.columns)
}

/** The Table blocks' "Columns to Return" picker, shown for Query Rows. */
export const TABLE_OUTPUT_COLUMNS_SUBBLOCK: SubBlockConfig = {
  id: 'outputColumns',
  title: COLUMN_SELECTION_LABEL,
  type: 'dropdown',
  selectorKey: 'table.outputColumns',
  multiSelect: true,
  searchable: true,
  preserveLabelCase: true,
  placeholder: 'All columns',
  description: 'Only include these columns in each returned row. Leave empty for all columns.',
  dependsOn: { any: ['tableSelector', 'manualTableId'] },
  condition: { field: 'operation', value: 'query_rows' },
}

/**
 * The `ignoredColumns` output of the Table blocks: present on every operation that writes row
 * data, which drops a key naming no column instead of failing.
 */
export const TABLE_IGNORED_COLUMNS_OUTPUT = {
  type: 'array',
  description: IGNORED_COLUMNS_OUTPUT.description,
  condition: {
    field: 'operation',
    value: ['insert_row', 'batch_insert_rows', 'upsert_row', 'update_row', 'update_rows_by_filter'],
  },
} satisfies OutputFieldDefinition

/**
 * One row as the Table blocks output it (`presentNamedTableRow` and `presentNamedTableQueryRow`
 * in `lib/internal/table/presentation.ts`): its cells sit under `data`, keyed by column name.
 */
const TABLE_ROW_PROPERTIES = {
  id: { type: 'string', description: 'Row ID' },
  data: { type: 'json', description: 'The row’s cells, keyed by column name' },
  position: { type: 'number', description: 'Row position in the table' },
  orderKey: { type: 'string', description: 'Sort key (query and insert results only)' },
  executions: {
    type: 'json',
    description: 'Workflow run state per column group (query and insert results only)',
  },
  createdAt: { type: 'string', description: 'ISO timestamp when the row was created' },
  updatedAt: { type: 'string', description: 'ISO timestamp when the row was last updated' },
} satisfies Record<string, OutputFieldDefinition>

/** The `row` output of the Table blocks: a cell reads as `row.data.<column>`. */
export const TABLE_ROW_OUTPUT = {
  type: 'json',
  description: 'The row: its cells are row.data.<column name>',
  condition: {
    field: 'operation',
    value: ['get_row', 'insert_row', 'upsert_row', 'update_row'],
  },
  properties: TABLE_ROW_PROPERTIES,
} satisfies OutputFieldDefinition

/** The `rows` output of the Table blocks: a cell reads as `rows[i].data.<column>`. */
export const TABLE_ROWS_OUTPUT = {
  type: 'array',
  description: 'The rows: a cell is rows[i].data.<column name>',
  condition: { field: 'operation', value: ['query_rows', 'batch_insert_rows'] },
  items: { type: 'json', properties: TABLE_ROW_PROPERTIES },
} satisfies OutputFieldDefinition

/** Block input entry for {@link TABLE_OUTPUT_COLUMNS_SUBBLOCK}. */
export const TABLE_OUTPUT_COLUMNS_INPUT = {
  type: 'array',
  description: 'Table columns to include in each queried row; omit for all columns',
} as const

/**
 * Parses an optional numeric block input value.
 * Returns `undefined` for empty values and throws when the provided value is not a valid number.
 */
export function parseOptionalNumberInput(
  value: unknown,
  label: string,
  options: ParseOptionalNumberInputOptions = {}
): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  let parsed: number

  if (typeof value === 'number') {
    parsed = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length === 0) {
      return undefined
    }

    parsed = Number(trimmed)
  } else {
    throw new Error(`Invalid number for ${label}: expected a valid number.`)
  }

  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid number for ${label}: expected a valid number.`)
  }

  if (options.integer && !Number.isInteger(parsed)) {
    throw new Error(`Invalid number for ${label}: expected an integer.`)
  }

  if (options.min != null && parsed < options.min) {
    throw new Error(`${label} must be at least ${options.min}.`)
  }

  if (options.max != null && parsed > options.max) {
    throw new Error(`${label} must be at most ${options.max}.`)
  }

  return parsed
}

/**
 * Whether a block's `tools.config.params` mapper is running for a tool call (agent, Pi, Human v2),
 * whose model-supplied args arrive under the tool's own param names. The canvas calls the mapper
 * with no context, where those raw keys can hold a value stored for another operation.
 */
export function isToolCall(context: BlockToolParamsContext | undefined): boolean {
  return Boolean(context?.operation)
}

/** `value` on a tool call, `undefined` on the canvas (see {@link isToolCall}). */
export function toolCallArg<T>(
  context: BlockToolParamsContext | undefined,
  value: T
): T | undefined {
  return isToolCall(context) ? value : undefined
}

/**
 * A block-only field's value, or, when that field is blank (`undefined`, `null` or `''`), the
 * model's arg under the tool's own param name on a tool call (see {@link toolCallArg}).
 */
export function blockFieldOrToolArg(
  context: BlockToolParamsContext | undefined,
  blockValue: unknown,
  toolValue: unknown
): unknown {
  return blockValue === undefined || blockValue === null || blockValue === ''
    ? toolCallArg(context, toolValue)
    : blockValue
}

/**
 * Runs a mapper body, and on a tool call turns any failure into a {@link ToolCallParamsError} with
 * the generic message. Agent tool calls fail on any mapper error already; this also stops paths
 * that otherwise run the raw params (a Human-in-the-loop notification tool), for mappers whose raw
 * params would be unsafe to run. The original error stays on `cause` for server logs; the canvas
 * rethrows it unchanged.
 */
export function failToolCallOnError<T>(
  context: BlockToolParamsContext | undefined,
  map: () => T
): T {
  try {
    return map()
  } catch (error) {
    if (!isToolCall(context) || error instanceof ToolCallParamsError) throw error
    throw new ToolCallParamsError(TOOL_CALL_PARAMS_REJECTED_MESSAGE, { cause: error })
  }
}

/**
 * The operation a block's `tools.config.params` mapper runs for. A tool call passes it only in
 * `context`: a stored tool row keeps its operation outside its params, and a tool that declares its
 * own `operation` param (Slack `edit_canvas`) gets the model's value there. The canvas passes no
 * context, so the block's serialized `operation` input is used. Returns `''` when neither supplies
 * one, so a default needs `||`, not `??`.
 */
export function mapperOperation(
  params: { operation?: unknown },
  context: BlockToolParamsContext | undefined
): string {
  if (context?.operation) return context.operation
  return typeof params.operation === 'string' ? params.operation : ''
}

/**
 * Parses an optional boolean block input value.
 * Returns `undefined` for empty or unrecognized values.
 */
export function parseOptionalBooleanInput(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number') {
    return value !== 0
  }

  if (typeof value !== 'string') {
    return undefined
  }

  const normalized = value.trim().toLowerCase()
  if (normalized.length === 0) {
    return undefined
  }

  if (normalized === 'true' || normalized === '1') {
    return true
  }

  if (normalized === 'false' || normalized === '0') {
    return false
  }

  return undefined
}

const DEFAULT_MULTIPLE_FILES_ERROR =
  'File reference must be a single file, not an array. Use <block.files[0]> to select one file.'

/**
 * Normalizes file input from block params to a consistent format.
 * Handles the case where template resolution JSON.stringify's arrays/objects
 * when they're placed in short-input fields (advanced mode).
 *
 * @param fileParam - The file parameter which could be:
 *   - undefined/null (no files)
 *   - An array of file objects (basic mode or properly resolved)
 *   - A single file object
 *   - A JSON string of file(s) (from advanced mode template resolution)
 * @param options.single - If true, returns single file object and throws if multiple provided
 * @param options.errorMessage - Custom error message when single is true and multiple files provided
 * @returns Normalized file(s), or undefined if no files
 */
export function normalizeFileInput(
  fileParam: unknown,
  options: { single: true; errorMessage?: string }
): object | undefined
export function normalizeFileInput(
  fileParam: unknown,
  options?: { single?: false }
): object[] | undefined
export function normalizeFileInput(
  fileParam: unknown,
  options?: { single?: boolean; errorMessage?: string }
): object | object[] | undefined {
  if (!fileParam) return undefined

  if (typeof fileParam === 'string') {
    try {
      fileParam = JSON.parse(fileParam)
    } catch {
      return undefined
    }
  }

  let files: object[] | undefined

  if (Array.isArray(fileParam)) {
    files = fileParam.length > 0 ? fileParam : undefined
  } else if (typeof fileParam === 'object' && fileParam !== null) {
    files = [fileParam]
  }

  if (!files) return undefined

  if (options?.single) {
    if (files.length > 1) {
      throw new Error(options.errorMessage ?? DEFAULT_MULTIPLE_FILES_ERROR)
    }
    return files[0]
  }

  return files
}

/**
 * Shared wand configuration for the Response Format code subblock.
 * Used by Agent and Mothership blocks.
 */
export const RESPONSE_FORMAT_WAND_CONFIG = {
  enabled: true,
  maintainHistory: true,
  prompt: `You are an expert programmer specializing in creating JSON schemas according to a specific format.
Generate ONLY the JSON schema based on the user's request.
The output MUST be a single, valid JSON object, starting with { and ending with }.
The JSON object MUST have the following top-level properties: 'name' (string), 'description' (string), 'strict' (boolean, usually true), and 'schema' (object).
The 'schema' object must define the structure and MUST contain 'type': 'object', 'properties': {...}, 'additionalProperties': false, and 'required': [...].
Inside 'properties', use standard JSON Schema properties (type, description, enum, items for arrays, etc.).

Current schema: {context}

Do not include any explanations, markdown formatting, or other text outside the JSON object.

Valid Schema Examples:

Example 1:
{
    "name": "reddit_post",
    "description": "Fetches the reddit posts in the given subreddit",
    "strict": true,
    "schema": {
        "type": "object",
        "properties": {
            "title": {
                "type": "string",
                "description": "The title of the post"
            },
            "content": {
                "type": "string",
                "description": "The content of the post"
            }
        },
        "additionalProperties": false,
        "required": [ "title", "content" ]
    }
}

Example 2:
{
    "name": "get_weather",
    "description": "Fetches the current weather for a specific location.",
    "strict": true,
    "schema": {
        "type": "object",
        "properties": {
            "location": {
                "type": "string",
                "description": "The city and state, e.g., San Francisco, CA"
            },
            "unit": {
                "type": "string",
                "description": "Temperature unit",
                "enum": ["celsius", "fahrenheit"]
            }
        },
        "additionalProperties": false,
        "required": ["location", "unit"]
    }
}

Example 3 (Array Input):
{
    "name": "process_items",
    "description": "Processes a list of items with specific IDs.",
    "strict": true,
    "schema": {
        "type": "object",
        "properties": {
            "item_ids": {
                "type": "array",
                "description": "A list of unique item identifiers to process.",
                "items": {
                    "type": "string",
                    "description": "An item ID"
                }
            },
            "processing_mode": {
                "type": "string",
                "description": "The mode for processing",
                "enum": ["fast", "thorough"]
            }
        },
        "additionalProperties": false,
        "required": ["item_ids", "processing_mode"]
    }
}
`,
  placeholder: 'Describe the JSON schema structure you need...',
  generationType: 'json-schema' as const,
}
