import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import type { CurrentUserSettingsApi, UserProfileApiUser } from '@/lib/api/contracts/user'
import type { OperationUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { isCapabilityWithheldForUser } from '@/lib/permission-groups/user-scope.server'
import { userAccountOperations } from '@/lib/users/application/operations'
import { authorizeAccountPreferences } from '@/lib/users/application/preferences-authorization'
import { getUserProfile, getUserSettings } from '@/lib/users/queries'

const logger = createLogger('CurrentUserSettings')

/**
 * Whether the person's organization turned browser telemetry off, or `null` when that cannot be
 * read. A failed lookup must not take the rest of the person's settings down with it.
 */
async function readTelemetryWithheld(
  principal: Principal,
  userId: string
): Promise<boolean | null> {
  try {
    // permission-group-enforced: telemetry.browser — the browser collects only when the settings read reports it on
    return await withoutExemptionListener(() =>
      isCapabilityWithheldForUser(userId, 'telemetry.browser', {
        grants: principalHoldsGrants(principal, userId),
      })
    )
  } catch (error) {
    logger.warn('Could not read the browser telemetry policy; reporting telemetry off', {
      userId,
      error,
    })
    return null
  }
}

export const getCurrentUserProfileUseCase: OperationUseCase<
  typeof userAccountOperations.readProfile,
  Record<string, never>,
  UserProfileApiUser
> = {
  operation: userAccountOperations.readProfile,
  async execute({ principal }) {
    const userId = await authorizeAccountPreferences(principal, userAccountOperations.readProfile)
    const profile = await getUserProfile(userId)
    if (!profile) throw new OrchestrationError('not_found', 'User not found')
    return profile
  },
}

export const getCurrentUserSettingsUseCase: OperationUseCase<
  typeof userAccountOperations.readSettings,
  Record<string, never>,
  CurrentUserSettingsApi
> = {
  operation: userAccountOperations.readSettings,
  async execute({ principal }) {
    const userId = await authorizeAccountPreferences(principal, userAccountOperations.readSettings)
    const [settings, telemetryWithheld] = await Promise.all([
      getUserSettings(userId),
      readTelemetryWithheld(principal, userId),
    ])
    return {
      ...settings,
      // Unknown policy reports telemetry off; turning it on re-checks the policy on save.
      telemetryEnabled: settings.telemetryEnabled && telemetryWithheld === false,
      telemetryManagedByOrganization: telemetryWithheld === true,
    }
  },
}
