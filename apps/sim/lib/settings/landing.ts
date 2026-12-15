import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { APP_ENTRY_PATH, loginHref, organizationRoutes, withQuery } from '@/lib/navigation/paths'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'

/**
 * A Settings path (`billing/credit-usage`) in the organization the viewer lands in, for a page
 * outside the product that cannot know one; `null` when they belong to no organization yet.
 */
export async function landingSettingsHref(
  session: { user: { id: string } },
  path: string
): Promise<string | null> {
  const organizationId = await getViewerOrganizationId(session.user.id)
  return organizationId ? organizationRoutes(organizationId).settingsSection(path) : null
}

/**
 * Answers a retired Settings URL, which emails, saved links and self-hosted deployments still open,
 * with `path` in product Settings, keeping the query. A signed-out viewer signs in and comes back
 * to `location`; one in no organization yet goes through the app entry, which provisions one.
 */
export async function redirectToLandingSettings(
  location: string,
  path: string,
  query: URLSearchParams
): Promise<never> {
  const userId = await requireViewer(location, query)
  const href = await landingSettingsHref({ user: { id: userId } }, path)
  redirect(href ? withQuery(href, query) : APP_ENTRY_PATH)
}

/**
 * Answers a retired personal billing URL with where the viewer manages their own plan: a personal
 * organization's Subscription, keeping `subpath` (`credit-usage`), or a team member's Personal
 * billing in General.
 */
export async function redirectToPersonalBilling(
  location: string,
  subpath: string,
  query: URLSearchParams
): Promise<never> {
  const billing = await personalBillingPath(await requireViewer(location, query))
  const href =
    subpath && billing.endsWith('/settings/billing') ? `${billing}/${subpath}` : billing
  redirect(withQuery(href, query))
}

/** The signed-in viewer's id; a signed-out one signs in and comes back to `location`. */
async function requireViewer(location: string, query: URLSearchParams): Promise<string> {
  const session = await getSession()
  if (!session?.user) redirect(loginHref(withQuery(location, query)))
  return session.user.id
}
