import { isRecordLike } from '@sim/utils/object'
import { findWorkflowReferenceTokens, isCredentialName } from '@sim/utils/workflow-references'
import {
  BLOCK_SECRET_FIELDS,
  type BlockSecretFields,
  SELECTORLESS_TRIGGER_SECRET_IDS,
  TRIGGER_SECRET_IDS,
  UNAMBIGUOUS_SECRET_IDS,
  WEBHOOK_CONFIG_SECRET_KEYS,
} from './secret-fields.generated'
import { registersItself, SELF_REGISTERED_SECRET_ID } from './self-registering-trigger'

/**
 * Where each sealed JSON column keeps the values people type into secret fields:
 * - `subBlocks`: a block's draft fields (`{ [id]: { id, type, value } }`), without its block type.
 * - `workflowState`: a whole workflow (`{ blocks: { [id]: { type, subBlocks } } }`).
 * - `pausedSnapshot`: a paused run (`{ snapshot: '<JSON>' }`), whose serialized workflow lists
 *   `blocks: [{ metadata: { id: <type> }, config: { params } }]`.
 * - `webhookConfig`: a trigger's provider config, keyed by its fields.
 * - `mcpHeaders`: an MCP server's request headers (`{ [name]: value }`), each one a secret position.
 */
export type SecretLeafShape =
  'subBlocks' | 'workflowState' | 'pausedSnapshot' | 'webhookConfig' | 'mcpHeaders'

/**
 * Seals one value; given a string that is already an envelope the column can open, it returns that
 * string unchanged (a value merely shaped like one is sealed like any other).
 */
type SealLeaf = (value: unknown) => unknown

const UNAMBIGUOUS = new Set(UNAMBIGUOUS_SECRET_IDS)
const WEBHOOK_KEYS = new Set(WEBHOOK_CONFIG_SECRET_KEYS)

/**
 * The ids sealed in a block of each registered type: its own secret fields plus the ids that are a
 * secret in every block. Any other type (removed, custom, unknown) seals only the latter.
 */
const SECRET_IDS_BY_TYPE = new Map(
  Object.entries(BLOCK_SECRET_FIELDS).map(([blockType, fields]) => [
    blockType,
    new Set([...UNAMBIGUOUS, ...fields.secretIds]),
  ])
)

/** The manifest entry of `blockType`, looked up as an own key so `toString` and kin are not types. */
function secretFieldsOf(blockType: unknown): BlockSecretFields | undefined {
  return typeof blockType === 'string' && Object.hasOwn(BLOCK_SECRET_FIELDS, blockType)
    ? BLOCK_SECRET_FIELDS[blockType]
    : undefined
}

function secretIdsOf(blockType: unknown): ReadonlySet<string> {
  return (typeof blockType === 'string' && SECRET_IDS_BY_TYPE.get(blockType)) || UNAMBIGUOUS
}

/**
 * Older agent drafts kept each tool param as its own field, `tools-tool-<n>-<param>`; one whose
 * param is a secret in every block holds a secret too.
 */
const FLATTENED_TOOL_PARAM = /^tools-tool-\d+-(.+)$/
function isFlattenedToolSecret(id: string): boolean {
  const param = FLATTENED_TOOL_PARAM.exec(id)?.[1]
  return param !== undefined && UNAMBIGUOUS.has(param)
}

/** Whether `text` is nothing but `{{ENV}}` references (and whitespace between them). */
function isEnvReferencesOnly(text: string): boolean {
  let rest = text
  for (const token of findWorkflowReferenceTokens(text)) {
    if (token.kind !== 'environment') return false
    rest = rest.replace(token.value, '')
  }
  return rest.trim() === ''
}

/**
 * Seals the value at a secret position. Everything but an empty value or text made only of
 * `{{ENV}}` references is sealed, including text that looks like a `<block.output>` reference
 * (`<S3cr3t>` is a valid password): reads open it before resolution, so sealing a real reference
 * changes nothing. `{{ENV}}`-only text stays readable because it holds no secret and the
 * secret-reference scan finds it by text. An envelope that opens is left as is (`SealLeaf`).
 */
function sealIfLiteral(value: unknown, sealLeaf: SealLeaf): unknown {
  return isLiteral(value) ? sealLeaf(value) : value
}

/** Whether a value at a secret position holds the secret itself: not empty, not only `{{ENV}}` text. */
function isLiteral(value: unknown): boolean {
  if (isBlank(value)) return false
  return typeof value !== 'string' || !isEnvReferencesOnly(value)
}

/** `record` with the values `seal` changes, or `record` itself when it changes none. */
function mapChanged<T>(
  record: Record<string, T>,
  seal: (key: string, value: T) => T
): Record<string, T> {
  let changed: Record<string, T> | undefined
  for (const [key, value] of Object.entries(record)) {
    const next = seal(key, value)
    if (next !== value) {
      changed ??= { ...record }
      changed[key] = next
    }
  }
  return changed ?? record
}

/** `items` with the items `seal` changes, or `items` itself when it changes none. */
function mapChangedArray<T>(items: T[], seal: (item: T) => T): T[] {
  let changed: T[] | undefined
  items.forEach((item, index) => {
    const next = seal(item)
    if (next !== item) {
      changed ??= [...items]
      changed[index] = next
    }
  })
  return changed ?? items
}

/**
 * A tool-input value (an array of `{ type, params }`) with each tool's secret params sealed: the
 * tool block's own secret fields and the ids that are a secret in every block, plus, for a tool
 * whose block declares no secret fields (custom, MCP), its credential-named params.
 */
function sealToolInput(value: unknown, sealLeaf: SealLeaf): unknown {
  if (!Array.isArray(value)) return value
  return mapChangedArray(value, (tool: unknown) => {
    if (!isRecordLike(tool) || !isRecordLike(tool.params)) return tool
    const registered = secretFieldsOf(tool.type) !== undefined
    const secretIds = secretIdsOf(tool.type)
    /** A tool with no registered block (custom, MCP) has no secret metadata: go by param name. */
    const isSecret = (id: string) => secretIds.has(id) || (!registered && isCredentialName(id))
    const params = mapChanged(tool.params, (id, param) =>
      isSecret(id) ? sealIfLiteral(param, sealLeaf) : param
    )
    return params === tool.params ? tool : { ...tool, params }
  })
}

/** A model fallback list (rows of `{ model, apiKey }`) with each row's key sealed. */
function sealFallbackList(value: unknown, sealLeaf: SealLeaf): unknown {
  if (!Array.isArray(value)) return value
  return mapChangedArray(value, (row: unknown) => {
    if (!isRecordLike(row) || !('apiKey' in row)) return row
    const apiKey = sealIfLiteral(row.apiKey, sealLeaf)
    return apiKey === row.apiKey ? row : { ...row, apiKey }
  })
}

/**
 * One field's value with its secrets sealed: the whole value of a secret field, each tool's secret
 * params in a tool input, each row's key in a fallback list.
 */
function sealFieldValue(
  id: string,
  uiType: unknown,
  value: unknown,
  blockType: unknown,
  sealLeaf: SealLeaf
): unknown {
  if (secretIdsOf(blockType).has(id) || isFlattenedToolSecret(id)) {
    return sealIfLiteral(value, sealLeaf)
  }
  if (id === LEGACY_TRIGGER_CONFIG_ID) return sealWebhookConfig(value, sealLeaf)
  const fields = secretFieldsOf(blockType)
  if (uiType === 'tool-input' || fields?.toolInputIds.includes(id)) {
    return sealToolInput(value, sealLeaf)
  }
  if (uiType === 'model-fallback-list' || fields?.fallbackListIds.includes(id)) {
    return sealFallbackList(value, sealLeaf)
  }
  return value
}

/**
 * A block's stored fields (`{ [id]: { id, type, value } }`) with their secrets sealed. `blockType`
 * names the block when the caller knows it; without it only the ids that are a secret in every
 * block are sealed.
 */
export function sealSubBlocks(subBlocks: unknown, blockType: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(subBlocks)) return subBlocks
  return mapChanged(subBlocks, (id, field) => {
    if (!isRecordLike(field) || !('value' in field)) return field
    const value = sealFieldValue(id, field.type, field.value, blockType, sealLeaf)
    return value === field.value ? field : { ...field, value }
  })
}

function sealWorkflowState(state: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(state) || !isRecordLike(state.blocks)) return state
  const blocks = mapChanged(state.blocks, (_id, block) => {
    if (!isRecordLike(block) || !isRecordLike(block.subBlocks)) return block
    const subBlocks = sealSubBlocks(block.subBlocks, block.type, sealLeaf)
    return subBlocks === block.subBlocks ? block : { ...block, subBlocks }
  })
  return blocks === state.blocks ? state : { ...state, blocks }
}

function sealSerializedWorkflow(workflow: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(workflow) || !Array.isArray(workflow.blocks)) return workflow
  const blocks = mapChangedArray(workflow.blocks, (block: unknown) => {
    if (!isRecordLike(block) || !isRecordLike(block.config) || !isRecordLike(block.config.params)) {
      return block
    }
    const blockType = isRecordLike(block.metadata) ? block.metadata.id : undefined
    const params = mapChanged(block.config.params, (id, value) =>
      sealFieldValue(id, undefined, value, blockType, sealLeaf)
    )
    return params === block.config.params
      ? block
      : { ...block, config: { ...block.config, params } }
  })
  return blocks === workflow.blocks ? workflow : { ...workflow, blocks }
}

/**
 * A paused run's stored seed (`{ snapshot: '<JSON>', triggerIds }`) with the secrets of its
 * serialized workflow sealed. The snapshot stays a JSON string, written back the way
 * `JSON.stringify` wrote it.
 */
function sealPausedSnapshot(seed: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(seed) || typeof seed.snapshot !== 'string') return seed
  let snapshot: unknown
  try {
    snapshot = JSON.parse(seed.snapshot)
  } catch {
    return seed
  }
  if (!isRecordLike(snapshot)) return seed
  const workflow = sealSerializedWorkflow(snapshot.workflow, sealLeaf)
  if (workflow === snapshot.workflow) return seed
  return { ...seed, snapshot: JSON.stringify({ ...snapshot, workflow }) }
}

/**
 * Older trigger drafts kept their whole provider config in one `triggerConfig` field, keyed like a
 * webhook's config.
 */
const LEGACY_TRIGGER_CONFIG_ID = 'triggerConfig'

/**
 * A trigger's setup script. No trigger config needs a copy of it, and a rendered one can carry the
 * trigger's secret in its text.
 */
const SETUP_SCRIPT_KEY = 'setupScript'

/** Where a webhook config keeps the config it replaced, which holds the same secret keys. */
const PREVIOUS_SUBSCRIPTION_KEY = 'previousSubscription'

/**
 * A webhook provider config with its secret keys sealed, including those of the replaced config
 * it keeps under `previousSubscription.providerConfig`. Other keys, which SQL may read by path,
 * stay as they are.
 */
function sealWebhookConfig(config: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(config)) return config
  return mapChanged(config, (key, value) => {
    if (WEBHOOK_KEYS.has(key)) return sealIfLiteral(value, sealLeaf)
    if (key !== PREVIOUS_SUBSCRIPTION_KEY || !isRecordLike(value)) return value
    const providerConfig = sealWebhookConfig(value.providerConfig, sealLeaf)
    return providerConfig === value.providerConfig ? value : { ...value, providerConfig }
  })
}

/** `value` with the literal secrets at its shape's secret positions sealed by `sealLeaf`. */
export function sealSecretLeaves(
  value: unknown,
  shape: SecretLeafShape,
  sealLeaf: SealLeaf
): unknown {
  switch (shape) {
    case 'subBlocks':
      return sealSubBlocks(value, undefined, sealLeaf)
    case 'workflowState':
      return sealWorkflowState(value, sealLeaf)
    case 'pausedSnapshot':
      return sealPausedSnapshot(value, sealLeaf)
    case 'webhookConfig':
      return sealWebhookConfig(value, sealLeaf)
    case 'mcpHeaders':
      return isRecordLike(value)
        ? mapChanged(value, (_, header) => sealIfLiteral(header, sealLeaf))
        : value
  }
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

/** The secret fields `triggerId` declares, or undefined when it names no registered trigger. */
function declaredSecretIds(triggerId: unknown): readonly string[] | undefined {
  return typeof triggerId === 'string' && Object.hasOwn(TRIGGER_SECRET_IDS, triggerId)
    ? TRIGGER_SECRET_IDS[triggerId]
    : undefined
}

/**
 * The secret fields a person could have typed into `config`, the trigger config a block keeps: the
 * ones declared by the trigger the block runs, and by the trigger the config names when it names one.
 *
 * A block with no trigger recorded and no field to pick one runs its only trigger, so its config must
 * fit what one such trigger declares. With such a field left blank the trigger is unknown, so nothing
 * counts as typed. Neither does a config holding a
 * secret its trigger does not declare: a registration, or another trigger, wrote that config.
 */
function typedConfigSecretIds(
  fieldValue: (id: string) => unknown,
  hasSelector: boolean,
  config: Record<string, unknown>
): readonly string[] {
  if (registersItself((id) => config[id])) return []
  const named = declaredSecretIds(config.triggerId)
  const declared =
    declaredSecretIds(fieldValue('selectedTriggerId')) ??
    declaredSecretIds(fieldValue('triggerId')) ??
    named
  const held = Object.keys(config).filter((key) => WEBHOOK_KEYS.has(key) && !isBlank(config[key]))
  const holdsOnly = (ids: readonly string[]) => held.every((key) => ids.includes(key))
  if (!declared) return hasSelector ? [] : (SELECTORLESS_TRIGGER_SECRET_IDS.find(holdsOnly) ?? [])
  const typed = named ? declared.filter((id) => named.includes(id)) : declared
  return holdsOnly(typed) ? typed : []
}

/**
 * A block's opened fields without the trigger secrets the editor used to copy into them from the
 * live webhook: the secrets inside `triggerConfig`, and a provider-issued signing secret in the
 * field a person would type one into. Its other settings stay, as some live nowhere else.
 *
 * Typed secrets are kept. Older drafts saved them in `triggerConfig` alone, so one stays there while
 * its own field is blank ({@link typedConfigSecretIds}). In a field, an issued secret is told apart
 * by the copy next to it: the editor wrote both from one webhook, so a field equal to the secret of
 * a config that registered itself was not typed.
 */
function withholdCopiedTriggerSecrets(subBlocks: unknown): unknown {
  if (!isRecordLike(subBlocks)) return subBlocks
  const copy = subBlocks[LEGACY_TRIGGER_CONFIG_ID]
  if (!isRecordLike(copy) || !isRecordLike(copy.value)) return subBlocks
  const config = copy.value
  const fieldValue = (id: string) => {
    const field = subBlocks[id]
    return isRecordLike(field) ? field.value : undefined
  }
  const typedIds = typedConfigSecretIds(fieldValue, 'selectedTriggerId' in subBlocks, config)
  const isWithheld = (key: string, value: unknown) => {
    if (key === PREVIOUS_SUBSCRIPTION_KEY || key === SETUP_SCRIPT_KEY) return true
    if (!WEBHOOK_KEYS.has(key) || !isLiteral(value)) return false
    return !(typedIds.includes(key) && isBlank(fieldValue(key)))
  }
  const entries = Object.entries(config)
  const kept = entries.filter(([key, value]) => !isWithheld(key, value))
  if (kept.length === entries.length) return subBlocks

  const field = subBlocks[SELF_REGISTERED_SECRET_ID]
  const issued = config[SELF_REGISTERED_SECRET_ID]
  const holdsIssuedSecret =
    registersItself((id) => config[id]) &&
    isLiteral(issued) &&
    isRecordLike(field) &&
    field.value === issued
  return {
    ...subBlocks,
    [LEGACY_TRIGGER_CONFIG_ID]: { ...copy, value: Object.fromEntries(kept) },
    ...(holdsIssuedSecret && { [SELF_REGISTERED_SECRET_ID]: { ...field, value: null } }),
  }
}

/** An opened column value without the trigger secrets the editor copied into its blocks. */
export function withholdCopiedSecrets(value: unknown, shape: SecretLeafShape): unknown {
  if (shape === 'subBlocks') return withholdCopiedTriggerSecrets(value)
  if (shape !== 'workflowState' || !isRecordLike(value) || !isRecordLike(value.blocks)) return value
  const blocks = mapChanged(value.blocks, (_id, block) => {
    if (!isRecordLike(block)) return block
    const subBlocks = withholdCopiedTriggerSecrets(block.subBlocks)
    return subBlocks === block.subBlocks ? block : { ...block, subBlocks }
  })
  return blocks === value.blocks ? value : { ...value, blocks }
}
