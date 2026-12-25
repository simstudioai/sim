import { db } from '@sim/db'
import { apiKey } from '@sim/db/schema'
import { and, eq, notLike } from 'drizzle-orm'
import { DELEGATION_KEY_NAME_PREFIX } from '@/lib/api-key/reserved-names'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import type { PersonSubject } from '@/lib/permission-groups/governed-subject'
import { resolvePersonalKeyAccess } from '@/lib/permission-groups/resolve.server'

/**
 * Whether a person whose group withholds API keys still has personal keys to manage: one they hold,
 * which they can always see and delete, or a Search key the organization lets them create.
 */
export async function managesOwnPersonalKeys(
  person: PersonSubject,
  organizationId: string
): Promise<boolean> {
  const { userId } = person
  const [held] = await db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.userId, userId),
        eq(apiKey.type, 'personal'),
        notLike(apiKey.name, `${DELEGATION_KEY_NAME_PREFIX}%`)
      )
    )
    .limit(1)
  if (held) return true
  if (!(await readOrganizationRole(userId, organizationId))) return false
  const { config, searchApiGranted } = await resolvePersonalKeyAccess(person, organizationId)
  return searchApiGranted && !capabilityDeniedBy('knowledge.use', config)
}
