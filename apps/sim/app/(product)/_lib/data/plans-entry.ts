import 'server-only'
import { redirect } from 'next/navigation'
import {
  buildHostedUpgradeUrl,
  DEFAULT_UPGRADE_HEADER,
  parseUpgradeReason,
  UPGRADE_REASON_COPY,
} from '@/lib/billing/upgrade-reasons'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { readOrganizationSurface } from '@/app/(product)/_lib/data/surface'

/**
 * The gates in front of an organization's plans: a self-hosted deployment buys its plan on the
 * hosted app, a deployment without billing has no plans to show, and an Enterprise plan changes
 * with sales, so its plans page is its Subscription. Returns what the picker renders, or nothing
 * when the shell already answered a failed surface read.
 */
export async function resolvePlansEntry(query: Record<string, string | string[] | undefined>) {
  const reason = parseUpgradeReason(query)
  const surface = await readOrganizationSurface()
  if (surface.status !== 'ok') return null
  const { organization, deployment, settingsFeatures, viewer } = surface.organization
  if (!deployment.hosted) redirect(buildHostedUpgradeUrl(reason))
  if (!deployment.billingEnabled) redirect('/')
  if (settingsFeatures.hasEnterprisePlan)
    redirect(surfaceHref(surface.organization, '/settings/billing'))
  return {
    organizationId: organization.id,
    personal: settingsFeatures.personal,
    canManage: viewer.isAdmin,
    header: reason ? UPGRADE_REASON_COPY[reason].header : DEFAULT_UPGRADE_HEADER,
  }
}
