import {
  type PlatformOrganization,
  type SurfaceScope,
  surfaceHref,
} from '@/app/(product)/_lib/data/organization-model'
import type { ShellDestination } from '@/app/(product)/_lib/shared/shell'

export function platformDestinations(scope: SurfaceScope) {
  return [
    { id: 'home', label: 'Home', icon: 'I104', value: surfaceHref(scope, '/home') },
    { id: 'settings', label: 'Settings', icon: 'I116', value: surfaceHref(scope, '/settings') },
    {
      id: 'integrations',
      label: 'Integrations',
      icon: 'I070',
      value: surfaceHref(scope, '/integrations'),
    },
  ] as const
}

/**
 * The sidebar's destinations, in the brief's order (docs/platform-brief.md L171, L355): Home,
 * Connect and People. Search stays reachable by URL but leaves the sidebar (L489); Settings lives
 * in the account menu at the bottom (L199). People keeps its rollout flag.
 */
export function resolveLiveDestinations(organization: PlatformOrganization): ShellDestination[] {
  const { mothershipAvailable, navFlags } = organization
  const [home, , integrations] = platformDestinations(organization)
  const connect = { ...integrations, label: 'Connect' } as const
  const people = {
    id: 'people',
    label: 'People',
    icon: 'I133',
    value: surfaceHref(organization, '/people'),
  } as const
  return [...(mothershipAvailable ? [home] : []), connect, ...(navFlags.people ? [people] : [])]
}
