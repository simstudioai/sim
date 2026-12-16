import { redirect } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

/** An organization's bare URL opens the first page the viewer has there. */
export default async function Page({
  params,
  searchParams,
}: ProductPageProps<{ organizationId: string }>) {
  const [{ organizationId }, query] = await Promise.all([params, searchParams])
  if (resolvePlatformMode() !== 'live')
    redirect(surfaceHref({ routePrefix: `/o/${organizationId}` }, '/home'))
  const [{ readOrganizationSurface }, { followProductRoute, productLocation }] = await Promise.all([
    import('@/app/(product)/_lib/data/surface'),
    import('@/app/(product)/_lib/data/route-resolution'),
  ])
  const surface = await readOrganizationSurface(organizationId)
  // The layout already rendered this outcome's denial or error state.
  if (surface.status !== 'ok') return null
  await followProductRoute(
    surface.organization,
    productLocation(surface.organization.routePrefix, query)
  )
  return null
}
