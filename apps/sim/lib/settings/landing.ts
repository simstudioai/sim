import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { personalBillingPath } from '@/lib/billing/personal-billing-link'
import { APP_ENTRY_PATH, loginHref, organizationRoutes, withQuery } from '@/lib/navigation/paths'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { isOrganizationSettingsSection } from '@/lib/settings/section-availability'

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
 * with `path` in product Settings, keeping the query. A section the viewer's organization does not
 * offer them (Requests in a personal organization, a member opening an admin's page) opens
 * General instead of a 404. A signed-out viewer signs in and comes back to `location`; one in no
 * organization yet goes through the app entry, which provisions one.
 */
export async function redirectToLandingSettings(
  location: string,
  path: string,
  query: URLSearchParams
): Promise<never> {
  const userId = await requireViewer(location, query)
  const organizationId = await getViewerOrganizationId(userId)
  if (!organizationId) redirect(APP_ENTRY_PATH)
  const [section] = path.split('/')
  const offered =
    !isOrganizationSettingsSection(section) ||
    (await authorizeOrganizationSettingsSection({ organizationId, userId, section }))
  const routes = organizationRoutes(organizationId)
  redirect(
    offered ? withQuery(routes.settingsSection(path), query) : routes.settingsSection('general')
  )
}

/**
 * Answers a retired personal billing URL with where the viewer manages their own plan (see
 * {@link personalBillingPath}), keeping `subpath` (`credit-usage`) and the query.
 */
export async function redirectToPersonalBilling(
  location: string,
  subpath: string,
  query: URLSearchParams
): Promise<never> {
  const userId = await requireViewer(location, query)
  redirect(withQuery(await personalBillingPath(userId, subpath), query))
}

/** The signed-in viewer's id; a signed-out one signs in and comes back to `location`. */
export async function requireViewer(location: string, query: URLSearchParams): Promise<string> {
  const session = await getSession()
  if (!session?.user) redirect(loginHref(withQuery(location, query)))
  return session.user.id
}
