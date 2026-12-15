import { redirect } from 'next/navigation'
import { organizationRoutes, searchParamsQuery, withQuery } from '@/lib/navigation/paths'
import { redirectToLandingSettings } from '@/lib/settings/landing'

interface AccessRequestsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The retired access-requests page, which request emails and saved links still open: an
 * `organizationId` hands off to that organization's entry, which carries the requester or reviewer
 * view into Settings › Requests; without one, the viewer lands on Requests where they land.
 */
export default async function AccessRequestsPage({ searchParams }: AccessRequestsPageProps) {
  const query = searchParamsQuery(await searchParams)
  const organizationId = query.get('organizationId')
  query.delete('organizationId')
  if (organizationId)
    redirect(withQuery(organizationRoutes(encodeURIComponent(organizationId)).accessRequests, query))
  return redirectToLandingSettings('/access-requests', 'requests', query)
}
