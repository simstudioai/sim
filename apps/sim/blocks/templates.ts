import { stripVersionSuffix } from '@sim/utils/string'
import { BLOCK_TEMPLATES } from '@/blocks/generated/templates'
import type { BlockTemplate } from '@/blocks/types'

/**
 * Catalog template prompts, read without importing the block registry. Generated from
 * each block's `BlockMeta.templates` by `scripts/generate-block-display.ts`, and kept
 * apart from `@/blocks/display` because the prompts are several times larger than
 * the display data.
 */

/**
 * A template scoped to a viewing block, enriched with `otherBlockTypes` —
 * the integrations to render alongside the viewer in the icon cluster.
 * Includes the template's owner block whenever the viewer is not the owner.
 */
export interface ScopedBlockTemplate extends BlockTemplate {
  /** Block types (base form) to render alongside the viewing block in the icon cluster. */
  otherBlockTypes: readonly string[]
  /** Whether the viewing block owns this template, vs matching only via `alsoIntegrations`. */
  isOwner: boolean
}

/**
 * All templates whose owner block is `type` or which list `type` in their
 * `alsoIntegrations`. Each returned template carries `otherBlockTypes` —
 * the non-viewing integrations (owner + other alsoIntegrations) for icon
 * cluster rendering.
 */
export function getTemplatesForBlock(type: string): ScopedBlockTemplate[] {
  const base = stripVersionSuffix(type)
  const collected: ScopedBlockTemplate[] = []
  for (const [ownerType, templates] of Object.entries(BLOCK_TEMPLATES)) {
    const ownerBase = stripVersionSuffix(ownerType)
    const isOwnerMatch = ownerBase === base
    for (const template of templates) {
      const isAlsoMatch =
        template.alsoIntegrations?.includes(base) || template.alsoIntegrations?.includes(type)
      if (!isOwnerMatch && !isAlsoMatch) continue
      const others: string[] = []
      if (!isOwnerMatch) others.push(ownerBase)
      for (const also of template.alsoIntegrations ?? []) {
        const alsoBase = stripVersionSuffix(also)
        if (alsoBase !== base && !others.includes(alsoBase)) others.push(alsoBase)
      }
      collected.push({ ...template, otherBlockTypes: others, isOwner: isOwnerMatch })
    }
  }
  return collected
}
