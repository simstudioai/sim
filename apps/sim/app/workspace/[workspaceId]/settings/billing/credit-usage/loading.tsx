'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'

/** Workspace route-level loading fallback used by Next.js and `page.tsx`. */
export default function WorkspaceCreditUsageLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return (
    <SettingsDetailLoading
      backHref={`/workspace/${workspaceId}/settings/billing`}
      title='Credit usage'
    />
  )
}
