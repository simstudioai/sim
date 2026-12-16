import type { SessionPrincipal } from '@sim/auth/principal'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'

/**
 * The organization whose links `sim/` opens for this session: the viewer's, or `null`
 * when it belongs to none or Sim links are off there. Following a link and suggesting one both
 * read this, so a suggestion always resolves where it is followed.
 */
export async function resolveSimLinkOrganization(
  principal: SessionPrincipal
): Promise<string | null> {
  const organizationId = await getViewerOrganizationId(principal.userId)
  return organizationId && (await isSimLinksEnabled(organizationId)) ? organizationId : null
}
