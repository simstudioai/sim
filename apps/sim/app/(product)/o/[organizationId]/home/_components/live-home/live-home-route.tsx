import { HydrationBoundary } from '@tanstack/react-query'
import { cookies, headers } from 'next/headers'
import { greetingInZone } from '@/app/(product)/_lib/data/home-model'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { prefetchHome } from '@/app/(product)/_lib/data/prefetch-home'
import { followProductRoute, productLocation } from '@/app/(product)/_lib/data/route-resolution'
import { readOrganizationSurface } from '@/app/(product)/_lib/data/surface'
import { LiveHome } from '@/app/(product)/o/[organizationId]/home/_components/live-home/live-home'

interface LiveHomeRouteProps {
  searchParams: Record<string, string | string[] | undefined>
}

/** The live Home entry: the legacy page's gate, then its cheap reads for first paint. */
export async function LiveHomeRoute({ searchParams }: LiveHomeRouteProps) {
  const surface = await readOrganizationSurface()
  // The layout already rendered this outcome's login, denial or error state.
  if (surface.status !== 'ok') return null
  await followProductRoute(
    surface.organization,
    productLocation(surfaceHref(surface.organization, '/home'), searchParams)
  )
  const [state, cookieStore, headerStore] = await Promise.all([
    prefetchHome(surface.organization),
    cookies(),
    headers(),
  ])
  const greeting = greetingInZone(Date.now(), { cookies: cookieStore, headers: headerStore })
  return (
    <HydrationBoundary state={state}>
      <LiveHome serverGreeting={greeting} />
    </HydrationBoundary>
  )
}
