import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { getOrganizationSurfaceGate } from '@/lib/organizations/surface'
import { ExtensionWorkspaces } from '@/app/(site)/extension/workspaces'

/**
 * Opens the viewer's organization chat when they can use it, and the workspace picker otherwise. A
 * personal organization opens its chat like a team's, as desktop quick chat does from its pages.
 */
export default async function ExtensionPage() {
  const session = await getSession()
  if (session?.user) {
    const organizationId = await getViewerOrganizationId(session.user.id)
    if (organizationId) {
      const gate = await getOrganizationSurfaceGate(organizationId, session.user.id)
      if (gate?.mothershipAvailable) {
        redirect(`/extension/o/${encodeURIComponent(organizationId)}`)
      }
    }
  }
  return <ExtensionWorkspaces />
}
