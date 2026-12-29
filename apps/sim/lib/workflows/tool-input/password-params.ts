import type { SubBlockConfig } from '@/blocks/types'

/**
 * The params a block's password fields fill: each field's id and its canonical param. A secret
 * typed into one is masked by these names wherever a tool call's params are shown.
 */
export function getPasswordParamIds(
  subBlocks: readonly Pick<SubBlockConfig, 'id' | 'password' | 'canonicalParamId'>[] | undefined
): ReadonlySet<string> {
  const params = new Set<string>()
  for (const subBlock of subBlocks ?? []) {
    if (!subBlock.password) continue
    params.add(subBlock.id)
    if (subBlock.canonicalParamId) params.add(subBlock.canonicalParamId)
  }
  return params
}
