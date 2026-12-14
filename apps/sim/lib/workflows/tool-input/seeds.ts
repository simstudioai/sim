import { omitConditionHiddenParams } from '@/lib/workflows/tool-input/hidden-params'
import type { SubBlockConfig } from '@/blocks/types'
import { encodeToolParamValue } from '@/tools/param-shape'

/**
 * Every value a field can be seeded with before anyone touches it, encoded as a tool row stores
 * it: `value()` with and without the operation (the editor and a tool row call it with none, the
 * API builder with the written values), `defaultValue`, a choice's first option, and an unset
 * switch's off.
 */
export function seededToolParamValues(
  subBlock: Pick<SubBlockConfig, 'type' | 'value' | 'defaultValue' | 'options'>,
  values: Record<string, unknown>
): Set<string> {
  const seeds = new Set<string>()
  const add = (value: unknown) => {
    const encoded = encodeToolParamValue(value)
    if (encoded !== '') seeds.add(encoded)
  }
  if (typeof subBlock.value === 'function') {
    for (const input of [values, {}]) {
      try {
        add(subBlock.value(input))
      } catch {}
    }
  }
  add(subBlock.defaultValue)
  if (subBlock.type === 'dropdown' || subBlock.type === 'combobox') {
    try {
      const options =
        typeof subBlock.options === 'function' ? subBlock.options({ values }) : subBlock.options
      add(options?.find((option) => !option.hidden)?.id)
    } catch {}
  }
  if (subBlock.type === 'switch' && subBlock.defaultValue === undefined) add(false)
  return seeds
}

/**
 * The block-only fields a tool row holds at a seeded value. Such a field was never chosen, so a
 * model argument for the tool param it maps to still wins; a field set to anything else pins.
 */
export function findSeededBlockFields(
  subBlocks: readonly SubBlockConfig[],
  storedParams: Record<string, unknown>,
  toolParamIds: ReadonlySet<string>,
  operation: string | undefined
): Set<string> {
  const values = { ...storedParams, ...(operation ? { operation } : {}) }
  const seeded = new Set<string>()
  const operationField = subBlocks.find((subBlock) => subBlock.id === 'operation')
  for (const subBlock of subBlocks) {
    if (subBlock.id === 'operation' || toolParamIds.has(subBlock.id)) continue
    const stored = encodeToolParamValue(storedParams[subBlock.id])
    if (stored === '') continue
    // Only the definition the operation shows: a duplicate id elsewhere seeds other values.
    const shown = Object.hasOwn(
      omitConditionHiddenParams(
        operationField ? [operationField, subBlock] : [subBlock],
        storedParams,
        operation
      ),
      subBlock.id
    )
    if (shown && seededToolParamValues(subBlock, values).has(stored)) seeded.add(subBlock.id)
  }
  return seeded
}
