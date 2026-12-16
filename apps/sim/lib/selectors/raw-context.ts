import type { CanonicalModeOverrides } from '@sim/workflow-code/catalog/canonical-index'
import {
  buildSelectorContextFromValues,
  getSelectorContextSubBlocks,
  projectSelectorContext,
} from '@/lib/selectors/context'
import type { SelectorKey } from '@/lib/selectors/manifest'
import type { SelectorContext } from '@/lib/selectors/types'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import { getBlock } from '@/blocks'
import type { SubBlockState } from '@/stores/workflows/workflow/types'

/**
 * Selector context built from a stored block's raw sub-block state. Apart from
 * `@/lib/selectors/context` because it resolves the block's config through the block
 * registry, which the other context helpers never need.
 */

export interface BuildSelectorRawContextInput {
  selectorKey: SelectorKey
  blockType: string
  subBlocks: Record<string, SubBlockState | { value?: unknown }>
  dependsOn?: readonly string[]
  canonicalModes?: CanonicalModeOverrides
  triggerMode?: boolean
  staticContext?: Readonly<Record<string, unknown>>
}

export function buildSelectorRawContext(input: BuildSelectorRawContextInput): SelectorContext {
  const blockConfig = getBlock(input.blockType)
  if (!blockConfig) return projectSelectorContext(input.selectorKey, input.staticContext ?? {})

  const values = buildSubBlockValues(input.subBlocks)
  const contextConfigs = getSelectorContextSubBlocks(
    blockConfig.subBlocks,
    values,
    input.triggerMode
  )
  return buildSelectorContextFromValues({
    selectorKey: input.selectorKey,
    contextConfigs,
    values,
    dependsOn: input.dependsOn,
    canonicalModes: input.canonicalModes,
    staticContext: input.staticContext,
  })
}
