import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes, ZOOM_MARKETPLACE_PATH } from '@/lib/navigation/paths'
import { resolveRolledOutOrganizationId } from '@/lib/navigation/resolve-app-entry'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { AuthHeader, AuthShell } from '@/app/(auth)/components'
import { serializeIntegrationView } from '@/app/o/[organizationId]/integrations/search-params'

export const metadata: Metadata = {
  title: 'Connect Zoom to Sim Search',
  robots: { index: false, follow: false },
}

/** Resolve the Marketplace's single install URL to the viewer's Zoom connection page. */
export default async function ZoomMarketplacePage() {
  const session = await getSession()
  if (!session?.user) {
    redirect(
      buildAuthCrossLink('/login', { callbackUrl: ZOOM_MARKETPLACE_PATH, isInviteFlow: false })
    )
  }

  const organizationId = await resolveRolledOutOrganizationId(session)
  if (!organizationId) {
    return (
      <AuthShell>
        <AuthHeader
          title='Zoom Search is unavailable'
          description='Ask your organization admin to enable Sim Search. If you’re using the wrong account, sign out of Sim and open this link again.'
        />
      </AuthShell>
    )
  }

  redirect(
    serializeIntegrationView(organizationRoutes(organizationId).integrations, {
      integration: 'source:zoom',
    })
  )
}
