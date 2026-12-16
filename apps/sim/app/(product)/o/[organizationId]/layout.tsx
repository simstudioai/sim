import type { ReactNode } from 'react'
import { notFound, redirect } from 'next/navigation'
import { SurfaceUnavailable } from '@/app/(product)/_components/shell-gate/shell-gate'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

interface OrganizationLayoutProps {
  children: ReactNode
  params: Promise<{ organizationId: string }>
}

/**
 * Authorizes the organization the URL names on a client navigation, which skips the shell: a
 * viewer outside it gets not found, one whose organization retired goes where they land now, and a
 * failed read gets the unavailable state.
 */
export default async function OrganizationLayout({ children, params }: OrganizationLayoutProps) {
  if (resolvePlatformMode() !== 'live') return children
  const [{ organizationId }, { readOrganizationSurface }, { deniedSurfaceHref }] =
    await Promise.all([
      params,
      import('@/app/(product)/_lib/data/surface'),
      import('@/app/(product)/_lib/data/route-resolution'),
    ])
  const surface = await readOrganizationSurface(organizationId)
  if (surface.status === 'denied') {
    const href = await deniedSurfaceHref(surface.retired)
    if (href) redirect(href)
    notFound()
  }
  if (surface.status !== 'ok') return <SurfaceUnavailable />
  return children
}
