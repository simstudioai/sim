'use client'

import { useFixtureSettingsActions } from '@/app/(product)/_lib/data/settings-providers'
import {
  useWhitelabelForm as useSharedWhitelabelForm,
  type WhitelabelSettings,
} from '@/app/(product)/_lib/shared/whitelabeling'

/** Fixtures keep an uploaded logo in the session rather than storing it. */
export function useWhitelabelForm(
  organizationId: string,
  initial: WhitelabelSettings,
  uploadWorkspaceId: string | undefined
) {
  const fixture = useFixtureSettingsActions()
  return useSharedWhitelabelForm(
    organizationId,
    initial,
    uploadWorkspaceId,
    fixture?.uploadBrandImage
  )
}
