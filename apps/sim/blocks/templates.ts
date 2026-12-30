import { stripVersionSuffix } from '@sim/utils/string'
import { BLOCK_TEMPLATES } from '@/blocks/generated/templates'
import type { BlockTemplate } from '@/blocks/types'

/**
 * Catalog template prompts, read without importing the block registry. Generated from
 * each block's `BlockMeta.templates` by `scripts/generate-block-display.ts`, and kept
 * apart from `@/blocks/display` because the prompts are several times larger than
 * the display data.
 */

/** A catalog template with the block that owns it. */
export interface OwnedBlockTemplate extends BlockTemplate {
  ownerType: string
}

/** All templates whose owner block is `type` or which list `type` in their `alsoIntegrations`. */
export function getTemplatesForBlock(type: string): OwnedBlockTemplate[] {
  const base = stripVersionSuffix(type)
  const collected: OwnedBlockTemplate[] = []
  for (const [ownerType, templates] of Object.entries(BLOCK_TEMPLATES)) {
    const ownerBase = stripVersionSuffix(ownerType)
    const isOwnerMatch = ownerBase === base
    for (const template of templates) {
      const isAlsoMatch =
        template.alsoIntegrations?.includes(base) || template.alsoIntegrations?.includes(type)
      if (isOwnerMatch || isAlsoMatch) collected.push({ ...template, ownerType })
    }
  }
  return collected
}
