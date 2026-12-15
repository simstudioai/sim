import {
  ORGANIZATION_SETTINGS_SECTIONS,
  type OrganizationSettingsFeatures,
  organizationSupportsSettingsSection,
} from '@/lib/settings/section-availability'

/**
 * Every Settings section the organization surface offers the viewer: General, which belongs to
 * the person alone; platform administration (Admin, Mothership) for platform administrators; then
 * the organization sections the viewer's role, the plan and the deployment allow.
 */
export function organizationSurfaceSettingsNavigation(
  isAdmin: boolean,
  features: OrganizationSettingsFeatures,
  availability: {
    connectedAccounts: boolean
    search: boolean
    meetings: boolean
    knowledgeGraphs?: boolean
  },
  isPlatformAdmin: boolean
): string[] {
  return [
    'general',
    ...(isPlatformAdmin ? ['admin', 'mothership'] : []),
    ...ORGANIZATION_SETTINGS_SECTIONS.filter((section) =>
      organizationSupportsSettingsSection(section, features, availability, isAdmin)
    ),
  ]
}
