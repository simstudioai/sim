import { redirect } from 'next/navigation'
import { searchParamsQuery } from '@/lib/navigation/paths'
import { redirectToLandingSettings } from '@/lib/settings/landing'
import { accessRequestsSettingsUrl } from '@/ee/access-requests/lib/navigation'

interface AccessRequestsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The retired access-requests page, which request emails and saved links still open: an
 * `organizationId` opens that organization's Settings › Requests with the requester or reviewer
 * view the link names; without one, the viewer lands on Requests where they land.
 */
export default async function AccessRequestsPage({ searchParams }: AccessRequestsPageProps) {
  const params = await searchParams
  const query = searchParamsQuery(params)
  const organizationId = query.get('organizationId')
  query.delete('organizationId')
  if (organizationId)
    redirect(accessRequestsSettingsUrl(encodeURIComponent(organizationId), params))
  return redirectToLandingSettings('/access-requests', 'requests', query)
}
