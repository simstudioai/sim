import { stripVersionSuffix } from '@sim/utils/string'
import { BLOCK_SKILLS } from '@/blocks/generated/skills'
import { normalizeBlockType, ownEntry } from '@/blocks/lookup'
import type { SuggestedSkill } from '@/blocks/types'

/**
 * Popular, ready-to-add skills for a block type, read without importing the block
 * registry. Generated from each block's `BlockMeta.skills` by
 * `scripts/generate-block-display.ts`.
 *
 * Curated skills live on the base integration's meta, while a versioned catalog type
 * (e.g. `notion_v2`) may have its own meta without them — so the exact type, its
 * normalized form and its unversioned base are tried in turn. Returns an empty array
 * when the integration has no curated skills.
 */
export function getSuggestedSkillsForBlock(type: string): readonly SuggestedSkill[] {
  const normalized = normalizeBlockType(type)
  for (const candidate of [type, normalized, stripVersionSuffix(normalized)]) {
    const skills = ownEntry(BLOCK_SKILLS, candidate)
    if (skills?.length) return skills
  }
  return []
}
