import { Suspense } from 'react'
import { createLogger } from '@sim/logger'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { HomeFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { isChatEnabled } from '@/lib/core/config/env-flags'
import {
  getOrganizationSurfaceContext,
  type OrganizationSurfaceContext,
} from '@/lib/organizations/surface'
import { getWorkspaceHostContextForViewer } from '@/lib/workspaces/host-context'
import { Home } from './home'

const logger = createLogger('WorkspaceHomePage')

export const metadata: Metadata = {
  title: 'Home',
}

export default async function HomePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params

  // The layout redirects too, but pages and layouts resolve concurrently — without
  // this the page still renders on its way out.
  if (!isChatEnabled) {
    redirect(`/workspace/${workspaceId}`)
  }

  const session = await getSession()
  const userId = session?.user?.id

  return (
    <Suspense fallback={<HomeFallback />}>
      <Home
        userName={session?.user?.name}
        userId={userId}
        organizationContext={userId ? loadOrganizationContext(workspaceId, userId) : undefined}
      />
    </Suspense>
  )
}

/**
 * The workspace's organization, for the organization's members: Home shows its Recents and
 * widgets. Not awaited, so Home renders after the session alone; the sections stream in. They
 * are extra: a failed lookup drops them, never the page.
 */
async function loadOrganizationContext(
  workspaceId: string,
  userId: string
): Promise<OrganizationSurfaceContext | null> {
  try {
    const host = await getWorkspaceHostContextForViewer(workspaceId, userId)
    if (!host?.hostOrganizationId || !host.viewer.isHostOrganizationMember) return null
    return await getOrganizationSurfaceContext(host.hostOrganizationId, userId)
  } catch (error) {
    logger.warn('Home organization sections unavailable', { workspaceId, error })
    return null
  }
}
