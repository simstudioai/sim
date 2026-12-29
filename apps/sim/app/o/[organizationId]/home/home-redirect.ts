import { organizationRoutes } from '@/lib/navigation/paths'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'

type HomeAccessContext = Pick<
  OrganizationSurfaceContext,
  'mothershipAvailable' | 'canBuild' | 'searchAccess'
>

/** Whether the viewer has any Home mode: Agent when they can build, Assistant and Search when they can search. */
export function canUseOrganizationHome(context: HomeAccessContext): boolean {
  return (context.mothershipAvailable && context.canBuild) || context.searchAccess.memberScoped
}

/**
 * Whether the viewer has organization chats: the Agent, to build with or to ask over Search. Every
 * surface listing or opening them (the sidebar, ⌘K, Recents, the extension) reads this one rule.
 */
export function canUseOrganizationChats(context: HomeAccessContext): boolean {
  return context.mothershipAvailable && (context.canBuild || context.searchAccess.memberScoped)
}

/** Where a viewer who cannot build goes instead of an Agent chat: Home's search modes, or the organization entry. */
export function getOrganizationHomeRedirect(
  context: HomeAccessContext,
  organizationId: string
): string | null {
  if (context.mothershipAvailable && context.canBuild) return null
  const routes = organizationRoutes(organizationId)
  return context.searchAccess.memberScoped ? routes.home : routes.root
}
