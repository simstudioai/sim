import { isTruthyEnv } from '@sim/utils/coerce'
import { isRecordLike, omit } from '@sim/utils/object'
import {
  buildCanonicalIndex,
  type CanonicalGroup,
  type CanonicalIndex,
  type CanonicalModeOverrides,
  getCanonicalValues,
  isCanonicalPair,
  isNonEmptyValue,
  reindexCanonicalModesByPosition,
  resolveCanonicalMode,
} from '@sim/workflow-code/catalog/canonical-index'
import { isEqual } from 'es-toolkit'
import { getDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getEnv } from '@/lib/core/config/env'
import type { SubBlockConfig } from '@/blocks/types'

interface TriggerVisibilityBlockConfig {
  category?: string
  triggers?: {
    enabled?: boolean
  }
}

export function parseDependsOn(dependsOn: SubBlockConfig['dependsOn']): {
  allFields: string[]
  anyFields: string[]
  allDependsOnFields: string[]
} {
  if (!dependsOn) {
    return { allFields: [], anyFields: [], allDependsOnFields: [] }
  }

  if (Array.isArray(dependsOn)) {
    return { allFields: dependsOn, anyFields: [], allDependsOnFields: dependsOn }
  }

  const allFields = dependsOn.all || []
  const anyFields = dependsOn.any || []
  return {
    allFields,
    anyFields,
    allDependsOnFields: [...allFields, ...anyFields],
  }
}

export function normalizeDependencyValue(rawValue: unknown): unknown {
  if (rawValue === null || rawValue === undefined) return null

  if (typeof rawValue === 'object') {
    if (Array.isArray(rawValue)) {
      if (rawValue.length === 0) return null
      return rawValue.map((item) => normalizeDependencyValue(item))
    }

    const record = rawValue as Record<string, unknown>
    if ('value' in record) return normalizeDependencyValue(record.value)
    if ('id' in record) return record.id

    return record
  }

  return rawValue
}

/**
 * Build a flat map of subblock values keyed by subblock id.
 */
export function buildSubBlockValues(
  subBlocks: Record<string, { value?: unknown } | null | undefined>
): Record<string, unknown> {
  return Object.entries(subBlocks).reduce<Record<string, unknown>>((acc, [key, subBlock]) => {
    acc[key] = subBlock?.value
    return acc
  }, {})
}

/**
 * The values a block's sub-block conditions read: its values plus, when set, its canonical mode
 * overrides under `__canonicalModes`, so a condition reads the active member of a basic/advanced
 * pair instead of guessing it from which member holds a value.
 */
export function withCanonicalModes(
  values: Record<string, unknown>,
  canonicalModes: CanonicalModeOverrides | undefined
): Record<string, unknown> {
  return canonicalModes ? { ...values, __canonicalModes: canonicalModes } : values
}

/**
 * The subblocks that define a block's canonical groups on the surface it is being rendered or
 * resolved on.
 *
 * A block that is both an action and a trigger holds ONE `subBlocks` array: its own fields plus
 * its trigger's, spread in after them. Those two sets routinely share a `canonicalParamId` while
 * using DIFFERENT ids — Webflow's `siteSelector`/`manualSiteId` (action) and `triggerSiteId`
 * (trigger) are all `siteId`. Indexed together they collapse into one group whose `basicId`
 * belongs to the other surface, so the trigger member matches neither `basicId` nor `advancedIds`
 * and every group-relative question about it answers wrong: {@link isSubBlockVisibleForMode} hides
 * it outright, and {@link resolveDependencyValue} answers with the dormant surface's stale value.
 *
 * The serializer is deliberately exempt and keeps the unscoped index: `shouldSerializeSubBlock`
 * drops the inactive surface's members BEFORE the canonical collapse reads them, so it resolves
 * against a value map the dormant surface cannot appear in. That filter-then-resolve ordering is
 * the whole reason execution has always been correct here. Every other caller resolves against the
 * block's FULL value map, so for them the scoping has to live in the index instead.
 *
 * Only the trigger surface is filtered. The action surface keeps the whole array because a trigger
 * member is already excluded by each caller's own trigger-mode filter, and because dropping it
 * would also drop the `canonicalIdBySubBlockId` entry that lets a legacy alias still resolve
 * through {@link resolveDependencyValue}. Mirrors `getSelectorContextSubBlocks`.
 */
export function getCanonicalSubBlocksForSurface(
  subBlocks: SubBlockConfig[],
  triggerSurface: boolean
): SubBlockConfig[] {
  if (!triggerSurface) return subBlocks
  return subBlocks.filter(shouldUseSubBlockForTriggerModeCanonicalIndex)
}

/** {@link buildCanonicalIndex} over {@link getCanonicalSubBlocksForSurface}'s active set. */
export function buildCanonicalIndexForSurface(
  subBlocks: SubBlockConfig[],
  triggerSurface: boolean
): CanonicalIndex {
  return buildCanonicalIndex(getCanonicalSubBlocksForSurface(subBlocks, triggerSurface))
}

/**
 * Builds default canonical mode overrides for a block's subblocks.
 * All canonical pairs default to `'basic'`.
 */
export function buildDefaultCanonicalModes(
  subBlocks: SubBlockConfig[]
): Record<string, 'basic' | 'advanced'> {
  const index = buildCanonicalIndex(subBlocks)
  const modes: Record<string, 'basic' | 'advanced'> = {}
  for (const group of Object.values(index.groupsById)) {
    if (isCanonicalPair(group)) {
      modes[group.canonicalId] = 'basic'
    }
  }
  return modes
}

/**
 * Resolve the ACTIVE canonical member's value for a group: the basic value in basic mode, the
 * advanced value in advanced mode (per {@link resolveCanonicalMode} - honoring an explicit
 * override, then the value heuristic). Strict: returns ONLY the active member's value with no
 * cross-mode fallback, so a dormant mode's stale value can never leak. The single source of truth
 * for "what value is live for this canonical pair" - use it instead of basic-first `||` /
 * `?? 'basic'` reads or last-write-wins scans.
 */
export function resolveActiveCanonicalValue(
  group: CanonicalGroup,
  values: Record<string, unknown>,
  overrides?: CanonicalModeOverrides
): unknown {
  const mode = resolveCanonicalMode(group, values, overrides)
  const { basicValue, advancedValue } = getCanonicalValues(group, values)
  return mode === 'advanced' ? advancedValue : basicValue
}

/**
 * {@link resolveActiveCanonicalValue} addressed by a canonical id or by a member's subblock id,
 * for a control that reads a SIBLING field without knowing whether that field is half of a pair.
 *
 * Strict like its namesake: a pair answers with its active member only, honoring an explicit
 * toggle, so a dormant half's stale value never scopes a control the run will not scope. A key
 * outside any group reads its own stored value. Contrast {@link resolveDependencyValue}, whose
 * cross-mode fallback exists for `dependsOn` gating and is wrong here.
 */
export function resolveActiveDependencyValue(
  dependencyKey: string,
  values: Record<string, unknown>,
  canonicalIndex: CanonicalIndex,
  overrides?: CanonicalModeOverrides
): unknown {
  const canonicalId =
    canonicalIndex.groupsById[dependencyKey]?.canonicalId ||
    canonicalIndex.canonicalIdBySubBlockId[dependencyKey]
  const group = canonicalId ? canonicalIndex.groupsById[canonicalId] : undefined
  if (!group) return values[dependencyKey]
  return resolveActiveCanonicalValue(group, values, overrides)
}

/**
 * {@link reindexCanonicalModesByPosition}, diffing `oldTools` against `newTools` by OBJECT
 * IDENTITY to derive the old-index -> new-index map. Callers must not clone the tool objects
 * they keep (only filter/splice/reorder the array itself) - a kept-but-cloned tool (e.g. a
 * `{ ...tool, someField: x }` spread) won't match its old reference and will be treated as
 * removed. Use {@link reindexCanonicalModesByPosition} directly when a caller's remap can
 * clone kept entries (fork/promote does, to rewrite a remapped id) and already knows each
 * surviving old index's new position by other means (e.g. tracking it during the same pass
 * that builds the new array, rather than post-hoc identity comparison).
 */
export function reindexToolCanonicalModes<T>(
  oldTools: readonly T[],
  newTools: readonly T[],
  overrides: CanonicalModeOverrides | undefined
): Record<string, 'basic' | 'advanced'> | undefined {
  const newIndexByRef = new Map(newTools.map((tool, index) => [tool, index]))
  const newIndexByOldIndex = new Map<number, number>()
  oldTools.forEach((tool, oldIndex) => {
    const newIndex = newIndexByRef.get(tool)
    if (newIndex !== undefined) newIndexByOldIndex.set(oldIndex, newIndex)
  })
  return reindexCanonicalModesByPosition(newIndexByOldIndex, overrides)
}

type ToolMatcher = (oldTool: unknown, newTool: unknown) => boolean

const isSameToolType: ToolMatcher = (oldTool, newTool) =>
  isRecordLike(oldTool) &&
  isRecordLike(newTool) &&
  typeof oldTool.type === 'string' &&
  oldTool.type === newTool.type

/** Drops `isExpanded`, editor UI state that serialized input may omit or default. */
function withoutExpandedState(tool: unknown): unknown {
  return isRecordLike(tool) ? omit(tool, ['isExpanded']) : tool
}

/**
 * {@link reindexCanonicalModesByPosition} for a tool array rewritten from serialized input (the
 * workflow edit API and Chat), where object identity is gone. Each rewritten tool claims an
 * unclaimed old tool with the same content, then any tool still unmatched claims an unclaimed
 * old tool of the same `type`, so a tool whose params were edited in place keeps its modes. Each
 * pass tries the same position before any other, so unmoved tools and identical duplicates keep
 * their own overrides. A tool left unmatched is new, and an old tool left unmatched was removed.
 */
export function reindexRewrittenToolCanonicalModes(
  oldTools: readonly unknown[],
  newTools: readonly unknown[],
  overrides: CanonicalModeOverrides | undefined
): Record<string, 'basic' | 'advanced'> | undefined {
  if (!overrides) return undefined

  const oldContents = oldTools.map(withoutExpandedState)
  const newContents = newTools.map(withoutExpandedState)
  const newIndexByOldIndex = new Map<number, number>()
  const matchedNewIndices = new Set<number>()

  for (const matches of [isEqual, isSameToolType] as ToolMatcher[]) {
    const isUnclaimedMatch = (oldIndex: number, newIndex: number) =>
      oldIndex < oldContents.length &&
      !newIndexByOldIndex.has(oldIndex) &&
      matches(oldContents[oldIndex], newContents[newIndex])
    const findSamePosition = (newIndex: number) =>
      isUnclaimedMatch(newIndex, newIndex) ? newIndex : -1
    const findAnyPosition = (newIndex: number) =>
      oldContents.findIndex((_, oldIndex) => isUnclaimedMatch(oldIndex, newIndex))

    for (const findOldIndex of [findSamePosition, findAnyPosition]) {
      newContents.forEach((_, newIndex) => {
        if (matchedNewIndices.has(newIndex)) return
        const oldIndex = findOldIndex(newIndex)
        if (oldIndex === -1) return
        newIndexByOldIndex.set(oldIndex, newIndex)
        matchedNewIndices.add(newIndex)
      })
    }
  }
  return reindexCanonicalModesByPosition(newIndexByOldIndex, overrides)
}

/**
 * True for the modes that make a field advanced-only when it is not part of a
 * canonical basic/advanced pair: a standalone `advanced` field, or a standalone
 * `trigger-advanced` field (an advanced option on a trigger block). Both are
 * hidden until the block-level advanced toggle is on.
 */
export function isStandaloneAdvancedMode(mode: SubBlockConfig['mode']): boolean {
  return mode === 'advanced' || mode === 'trigger-advanced'
}

/**
 * Check if any advanced-only or canonical advanced values are present. A standalone advanced
 * field still at its default (a switch left off) holds nothing the user set, so it doesn't count.
 */
export function hasAdvancedValues(
  subBlocks: SubBlockConfig[],
  values: Record<string, unknown>,
  canonicalIndex: CanonicalIndex
): boolean {
  const checkedCanonical = new Set<string>()

  for (const subBlock of subBlocks) {
    const canonicalId = canonicalIndex.canonicalIdBySubBlockId[subBlock.id]
    if (canonicalId) {
      const group = canonicalIndex.groupsById[canonicalId]
      if (group && isCanonicalPair(group) && !checkedCanonical.has(canonicalId)) {
        checkedCanonical.add(canonicalId)
        const { advancedValue } = getCanonicalValues(group, values)
        if (isNonEmptyValue(advancedValue)) return true
      }
      continue
    }

    const value = values[subBlock.id]
    if (
      isStandaloneAdvancedMode(subBlock.mode) &&
      isNonEmptyValue(value) &&
      !isEqual(value, subBlock.defaultValue)
    ) {
      return true
    }
  }

  return false
}

/** The basic/advanced pair a subblock is half of, if any. */
function canonicalPairOf(subBlock: SubBlockConfig, canonicalIndex: CanonicalIndex) {
  const canonicalId = canonicalIndex.canonicalIdBySubBlockId[subBlock.id]
  const group = canonicalId ? canonicalIndex.groupsById[canonicalId] : undefined
  return group && isCanonicalPair(group) ? group : undefined
}

/**
 * Whether the editor can show a subblock, going by its mode alone: of a basic/advanced pair the
 * half in use, and every field outside a pair whichever mode it declares (an advanced-only field
 * sits under Additional fields, which a search target opens).
 */
export function isSubBlockShownInEditor(
  subBlock: SubBlockConfig,
  canonicalIndex: CanonicalIndex,
  values: Record<string, unknown>,
  overrides?: CanonicalModeOverrides
): boolean {
  const pair = canonicalPairOf(subBlock, canonicalIndex)
  if (!pair) return true
  return resolveCanonicalMode(pair, values, overrides) === 'advanced'
    ? pair.advancedIds.includes(subBlock.id)
    : pair.basicId === subBlock.id
}

/**
 * Determine whether a subblock is visible based on mode and canonical swaps.
 */
export function isSubBlockVisibleForMode(
  subBlock: SubBlockConfig,
  displayAdvancedOptions: boolean,
  canonicalIndex: CanonicalIndex,
  values: Record<string, unknown>,
  overrides?: CanonicalModeOverrides
): boolean {
  if (canonicalPairOf(subBlock, canonicalIndex)) {
    return isSubBlockShownInEditor(subBlock, canonicalIndex, values, overrides)
  }

  if (subBlock.mode === 'basic' && displayAdvancedOptions) return false
  // Standalone advanced-only fields (`advanced` or a trigger's `trigger-advanced`)
  // hide until the block-level advanced toggle is on.
  if (isStandaloneAdvancedMode(subBlock.mode) && !displayAdvancedOptions) return false
  return true
}

export function isTriggerModeSubBlock(subBlock: Pick<SubBlockConfig, 'mode'>): boolean {
  return subBlock.mode === 'trigger' || subBlock.mode === 'trigger-advanced'
}

function isTriggerConfigSubBlock(subBlock: Pick<SubBlockConfig, 'type'>): boolean {
  return String(subBlock.type) === 'trigger-config'
}

export function shouldUseSubBlockForTriggerModeCanonicalIndex(
  subBlock: Pick<SubBlockConfig, 'mode' | 'type'>
): boolean {
  return isTriggerModeSubBlock(subBlock) || isTriggerConfigSubBlock(subBlock)
}

function isPureTriggerBlockConfig(blockConfig?: TriggerVisibilityBlockConfig): boolean {
  return Boolean(blockConfig?.triggers?.enabled && blockConfig.category === 'triggers')
}

export function isSubBlockVisibleForTriggerMode(
  subBlock: Pick<SubBlockConfig, 'mode' | 'type'>,
  displayTriggerMode: boolean,
  blockConfig?: TriggerVisibilityBlockConfig
): boolean {
  if (isTriggerConfigSubBlock(subBlock)) {
    return displayTriggerMode || isPureTriggerBlockConfig(blockConfig)
  }

  if (isTriggerModeSubBlock(subBlock)) return displayTriggerMode
  if (displayTriggerMode) return false
  return true
}

/**
 * Resolve what a `dependsOn` key currently points at, honoring canonical swaps.
 *
 * Deliberately PERMISSIVE, unlike {@link resolveActiveCanonicalValue}: it falls back across the
 * pair and then scans the group's other members, so a dependant stays satisfied whenever the group
 * holds a usable value anywhere. That is the right answer for a gate ("is my parent chosen yet?")
 * and the wrong answer for a value read ("what is live?") - use `resolveActiveCanonicalValue` for
 * the latter, which is why the two differ.
 *
 * Pass a {@link buildCanonicalIndexForSurface} index. The member scan predates surface scoping and
 * was how a trigger alias (`triggerCredentials` under an action `oauthCredential` group) used to be
 * found at all; a scoped index now makes that alias the group's own `basicId`, so the scan is left
 * only as the fallback for state the mode backfill has not reached. Handing it an UNSCOPED index on
 * a trigger-mode block puts the dormant action surface back in scan range.
 */
export function resolveDependencyValue(
  dependencyKey: string,
  values: Record<string, unknown>,
  canonicalIndex: CanonicalIndex,
  overrides?: CanonicalModeOverrides
): unknown {
  const canonicalId =
    canonicalIndex.groupsById[dependencyKey]?.canonicalId ||
    canonicalIndex.canonicalIdBySubBlockId[dependencyKey]

  if (!canonicalId) {
    return values[dependencyKey]
  }

  const group = canonicalIndex.groupsById[canonicalId]
  if (!group) return values[dependencyKey]

  const { basicValue, advancedValue } = getCanonicalValues(group, values)
  const mode = resolveCanonicalMode(group, values, overrides)
  const canonicalResult =
    mode === 'advanced' ? (advancedValue ?? basicValue) : (basicValue ?? advancedValue)

  if (canonicalResult != null) return canonicalResult

  for (const [memberId, memberCanonicalId] of Object.entries(
    canonicalIndex.canonicalIdBySubBlockId
  )) {
    if (memberCanonicalId === canonicalId && isNonEmptyValue(values[memberId])) {
      return values[memberId]
    }
  }

  return values[dependencyKey]
}

/**
 * Whether a subblock only applies when the block is used as an agent tool.
 *
 * `paramVisibility` filters what appears *inside* tool-input but cannot hide a
 * subblock from the canvas, so this is a separate axis rather than another
 * visibility level.
 */
export function isToolInputOnlySubBlock(subBlock: Pick<SubBlockConfig, 'context'>): boolean {
  return subBlock.context === 'tool-input'
}

/**
 * Whether any env var named by an env-gate spec is truthy.
 *
 * A gate may name several vars, comma-separated, meaning "any of these" — that
 * is what lets a renamed flag ship without every existing deployment losing the
 * field until it sets the new var.
 */
function anyEnvSet(spec: string): boolean {
  return spec.split(',').some((name) => isTruthyEnv(getEnv(name.trim())))
}

/**
 * Check if a subblock is gated by a public env var or a deployment feature.
 */
export function isSubBlockFeatureEnabled(
  subBlock: Pick<SubBlockConfig, 'showWhenEnvSet' | 'showWhenFeature'>
): boolean {
  if (
    subBlock.showWhenFeature &&
    getDeploymentShape().features[subBlock.showWhenFeature] !== true
  ) {
    return false
  }
  if (!subBlock.showWhenEnvSet) return true
  return anyEnvSet(subBlock.showWhenEnvSet)
}

type DeploymentSuppliedCredential = NonNullable<SubBlockConfig['hideWhenDeploymentSupplies']>

/**
 * The fields that together carry a block's own copy of a credential the deployment can supply.
 * The blocks that declare `hideWhenDeploymentSupplies` share these ids (the Agent-family
 * provider fields and the Embeddings block), so they are named once here.
 */
const OWN_CREDENTIAL_FIELDS: Record<DeploymentSuppliedCredential, readonly string[]> = {
  bedrockDeploymentCredentials: ['bedrockAccessKeyId', 'bedrockSecretKey'],
  azureConfigured: ['azureEndpoint', 'azureApiVersion', 'apiKey'],
}

/**
 * Whether a block holds its own copy of a credential the deployment can supply: any of its
 * fields has a value. Such a block keeps signing as itself, so the fields stay visible and
 * serialized; only a block holding none falls back to the deployment's credentials.
 */
export function holdsOwnDeploymentSuppliedCredential(
  credential: DeploymentSuppliedCredential,
  values: Record<string, unknown> | undefined
): boolean {
  if (!values) return false
  return OWN_CREDENTIAL_FIELDS[credential].some((id) => {
    const value = values[id]
    return typeof value === 'string' ? value.trim() !== '' : value !== null && value !== undefined
  })
}

/**
 * Check if a subblock should be hidden based on deployment conditions.
 * Covers two cases:
 * - `hideWhenHosted`: hidden when running on hosted Sim (tool API key fields)
 * - `hideWhenDeploymentSupplies`: hidden when the deployment shape reports the deployment
 *   supplies those credentials itself (Azure endpoint and key, Bedrock AWS credentials), unless
 *   the block's `values` hold its own copy ({@link holdsOwnDeploymentSuppliedCredential}). A caller
 *   without the block's values treats the fields as hidden.
 */
export function isSubBlockHidden(
  subBlock: SubBlockConfig,
  options?: { hosted?: boolean; values?: Record<string, unknown> }
): boolean {
  const shape = getDeploymentShape()
  const hosted = options?.hosted ?? shape.hosted
  if (subBlock.hideWhenHosted && hosted) return true
  const supplied = subBlock.hideWhenDeploymentSupplies
  if (supplied && shape[supplied] === true) {
    return !holdsOwnDeploymentSuppliedCredential(supplied, options?.values)
  }
  return false
}
