import { db } from '@sim/db'
import { isMothershipPlanEnabled } from '@/lib/core/config/env-flags'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import type { DbOrTx } from '@/lib/db/types'
import { verifyEffectiveSuperUser } from '@/lib/permissions/super-user'

/** Model, effort and Fast controls share one deployment-wide AppConfig gate. */
export function isMothershipModelSelectorEnabled(): Promise<boolean> {
  return isFeatureEnabled('mothership-model-selector')
}

/** The deployment opt-in plus an effective super-user (platform admin with Super User Mode on). */
async function isSuperUserPreviewEnabled(userId: string, executor: DbOrTx = db): Promise<boolean> {
  if (!isMothershipPlanEnabled) return false
  return (await verifyEffectiveSuperUser(userId, executor)).effectiveSuperUser
}

/** Plan is limited to effective super-users on a deployment that opts in. */
export function isPlanModeEnabled(userId: string): Promise<boolean> {
  return isSuperUserPreviewEnabled(userId)
}

/** Graph reads, writes and management use the same super-user gate as Plan. */
export function isMemorySpacesEnabled(userId: string, executor?: DbOrTx): Promise<boolean> {
  return isSuperUserPreviewEnabled(userId, executor)
}
