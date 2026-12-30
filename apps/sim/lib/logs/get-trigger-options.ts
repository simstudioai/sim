import { DEFAULT_BLOCK_TILE_COLOR } from '@/blocks/accent'
import { getLatestBlockDisplay } from '@/blocks/display'
import { TRIGGER_PROVIDERS } from '@/blocks/generated/trigger-providers'

export interface TriggerOption {
  value: string
  label: string
  color: string
}

let cachedTriggerOptions: TriggerOption[] | null = null
let cachedTriggerMetadataMap: Map<string, { label: string; color: string }> | null = null

/**
 * Trigger filter options from the generated trigger provider list and block display data,
 * so log surfaces never import the trigger or block registries.
 * Results are cached after first call for performance (~98% faster on subsequent calls).
 */
export function getTriggerOptions(): TriggerOption[] {
  if (cachedTriggerOptions) {
    return cachedTriggerOptions
  }

  const providerMap = new Map<string, TriggerOption>()

  const coreTypes: TriggerOption[] = [
    { value: 'manual', label: 'Manual', color: '#6b7280' },
    { value: 'api', label: 'API', color: '#2563eb' },
    { value: 'schedule', label: 'Schedule', color: '#059669' },
    { value: 'chat', label: 'Chat', color: '#7c3aed' },
    { value: 'webhook', label: 'Webhook', color: '#ea580c' },
    { value: 'mcp', label: 'MCP', color: '#dc2626' },
    { value: 'copilot', label: 'Sim agent', color: '#ec4899' },
    { value: 'mothership', label: 'Sim agent', color: '#ec4899' },
    { value: 'workflow', label: 'Workflow', color: '#0369a1' },
    { value: 'custom_block', label: 'Custom block', color: '#0369a1' },
    { value: 'test', label: 'Test', color: '#4b5563' },
  ]

  for (const provider of TRIGGER_PROVIDERS) {
    if (provider === 'generic') continue

    const block = getLatestBlockDisplay(provider)

    providerMap.set(provider, {
      value: provider,
      label: block?.name || formatProviderName(provider),
      color: block?.bgColor || DEFAULT_BLOCK_TILE_COLOR,
    })
  }

  const integrationOptions = Array.from(providerMap.values()).sort((a, b) =>
    a.label.localeCompare(b.label)
  )

  cachedTriggerOptions = [...coreTypes, ...integrationOptions]
  return cachedTriggerOptions
}

/**
 * Formats a provider name into a display-friendly label
 * e.g., "microsoft_teams" -> "Microsoft Teams"
 */
function formatProviderName(provider: string): string {
  return provider
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * Internal: Initialize metadata map for O(1) lookups
 * Converts array of options to Map for fast access
 */
function initializeTriggerMetadataMap(): Map<string, { label: string; color: string }> {
  if (cachedTriggerMetadataMap) {
    return cachedTriggerMetadataMap
  }

  const options = getTriggerOptions()
  cachedTriggerMetadataMap = new Map(
    options.map((opt) => [opt.value, { label: opt.label, color: opt.color }])
  )

  return cachedTriggerMetadataMap
}

/**
 * Gets integration metadata (label and color) for a specific trigger type.
 */
export function getIntegrationMetadata(triggerType: string): { label: string; color: string } {
  const metadataMap = initializeTriggerMetadataMap()
  const found = metadataMap.get(triggerType)

  if (found) {
    return found
  }

  return {
    label: formatProviderName(triggerType),
    color: '#6b7280', // gray
  }
}
