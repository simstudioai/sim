import { AuditResourceType } from '@sim/audit'
import type { ComboboxOption } from '@sim/emcn'

const ACRONYMS = new Set(['API', 'BYOK', 'MCP', 'OAUTH'])

const DISPLAY_OVERRIDES: Record<string, string> = { OAUTH: 'OAuth' }

function formatResourceLabel(key: string): string {
  return key
    .split('_')
    .map((w) => {
      const upper = w.toUpperCase()
      if (ACRONYMS.has(upper)) return DISPLAY_OVERRIDES[upper] ?? upper
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
    })
    .join(' ')
}

/**
 * Resource types of features not released yet, which the filter does not offer.
 * meetings-launch: drop the meeting at launch.
 */
const UNRELEASED_RESOURCE_TYPES = new Set<string>([AuditResourceType.MEETING])

export const RESOURCE_TYPE_OPTIONS: ComboboxOption[] = (
  Object.entries(AuditResourceType) as [string, string][]
)
  .filter(([, value]) => !UNRELEASED_RESOURCE_TYPES.has(value))
  .map(([key, value]) => ({ label: formatResourceLabel(key), value }))
  .sort((a, b) => a.label.localeCompare(b.label))
