import {
  ACCOUNT_SETTINGS_ITEMS,
  ACCOUNT_SETTINGS_PATH_ALIASES,
  type AccountSettingsSection,
  getSettingsSectionMeta,
  isOrganizationSettingsSectionAvailable,
  ORGANIZATION_SETTINGS_ITEMS,
  type OrganizationSettingsFeatures,
  type OrganizationSettingsSection,
  parseSettingsPathSection,
  resolveOrganizationSectionAccess,
  type SettingsNavigationItem,
  toSettingsHeaderMeta,
} from '@/components/settings/navigation'
import type { SettingsHeaderMeta } from '@/components/settings/settings-header'

/**
 * A section on the organization surface's settings, tagged with the plane that
 * renders it: the organization's own sections, or the viewer's account sections
 * hosted beside them so one settings surface serves the whole organization view.
 */
export type OrganizationSurfaceSettingsSection =
  | { plane: 'organization'; section: OrganizationSettingsSection }
  | { plane: 'account'; section: AccountSettingsSection }

/**
 * The account sections the organization surface hosts, rendered by the account
 * plane's own renderer. An organization section with the same id takes the
 * account one's place, as the organization's Subscription replaces the personal
 * one. The organization sidebar has no Developer group, so personal API keys join
 * Account. Platform administration keeps the account plane's access rules;
 * Browser and Terminal stay with the workspace chats that drive them.
 */
const ORGANIZATION_SURFACE_ACCOUNT_ITEMS: SettingsNavigationItem<AccountSettingsSection>[] =
  ACCOUNT_SETTINGS_ITEMS.filter(
    (item) => !ORGANIZATION_SETTINGS_ITEMS.some(({ id }) => id === item.id)
  ).map((item) => (item.group === 'developer' ? { ...item, group: 'account' } : item))

function resolveOrganizationSettingsSection(path: string): OrganizationSettingsSection | null {
  return parseSettingsPathSection<OrganizationSettingsSection, null>({
    path,
    items: ORGANIZATION_SETTINGS_ITEMS,
    defaultSection: null,
    aliases: {
      organization: 'members',
      team: 'members',
      subscription: 'billing',
      domains: 'sso',
      sessions: 'security',
    },
  })
}

/**
 * Resolves a settings path on the organization surface to the plane that owns
 * it. Organization sections win, so `billing` is the organization's Subscription.
 */
export function resolveOrganizationSurfaceSection(
  path: string
): OrganizationSurfaceSettingsSection | null {
  const organization = resolveOrganizationSettingsSection(path)
  if (organization) return { plane: 'organization', section: organization }
  const account = parseSettingsPathSection<AccountSettingsSection, null>({
    path,
    items: ORGANIZATION_SURFACE_ACCOUNT_ITEMS,
    defaultSection: null,
    aliases: ACCOUNT_SETTINGS_PATH_ALIASES,
  })
  return account ? { plane: 'account', section: account } : null
}

/** The heading an organization-surface section path renders with, or null for an unknown path. */
export function resolveOrganizationSurfaceHeaderMeta(path: string): SettingsHeaderMeta | null {
  const resolved = resolveOrganizationSurfaceSection(path)
  const item =
    resolved?.plane === 'organization'
      ? ORGANIZATION_SETTINGS_ITEMS.find(({ id }) => id === resolved.section)
      : resolved
        ? getSettingsSectionMeta('account', resolved.section)
        : null
  return item ? toSettingsHeaderMeta(item) : null
}

function organizationSettingsNavigation(
  isAdmin: boolean,
  features: OrganizationSettingsFeatures,
  availability: {
    connectedAccounts: boolean
    search: boolean
    meetings: boolean
    gleanImport: boolean
    knowledgeGraphs?: boolean
  }
) {
  return ORGANIZATION_SETTINGS_ITEMS.filter(
    (item) =>
      (item.id !== 'knowledge-graphs' || availability.knowledgeGraphs === true) &&
      (item.id !== 'meetings' || availability.meetings) &&
      (item.id !== 'glean-import' ||
        (availability.search && (isAdmin || availability.gleanImport))) &&
      (item.id !== 'connected-accounts' || availability.connectedAccounts) &&
      ((item.id !== 'search-mcp' && item.id !== 'search-slack' && item.id !== 'integrations') ||
        availability.search) &&
      resolveOrganizationSectionAccess({
        section: item.id,
        isTargetOrganizationMember: true,
        isTargetOrganizationAdmin: isAdmin,
      }) !== 'unavailable' &&
      isOrganizationSettingsSectionAvailable(item.id, features)
  )
}

/**
 * Every section the organization surface's settings sidebar lists: the viewer's
 * account sections, then the organization sections the viewer's role and the
 * deployment allow. The sidebar groups them by {@link ORGANIZATION_SETTINGS_GROUPS},
 * so the viewer's own sections lead the Account group, before the organization's.
 */
export function organizationSurfaceSettingsNavigation(
  isAdmin: boolean,
  features: OrganizationSettingsFeatures,
  availability: {
    connectedAccounts: boolean
    search: boolean
    meetings: boolean
    gleanImport: boolean
    knowledgeGraphs?: boolean
    /** Whether the desktop app hosts this page; Desktop settings exist only there. */
    desktopSettings?: boolean
  },
  isPlatformAdmin: boolean
): SettingsNavigationItem<AccountSettingsSection | OrganizationSettingsSection>[] {
  return [
    ...ORGANIZATION_SURFACE_ACCOUNT_ITEMS.filter(
      (item) =>
        (item.group !== 'platform' || isPlatformAdmin) &&
        (item.id !== 'desktop' || availability.desktopSettings === true)
    ),
    ...organizationSettingsNavigation(isAdmin, features, availability),
  ]
}
