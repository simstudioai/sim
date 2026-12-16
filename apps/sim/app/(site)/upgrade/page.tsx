import { redirect } from 'next/navigation'
import { parseUpgradeReason, UPGRADE_REASON_PARAM } from '@/lib/billing/upgrade-reasons'
import { WORKSPACES_PATH, withQuery } from '@/lib/navigation/paths'
import { landingSettingsHref, requireViewer } from '@/lib/settings/landing'

/**
 * Public upgrade entry, for callers that cannot know an organization — a self-hosted deployment
 * linking its users to the hosted plans, or an email. Plans belong to the organization's billing,
 * so a member lands on the plans of the organization `/o` would open. A viewer in no organization
 * yet goes through `/workspace`, which owns first-workspace creation and carries the reason on.
 */
export default async function UpgradePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const reason = parseUpgradeReason(await searchParams)
  const query = new URLSearchParams(reason ? { [UPGRADE_REASON_PARAM]: reason } : {})
  const userId = await requireViewer('/upgrade', query)
  const plans = await landingSettingsHref({ user: { id: userId } }, 'billing/plans')
  redirect(withQuery(plans ?? `${WORKSPACES_PATH}?redirect=upgrade`, query))
}
