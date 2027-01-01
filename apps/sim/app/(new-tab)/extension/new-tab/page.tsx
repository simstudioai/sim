import { Suspense } from 'react'
import type { SessionPrincipal } from '@sim/auth/principal'
import { dehydrate, HydrationBoundary } from '@tanstack/react-query'
import { HomeFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { getNewTabOrigins } from '@/lib/core/security/extension'
import { resolveRolledOutOrganizationId } from '@/lib/navigation/resolve-app-entry'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { ExtensionOrganization } from '@/app/extension/o/[organizationId]/organization'
import { ExtensionShell } from '@/app/extension/shell'
import { ExtensionWorkspaces } from '@/app/extension/workspaces'
import { canUseOrganizationChats } from '@/app/o/[organizationId]/home/home-redirect'
import { prefetchOrganizationChats, prefetchSearchHistory } from '@/app/o/[organizationId]/prefetch'

export const metadata = { title: 'Sim Home', robots: { index: false, follow: false } }

export default function NewTabPage() {
  return (
    <ExtensionShell origins={getNewTabOrigins()}>
      <Suspense fallback={<HomeFallback />}>
        <Home />
      </Suspense>
    </ExtensionShell>
  )
}

async function Home() {
  const session = await getSession()
  if (!session?.user) return null
  const organizationId = await resolveRolledOutOrganizationId(session)
  const context = organizationId
    ? await getOrganizationSurfaceContext(organizationId, session.user.id)
    : null
  if (context && canUseOrganizationChats(context)) {
    // Recents' reads, settled with the client's keys so the row shows with the composer.
    const queryClient = getQueryClient()
    const principal: SessionPrincipal = {
      kind: 'session',
      userId: session.user.id,
      sessionId: session.session.id,
    }
    await Promise.all([
      prefetchOrganizationChats(queryClient, context.organization.id, principal),
      context.searchAccess.memberScoped &&
        prefetchSearchHistory(queryClient, context.organization.id, principal),
    ])
    return (
      <HydrationBoundary state={dehydrate(queryClient)}>
        <ExtensionOrganization
          key={organizationId}
          context={context}
          newTab={{ userName: session.user.name }}
        />
      </HydrationBoundary>
    )
  }
  return <ExtensionWorkspaces openInApp />
}
