import { seedsDefaultValue } from '@sim/workflow-code/catalog/defaults'
import { createDefaultInputFormatField } from '@/lib/workflows/input-format'
import { isSubBlockRequired } from '@/lib/workflows/tool-input/param-visibility'
import type { SubBlockConfig } from '@/blocks/types'

type DefaultSource = Pick<SubBlockConfig, 'type' | 'value' | 'defaultValue' | 'hidden'>

function copyOf<T>(value: T): T {
  return typeof value === 'object' && value !== null ? structuredClone(value) : value
}

/**
 * The value a sub-block holds before anyone sets it, as its config declares it: `value()` for the
 * block's values, else the `defaultValue` of a dropdown, a switch or a hidden field. Nothing else
 * is a default. A dropdown's first option is not one, so an optional field nobody set stays unset
 * and an update leaves the provider's value alone.
 *
 * Canvas creation, the API builder, Agent tool rows and the editor all read defaults here, so a
 * dropdown or switch starts with the same value whichever of them made the block. They still
 * differ for an id a block declares twice (the canvas keeps the last declaration, the API builder
 * the first) and for a hidden field's `value()`, which the API builder leaves to the serializer.
 */
export function resolveDeclaredDefault(
  subBlock: DefaultSource,
  values: Record<string, unknown>
): unknown {
  if (typeof subBlock.value === 'function') {
    try {
      const declared = subBlock.value(values)
      if (declared !== undefined && declared !== null) return declared
    } catch {}
  }
  if (subBlock.defaultValue !== undefined && seedsDefaultValue(subBlock)) {
    return copyOf(subBlock.defaultValue)
  }
  return undefined
}

/**
 * The value canvas creation and a new Agent tool row write into a field: its declared default,
 * or else the `defaultValue` any other visible field shows (a code sample, a slider position).
 */
export function resolveCreationValue(
  subBlock: DefaultSource,
  values: Record<string, unknown>
): unknown {
  const declared = resolveDeclaredDefault(subBlock, values)
  if (declared !== undefined || typeof subBlock.value === 'function') return declared
  return copyOf(subBlock.defaultValue)
}

/**
 * The value a field of a block dropped on the canvas starts with: its creation value, or an
 * input format's first row and a table's empty rows.
 */
export function resolveNewBlockValue(subBlock: DefaultSource): unknown {
  const created = resolveCreationValue(subBlock, {})
  if (created !== undefined || typeof subBlock.value === 'function') return created ?? null
  if (subBlock.type === 'input-format' || subBlock.type === 'response-format') {
    return [createDefaultInputFormatField()]
  }
  return subBlock.type === 'table' ? [] : null
}

/**
 * What the editor writes into an empty single-select dropdown it shows: the field's `value()`,
 * else its `fillWhenShown`, else its `defaultValue`, else the first option of a required field. An
 * optional field with none of these stays unset. `fillWhenShown` comes before a static
 * `defaultValue` because the two can differ on purpose: `defaultValue` is what creation stores,
 * `fillWhenShown` what the editor has always written into a field left empty.
 */
export function resolveDropdownFill(
  subBlock: DefaultSource & Pick<SubBlockConfig, 'required' | 'fillWhenShown'>,
  values: Record<string, unknown>,
  firstOptionId: string | undefined
): unknown {
  const fill =
    typeof subBlock.fillWhenShown === 'function'
      ? subBlock.fillWhenShown(values)
      : subBlock.fillWhenShown
  const declared = resolveDeclaredDefault(
    fill === undefined ? subBlock : { ...subBlock, defaultValue: undefined },
    values
  )
  if (declared !== undefined) return declared
  if (fill !== undefined) return fill
  return isSubBlockRequired(subBlock.required, values) ? firstOptionId : undefined
}
