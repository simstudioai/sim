import { redirect } from 'next/navigation'
import { searchParamsQuery, WORKSPACE_API_KEYS_PATH } from '@/lib/navigation/paths'
import { redirectToLandingSettings, redirectToPersonalBilling } from '@/lib/settings/landing'

interface AccountSettingsPageProps {
  params: Promise<{ section?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The retired account settings, which billing emails, Chat and saved links still open: each page
 * lands on the same section of product Settings. Personal API keys live in a workspace's API keys,
 * beside the workspace's own. Billing opens where the viewer manages their own plan: a personal
 * organization's Subscription (credit usage beneath it), or a team member's Personal billing in
 * General.
 */
export default async function AccountSettingsPage({
  params,
  searchParams,
}: AccountSettingsPageProps) {
  const [{ section = [] }, query] = await Promise.all([params, searchParams])
  const path = section.map(encodeURIComponent).join('/')
  const search = searchParamsQuery(query)
  const location = `/account/settings/${path}`
  if (section[0] === 'api-keys' || section[0] === 'apikeys') redirect(WORKSPACE_API_KEYS_PATH)
  if (section[0] === 'billing') {
    const subpath = section.slice(1).map(encodeURIComponent).join('/')
    return redirectToPersonalBilling(location, subpath, search)
  }
  return redirectToLandingSettings(location, path || 'general', search)
}
