import { organization } from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { requireAdminOrganization } from '@/lib/admin/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const PERSONAL_ORGANIZATION_CONFIGURATION_REFUSAL =
  'The organization refuses this change: personal organizations hold no team configuration and no member besides their owner.'

/** A personal organization follows its owner's account: it converts or retires, never by hand. */
export const PERSONAL_ORGANIZATION_EDIT_REFUSAL =
  'Personal organizations cannot be renamed or deleted: they convert into a team when their owner starts one and retire when their owner joins one.'

/**
 * The team organization's name, or a 404, or a 409 for a personal organization, refused before the
 * write so the answer never depends on the database's triggers being installed.
 */
export async function requireAdminTeamOrganization(
  organizationId: string
): Promise<{ name: string }> {
  const existing = await requireAdminOrganization(organizationId, {
    name: organization.name,
    kind: organization.kind,
  })
  if (existing.kind === 'personal') {
    throw new OrchestrationError('conflict', PERSONAL_ORGANIZATION_CONFIGURATION_REFUSAL)
  }
  return { name: existing.name }
}

/**
 * A write the database refused by a check constraint or trigger (a personal organization takes no
 * team configuration and no member beyond its owner) as a 409; any other error unchanged.
 */
export function asPersonalOrganizationRefusal(error: unknown): unknown {
  if (getPostgresErrorCode(error) === '23514') {
    return new OrchestrationError('conflict', PERSONAL_ORGANIZATION_CONFIGURATION_REFUSAL)
  }
  return error
}
