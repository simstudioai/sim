import { ChartColumn, Home, Integration, Link, Mic, Search, Users } from '@sim/emcn/icons'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SidebarNavItemData } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'

type OrganizationNavRoute =
  | 'home'
  | 'search'
  | 'meetings'
  | 'people'
  | 'integrations'
  | 'simLinks'
  | 'benchmark'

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
  { id: 'search', label: 'Search', icon: Search, route: 'search' },
  { id: 'meetings', label: 'Meetings', icon: Mic, route: 'meetings' },
  { id: 'people', label: 'People', icon: Users, route: 'people' },
  { id: 'integrations', label: 'Integrations', icon: Integration, route: 'integrations' },
  { id: 'sim-links', label: 'Links', icon: Link, route: 'simLinks' },
  { id: 'benchmark', label: 'Benchmark', icon: ChartColumn, route: 'benchmark' },
]

interface OrganizationNavAvailability {
  searchAvailable: boolean
  mothershipAvailable: boolean
  benchmarkEnabled?: boolean
  simLinksEnabled?: boolean
  peopleEnabled?: boolean
  meetingsEnabled?: boolean
}

export function buildOrganizationNavItems(
  organizationId: string,
  {
    searchAvailable,
    mothershipAvailable,
    benchmarkEnabled = false,
    simLinksEnabled = false,
    peopleEnabled = false,
    meetingsEnabled = false,
  }: OrganizationNavAvailability
): SidebarNavItemData[] {
  const routes = organizationRoutes(organizationId)
  const available: Record<OrganizationNavRoute, boolean> = {
    home: mothershipAvailable,
    search: searchAvailable,
    meetings: meetingsEnabled,
    people: peopleEnabled,
    integrations: searchAvailable,
    simLinks: simLinksEnabled,
    benchmark: benchmarkEnabled,
  }
  return ORGANIZATION_NAV_ENTRIES.filter(({ route }) => available[route]).map(
    ({ route, ...entry }) => ({
      ...entry,
      href: routes[route],
    })
  )
}
