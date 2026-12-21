import { organizationRoutes } from '@/lib/navigation/paths'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'

export function getOrganizationHomeRedirect(
  context: Pick<OrganizationSurfaceContext, 'mothershipAvailable' | 'canBuild' | 'searchAccess'>,
  organizationId: string
): string | null {
  if (context.mothershipAvailable && context.canBuild) return null
  const routes = organizationRoutes(organizationId)
  return context.searchAccess.memberScoped ? routes.search : routes.root
}
