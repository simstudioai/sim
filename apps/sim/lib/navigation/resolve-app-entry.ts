import { organizationRoutes, WORKSPACES_PATH } from '@/lib/navigation/paths'
import { ensureViewerOrganization } from '@/lib/organizations/application/viewer-organization'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'

/**
 * Routes every viewer to their organization, whose root opens the first page they have there, so
 * the landing is decided in one place. An account not yet in any organization (one the
 * backfill has not reached, or whose signup provisioning failed) is provisioned into one first,
 * through the same idempotent command the product shell runs, so it lands as a provisioned account
 * does. Only an account that no longer exists falls back to the workspace loader, which recovers
 * the session. The default landing never opens settings: a viewer who did not ask for settings must
 * not be dropped into them.
 */
export async function resolveAppEntryPath(session: {
  user: { id: string }
  session: { id: string }
}): Promise<string> {
  const organizationId =
    (await getViewerOrganizationId(session.user.id)) ??
    (await ensureViewerOrganization.execute({
      principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
      input: {},
    }))
  return organizationId ? organizationRoutes(organizationId).root : WORKSPACES_PATH
}
