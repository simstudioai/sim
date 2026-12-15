import { organization } from '@sim/db/schema'
import { requireAdminOrganization } from '@/lib/admin/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** A personal organization takes no team configuration and no member besides its owner. */
export const PERSONAL_ORGANIZATION_CONFIGURATION_REFUSAL =
  'The organization refuses this change: personal organizations hold no team configuration and no member besides their owner.'

/** A personal organization follows its owner's account: it converts or retires, never by hand. */
export const PERSONAL_ORGANIZATION_EDIT_REFUSAL =
  'Personal organizations cannot be renamed or deleted: they convert into a team when their owner starts one and retire when their owner joins one.'

/** A personal organization bills its owner's own plan: no organization balance or limits. */
export const PERSONAL_ORGANIZATION_BILLING_REFUSAL =
  "Personal organizations bill their owner's own plan: change the user's balance or limits instead."

/**
 * The team organization's name, or a 404, or a 409 carrying `refusal` for a personal
 * organization, refused before the write so the answer never depends on the database's triggers
 * being installed. Safe outside the write's transaction: an organization only ever converts from
 * personal to team, never back.
 */
export async function requireAdminTeamOrganization(
  organizationId: string,
  refusal: string = PERSONAL_ORGANIZATION_CONFIGURATION_REFUSAL
): Promise<{ name: string }> {
  const existing = await requireAdminOrganization(organizationId, {
    name: organization.name,
    kind: organization.kind,
  })
  if (existing.kind === 'personal') {
    throw new OrchestrationError('conflict', refusal)
  }
  return { name: existing.name }
}
