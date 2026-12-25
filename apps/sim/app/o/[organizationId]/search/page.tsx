import { notFound, redirect } from 'next/navigation'
import { createLoader, type SearchParams } from 'nuqs/server'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import {
  organizationHomeParsers,
  serializeOrganizationHome,
} from '@/app/o/[organizationId]/home/search-params'

const loadHome = createLoader(organizationHomeParsers)

/** Search is a mode of Home: an old Search link opens Home in Search mode with its query kept. */
export default async function OrganizationSearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user?.id) notFound()
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  const { q, mode } = await loadHome(searchParams)
  redirect(
    serializeOrganizationHome(organizationRoutes(organizationId).home, {
      q,
      mode: mode ?? 'search',
    })
  )
}
