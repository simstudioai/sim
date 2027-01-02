import { Suspense } from 'react'
import { dehydrate, HydrationBoundary } from '@tanstack/react-query'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { HomeFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { OrganizationHome } from '@/app/o/[organizationId]/home/home'
import { canUseOrganizationHome } from '@/app/o/[organizationId]/home/home-redirect'
import { prefetchSearchHistory } from '@/app/o/[organizationId]/prefetch'

export const metadata: Metadata = {
  title: 'Home',
}

export default async function OrganizationHomePage({
  params,
}: {
  params: Promise<{ organizationId: string }>
}) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user?.id) notFound()
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  if (!canUseOrganizationHome(context)) redirect(organizationRoutes(organizationId).root)
  const queryClient = getQueryClient()
  if (context.searchAccess.memberScoped)
    await prefetchSearchHistory(queryClient, organizationId, {
      kind: 'session',
      userId: session.user.id,
      sessionId: session.session.id,
    })

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <Suspense fallback={<HomeFallback />}>
        <OrganizationHome userId={session.user.id} userName={session.user.name} />
      </Suspense>
    </HydrationBoundary>
  )
}
