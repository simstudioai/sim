import { type DehydratedState, HydrationBoundary } from '@tanstack/react-query'
import { notFound } from 'next/navigation'
import { matchPathPattern } from '@/lib/navigation/paths'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import { resolveLiveSetting } from '@/app/(product)/_lib/data/settings-navigation'
import {
  isClientSettingsSection,
  SETTINGS_SECTIONS,
} from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { SettingsScreen } from '@/app/(product)/o/[organizationId]/settings/_components/settings-screen/settings-screen'
import { OrganizationSettingsSection } from '@/app/(product)/o/[organizationId]/settings/_components/settings-section/settings-section'

interface LiveSettingsRouteProps {
  organization: PlatformOrganization
  fixture?: true
  path: readonly string[]
  query: Record<string, string | string[] | undefined>
  /** A browser-rendered section's first reads, which the page prefetched on live data. */
  firstPaint?: DehydratedState | null
}

/**
 * The section a Settings path names, once the page has answered any surface failure or redirect. A
 * browser-rendered section's queries start from `firstPaint`, seeded before its code loads; a server
 * section prefetches its own.
 */
export function LiveSettingsRoute({
  path,
  query,
  organization,
  fixture,
  firstPaint,
}: LiveSettingsRouteProps) {
  const [key = 'general', ...subpath] = path
  const setting = resolveLiveSetting(key, organization)
  if (!setting) notFound()
  const entry = SETTINGS_SECTIONS[setting.key]
  if (subpath.length && !entry.subpaths?.some((pattern) => matchPathPattern(pattern, subpath)))
    notFound()
  const { Section } = entry
  const section = isClientSettingsSection(setting.key) ? (
    <OrganizationSettingsSection
      section={setting.key}
      fixture={fixture}
      organization={organization}
      subpath={subpath}
      query={query}
    />
  ) : (
    Section && (
      <Section fixture={fixture} organization={organization} subpath={subpath} query={query} />
    )
  )
  return (
    <SettingsScreen title={setting.title} description={setting.description}>
      {firstPaint ? <HydrationBoundary state={firstPaint}>{section}</HydrationBoundary> : section}
    </SettingsScreen>
  )
}
