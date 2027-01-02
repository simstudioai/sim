'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'

/**
 * Serves both the route transition into a secret and the in-page Suspense boundary the
 * detail's `useQueryState` needs, so the chrome never flashes between the two.
 */
export default function SecretDetailLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return (
    <SettingsDetailLoading backHref={`/workspace/${workspaceId}/settings/secrets`} title='Secret' />
  )
}
