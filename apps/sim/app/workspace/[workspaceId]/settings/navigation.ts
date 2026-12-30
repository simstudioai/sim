import {
  buildUnifiedSettingsCatalog,
  toSettingsHeaderMeta,
  type UnifiedNavigationSection,
  type UnifiedSettingsNavigationItem,
  type UnifiedSettingsSection,
} from '@/components/settings/navigation'
import type { SettingsHeaderMeta } from '@/components/settings/settings-header'

export type SettingsSection = UnifiedSettingsSection

export type NavigationSection = UnifiedNavigationSection

export type NavigationItem = UnifiedSettingsNavigationItem

export const sectionConfig: { key: NavigationSection; title: string }[] = [
  { key: 'account', title: 'Personal' },
  { key: 'workspace', title: 'Workspace' },
  { key: 'tools', title: 'Tools' },
  { key: 'enterprise', title: 'Enterprise' },
  { key: 'platform', title: 'Platform' },
]

/** Unfiltered; the sidebar applies deployment and entitlement visibility from the host context. */
export const allNavigationItems: NavigationItem[] = buildUnifiedSettingsCatalog()

/**
 * Catalog entries indexed by id, first-wins; every settings request resolves a section through
 * it. Keyed by `string` so a raw route segment looks up without a cast.
 */
const navigationItemsById = new Map<string, NavigationItem>()
for (const item of allNavigationItems) {
  if (!navigationItemsById.has(item.id)) navigationItemsById.set(item.id, item)
}

/**
 * Section segments that are no longer canonical but must keep resolving, so old links
 * and bookmarks survive. Kept beside the catalog because the route layout, the page's
 * access gate, and `generateMetadata` all have to normalize a segment identically.
 */
const SECTION_ALIASES: Readonly<Record<string, SettingsSection>> = {
  subscription: 'billing',
  team: 'organization',
  'api-keys': 'apikeys',
  /** Verified domains moved into the SSO page. */
  domains: 'sso',
  sessions: 'security',
  /** The removed Mothership operations page; old links land on Admin. */
  mothership: 'admin',
  /** Terminal moved into Desktop. */
  terminal: 'desktop',
  /** The removed Self-hosting page; its Chat keys link is on BYOK. */
  'self-host': 'byok',
}

export interface ResolvedSettingsSection {
  id: SettingsSection
  meta: SettingsHeaderMeta
}

/**
 * Normalizes a routed `[section]` segment to its catalog entry, or `null` when the
 * segment names no known section. Availability is not considered here — whether the
 * viewer may open a section is the page gate's decision, not the route's.
 */
export function resolveSettingsSection(section: string): ResolvedSettingsSection | null {
  const item = navigationItemsById.get(SECTION_ALIASES[section] ?? section)
  return item ? { id: item.id, meta: toSettingsHeaderMeta(item) } : null
}

/**
 * Title for a settings section, the single source of truth used by `SettingsPanel` to render the
 * page header, or `null` for an id the catalog does not hold (callers render no title then).
 */
export function getSettingsSectionMeta(section: SettingsSection): { label: string } | null {
  const item = navigationItemsById.get(section)
  return item ? { label: item.label } : null
}
