'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'

interface CreditUsageLoadingProps {
  backHref: string
}

/**
 * Shared credit-usage loading chrome with an explicit navigation destination.
 */
export function CreditUsageLoading({ backHref }: CreditUsageLoadingProps) {
  const router = useRouter()

  return (
    <SettingsPanel
      back={{ onSelect: () => leaveToSettingsPage(router, backHref) }}
      title='Credit usage'
    />
  )
}

/**
 * Workspace route-level loading fallback used by Next.js and `page.tsx`.
 */
export default function WorkspaceCreditUsageLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <CreditUsageLoading backHref={`/workspace/${workspaceId}/settings/billing`} />
}
