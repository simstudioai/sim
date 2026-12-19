import { resolveCreationValue } from '@/lib/workflows/subblocks/defaults'
import type { SubBlockConfig } from '@/blocks/types'
import { encodeToolParamValue } from '@/tools/param-shape'

/**
 * A new tool row's params: each field's creation value for the row's operation, encoded as a row
 * stores it, the first declaration of an id winning. Matches canvas creation
 * (`resolveCreationValue`), so an optional field without a declared default starts unset and the
 * model, not a seeded value, decides it.
 */
export function seedToolRowParams(
  subBlocks: readonly SubBlockConfig[],
  operation: string | undefined
): Record<string, string> {
  const values = operation ? { operation } : {}
  const params: Record<string, string> = {}
  const seen = new Set<string>()
  for (const subBlock of subBlocks) {
    if (seen.has(subBlock.id)) continue
    seen.add(subBlock.id)
    const seeded = resolveCreationValue(subBlock, values)
    if (seeded !== undefined && seeded !== null) params[subBlock.id] = encodeToolParamValue(seeded)
  }
  return params
}
