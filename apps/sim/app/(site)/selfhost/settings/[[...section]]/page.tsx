import { isHosted } from '@/lib/core/config/env-flags'
import { searchParamsQuery } from '@/lib/navigation/paths'
import { redirectToLandingSettings, redirectToPersonalBilling } from '@/lib/settings/landing'

interface SelfHostSettingsPageProps {
  params: Promise<{ section?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The retired self-host settings, which self-hosted deployments still link: each page lands on the
 * same section of product Settings, Chat keys on Sim Chat's API keys (General where Sim Chat is not
 * offered: a self-hosted deployment), and Billing where the viewer manages their own plan.
 */
export default async function SelfHostSettingsPage({
  params,
  searchParams,
}: SelfHostSettingsPageProps) {
  const [{ section = [] }, query] = await Promise.all([params, searchParams])
  const path = section.map(encodeURIComponent).join('/')
  const location = `/selfhost/settings/${path}`
  const search = searchParamsQuery(query)
  if (path === 'billing') return redirectToPersonalBilling(location, '', search)
  const target = path === 'chat-keys' ? (isHosted ? 'sim-chat' : 'general') : path || 'general'
  return redirectToLandingSettings(location, target, search)
}
