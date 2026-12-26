import { truncate } from '@sim/utils/string'
import { getBlock } from '@/blocks/registry'
import { formatParameterLabel } from '@/tools/params'

const BLOCK_FIELD_LABELS: Record<string, string> = {
  'data.canonicalModes': 'Field modes',
  enabled: 'Block enabled',
  errorEnabled: 'Error handling',
  advancedMode: 'Advanced mode',
  triggerMode: 'Trigger mode',
}

/** Resolves field labels in their block-setting or subblock namespace. */
export function resolveFieldLabel(
  blockType: string,
  subBlockId: string,
  scope: 'block' | 'subblock' = 'subblock'
): string {
  if (scope === 'block') return BLOCK_FIELD_LABELS[subBlockId] ?? formatParameterLabel(subBlockId)
  if (subBlockId.startsWith('data.')) {
    return formatParameterLabel(subBlockId.slice(5))
  }
  const blockConfig = getBlock(blockType)
  if (!blockConfig) return subBlockId
  const subBlockConfig = blockConfig.subBlocks.find((sb) => sb.id === subBlockId)
  return subBlockConfig?.title || subBlockId
}

/**
 * Formats a value for display in diff descriptions.
 */
export function formatValueForDisplay(value: unknown): string {
  if (value === null || value === undefined) return '(none)'
  if (typeof value === 'string') {
    if (value.length > 50) return truncate(value, 50)
    return value || '(empty)'
  }
  if (typeof value === 'boolean') return value ? 'enabled' : 'disabled'
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return `[${value.length} items]`
  if (typeof value === 'object') {
    const json = JSON.stringify(value)
    return truncate(json, 50)
  }
  return String(value)
}
