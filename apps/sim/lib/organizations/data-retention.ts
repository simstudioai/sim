import { db } from '@sim/db'
import { type DataRetentionSettings, organization } from '@sim/db/schema'
import { filterUndefined } from '@sim/utils/object'
import { eq } from 'drizzle-orm'
import type { UpdateOrganizationDataRetentionBody } from '@/lib/api/contracts/organization'
import { getForeignWorkspaceTargetsReason } from '@/lib/billing/retention'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Changes the settings given and no others. The row is locked between reading and writing it, so
 * two admins saving different settings at once both succeed.
 */
export async function saveDataRetention(
  organizationId: string,
  changes: UpdateOrganizationDataRetentionBody
): Promise<{ organizationName: string; settings: DataRetentionSettings }> {
  const reason = await getForeignWorkspaceTargetsReason({
    organizationId,
    retentionOverrides: changes.retentionOverrides,
    piiRedaction: changes.piiRedaction,
  })
  if (reason) throw new OrchestrationError('validation', reason)
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ name: organization.name, settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
    if (!current) throw new OrchestrationError('not_found', 'Organization not found')
    const settings: DataRetentionSettings = { ...current.settings, ...filterUndefined(changes) }
    await tx
      .update(organization)
      .set({ dataRetentionSettings: settings, updatedAt: new Date() })
      .where(eq(organization.id, organizationId))
    return { organizationName: current.name, settings }
  })
}
