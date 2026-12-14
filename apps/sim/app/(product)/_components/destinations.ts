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
      id: 'connect',
      label: 'Connect',
      icon: 'I070',
      value: surfaceHref(scope, '/connect'),
    },
  ] as const
}

/**
 * The sidebar's destinations: Home, Connect and People in the brief's order (docs/platform-brief.md
 * L171, L355), with Meetings, which the brief predates, before People as the legacy sidebar had it.
 * Sim Search is the command palette, not a destination (L489); Settings lives in the account menu at
 * the bottom (L199). Meetings and People keep their rollout flags.
 */
export function resolveLiveDestinations(organization: PlatformOrganization): ShellDestination[] {
  const { mothershipAvailable, navFlags } = organization
  const [home, , connect] = platformDestinations(organization)
  const people = {
    id: 'people',
    label: 'People',
    icon: 'I133',
    value: surfaceHref(organization, '/people'),
  } as const
  const meetings = {
    id: 'meetings',
    label: 'Meetings',
    icon: 'I083',
    value: surfaceHref(organization, '/meetings'),
  } as const
  return [
    ...(mothershipAvailable ? [home] : []),
    connect,
    ...(navFlags.meetings ? [meetings] : []),
    ...(navFlags.people ? [people] : []),
  ]
}
