'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'

/**
 * Serves both the route transition into a secret and the in-page Suspense boundary the
 * detail's `useQueryState` needs, so the chrome never flashes between the two.
 */
export default function SecretDetailLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const router = useRouter()

  return (
    <SettingsPanel
      back={{
        onSelect: () => leaveToSettingsPage(router, `/workspace/${workspaceId}/settings/secrets`),
      }}
    />
  )
}
