import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import {
  type BooleanPermissionGroupConfigKey,
  PLATFORM_FEATURES,
} from '@/lib/permission-groups/features'

/** The features an organization must not be offered, because their feature flag is off for it. */
export async function listUnavailableFeatures(
  organizationId: string
): Promise<BooleanPermissionGroupConfigKey[]> {
  const available = await Promise.all(
    PLATFORM_FEATURES.map(({ flag }) => !flag || isFeatureEnabled(flag, { orgId: organizationId }))
  )
  return PLATFORM_FEATURES.filter((_, index) => !available[index]).map(({ configKey }) => configKey)
}
