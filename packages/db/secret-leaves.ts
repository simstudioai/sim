import { isSealed } from '@sim/security/encryption'
import { isRecordLike } from '@sim/utils/object'
import { isLiteralSecretValue } from '@sim/utils/workflow-references'
import {
  BLOCK_SECRET_FIELDS,
  UNAMBIGUOUS_SECRET_IDS,
  WEBHOOK_CONFIG_SECRET_KEYS,
} from './secret-fields.generated'

/**
 * Where each sealed JSON column keeps the values people type into secret fields:
 * - `subBlocks`: a block's draft fields (`{ [id]: { id, type, value } }`), without its block type.
 * - `workflowState`: a whole workflow (`{ blocks: { [id]: { type, subBlocks } } }`).
 * - `pausedSnapshot`: a paused run (`{ snapshot: '<JSON>' }`), whose serialized workflow lists
 *   `blocks: [{ metadata: { id: <type> }, config: { params } }]`.
 * - `webhookConfig`: a trigger's provider config, keyed by its fields.
 */
export type SecretLeafShape = 'subBlocks' | 'workflowState' | 'pausedSnapshot' | 'webhookConfig'

type SealLeaf = (value: unknown) => string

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

/** Seals `value` when it is a literal secret not already sealed; otherwise returns it as is. */
function sealIfLiteral(value: unknown, sealLeaf: SealLeaf): unknown {
  if (typeof value === 'string' && isSealed(value)) return value
  return isLiteralSecretValue(value) ? sealLeaf(value) : value
}

/** A tool-input value (an array of `{ type, params }`) with each tool's secret params sealed. */
function sealToolInput(value: unknown, sealLeaf: SealLeaf): unknown {
  if (!Array.isArray(value)) return value
  return value.map((tool) => {
    if (!isRecordLike(tool) || !isRecordLike(tool.params)) return tool
    const ids = BLOCK_SECRET_FIELDS[String(tool.type)]?.secretIds
    if (!ids) return tool
    const params = { ...tool.params }
    for (const id of ids) if (id in params) params[id] = sealIfLiteral(params[id], sealLeaf)
    return { ...tool, params }
  })
}

/** A model fallback list (rows of `{ model, apiKey }`) with each row's key sealed. */
function sealFallbackList(value: unknown, sealLeaf: SealLeaf): unknown {
  if (!Array.isArray(value)) return value
  return value.map((row) =>
    isRecordLike(row) && 'apiKey' in row
      ? { ...row, apiKey: sealIfLiteral(row.apiKey, sealLeaf) }
      : row
  )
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
  const fields = typeof blockType === 'string' ? BLOCK_SECRET_FIELDS[blockType] : undefined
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
  const sealed: Record<string, unknown> = {}
  for (const [id, field] of Object.entries(subBlocks)) {
    if (!isRecordLike(field) || !('value' in field)) {
      sealed[id] = field
      continue
    }
    const value = sealFieldValue(id, field.type, field.value, blockType, sealLeaf)
    sealed[id] = value === field.value ? field : { ...field, value }
  }
  return sealed
}

function sealWorkflowState(state: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(state) || !isRecordLike(state.blocks)) return state
  const blocks: Record<string, unknown> = {}
  for (const [id, block] of Object.entries(state.blocks)) {
    blocks[id] =
      isRecordLike(block) && isRecordLike(block.subBlocks)
        ? { ...block, subBlocks: sealSubBlocks(block.subBlocks, block.type, sealLeaf) }
        : block
  }
  return { ...state, blocks }
}

function sealSerializedWorkflow(workflow: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(workflow) || !Array.isArray(workflow.blocks)) return workflow
  const blocks = workflow.blocks.map((block) => {
    if (!isRecordLike(block) || !isRecordLike(block.config) || !isRecordLike(block.config.params)) {
      return block
    }
    const blockType = isRecordLike(block.metadata) ? block.metadata.id : undefined
    const params: Record<string, unknown> = {}
    for (const [id, value] of Object.entries(block.config.params)) {
      params[id] = sealFieldValue(id, undefined, value, blockType, sealLeaf)
    }
    return { ...block, config: { ...block.config, params } }
  })
  return { ...workflow, blocks }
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

function sealWebhookConfig(config: unknown, sealLeaf: SealLeaf): unknown {
  if (!isRecordLike(config)) return config
  const sealed: Record<string, unknown> = { ...config }
  for (const key of Object.keys(config)) {
    if (WEBHOOK_KEYS.has(key)) sealed[key] = sealIfLiteral(config[key], sealLeaf)
  }
  return sealed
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
  }
}
