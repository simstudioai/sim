import { Home, Integration, Link, Mic, Users } from '@sim/emcn/icons'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SidebarNavItemData } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'

type OrganizationNavRoute = 'home' | 'meetings' | 'people' | 'integrations' | 'simLinks'

interface OrganizationNavEntry {
  id: string
  label: string
  icon: SidebarNavItemData['icon']
  route: OrganizationNavRoute
}

/**
 * The pinned block at the top of the organization sidebar, in display order.
 * Hrefs are resolved per organization by {@link buildOrganizationNavItems}.
 */
const ORGANIZATION_NAV_ENTRIES: readonly OrganizationNavEntry[] = [
  { id: 'home', label: 'Home', icon: Home, route: 'home' },
  { id: 'integrations', label: 'Connect', icon: Integration, route: 'integrations' },
  { id: 'meetings', label: 'Meetings', icon: Mic, route: 'meetings' },
  { id: 'people', label: 'People', icon: Users, route: 'people' },
  { id: 'sim-links', label: 'Links', icon: Link, route: 'simLinks' },
]

interface OrganizationNavAvailability {
  searchAvailable: boolean
  /** Home holds Agent, Assistant and Search, so it shows when any one is open to the viewer. */
  homeAvailable: boolean
  simLinksEnabled?: boolean
  peopleEnabled?: boolean
  meetingsEnabled?: boolean
}

export function buildOrganizationNavItems(
  organizationId: string,
  {
    searchAvailable,
    homeAvailable,
    simLinksEnabled = false,
    peopleEnabled = false,
    meetingsEnabled = false,
  }: OrganizationNavAvailability
): (SidebarNavItemData & { href: string })[] {
  const routes = organizationRoutes(organizationId)
  const available: Record<OrganizationNavRoute, boolean> = {
    home: homeAvailable,
    meetings: meetingsEnabled,
    people: peopleEnabled,
    integrations: searchAvailable,
    simLinks: simLinksEnabled,
  }
  return ORGANIZATION_NAV_ENTRIES.filter(({ route }) => available[route]).map(
    ({ route, ...entry }) => ({
      ...entry,
      href: routes[route],
    })
  )
}
