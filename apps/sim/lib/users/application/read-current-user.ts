import type { CurrentUserSettingsApi, UserProfileApiUser } from '@/lib/api/contracts/user'
import type { OperationUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isCapabilityWithheldForUser } from '@/lib/permission-groups/user-scope.server'
import { userAccountOperations } from '@/lib/users/application/operations'
import { authorizeAccountPreferences } from '@/lib/users/application/preferences-authorization'
import { getUserProfile, getUserSettings } from '@/lib/users/queries'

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
      // permission-group-enforced: telemetry.browser — the browser collects only when this reads true
      isCapabilityWithheldForUser(userId, 'telemetry.browser'),
    ])
    return {
      ...settings,
      telemetryEnabled: settings.telemetryEnabled && !telemetryWithheld,
      telemetryManagedByOrganization: telemetryWithheld,
    }
  },
}
