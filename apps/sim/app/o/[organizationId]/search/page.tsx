import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'

/** Search is a mode of Home: an old Search link opens Home in Search mode with its query kept. */
export default async function OrganizationSearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user?.id) notFound()
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const entry of [value ?? []].flat()) query.append(key, entry)
  }
  if (!query.has('mode')) query.set('mode', 'search')
  redirect(`${organizationRoutes(organizationId).home}?${query}`)
}
