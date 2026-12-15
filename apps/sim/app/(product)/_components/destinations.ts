import {
  type PlatformOrganization,
  type SurfaceScope,
  surfaceHref,
} from '@/app/(product)/_lib/data/organization-model'
import type { ShellDestination } from '@/app/(product)/_lib/shared/shell'

/**
 * Every sidebar destination: Home, Connect and People in the brief's order
 * (docs/platform-brief.md L171, L355), with Meetings, which the brief predates, before People as
 * the legacy sidebar had it. Sim Search is the command palette, not a destination (L489); Settings
 * lives in the account menu at the bottom (L199).
 */
const DESTINATIONS = {
  home: { label: 'Home', icon: 'I104', path: '/home' },
  connect: { label: 'Connect', icon: 'I070', path: '/connect' },
  meetings: { label: 'Meetings', icon: 'I083', path: '/meetings' },
  people: { label: 'People', icon: 'I133', path: '/people' },
} as const satisfies Record<string, Omit<ShellDestination, 'id' | 'value'> & { path: string }>

type DestinationId = keyof typeof DESTINATIONS

/** The destination `id` under `scope`'s organization. */
export function shellDestination(scope: SurfaceScope, id: DestinationId): ShellDestination {
  const { label, icon, path } = DESTINATIONS[id]
  return { id, label, icon, value: surfaceHref(scope, path) }
}

/**
 * The destinations the organization grants the viewer: Home with chat, Connect for every
 * organization, and Meetings and People behind their rollout flags.
 */
export function resolveLiveDestinations(organization: PlatformOrganization): ShellDestination[] {
  const { mothershipAvailable, navFlags } = organization
  return [
    ...(mothershipAvailable ? [shellDestination(organization, 'home')] : []),
    shellDestination(organization, 'connect'),
    ...(navFlags.meetings ? [shellDestination(organization, 'meetings')] : []),
    ...(navFlags.people ? [shellDestination(organization, 'people')] : []),
  ]
}
