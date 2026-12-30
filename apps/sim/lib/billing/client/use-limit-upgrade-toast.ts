'use client'

import { useCallback } from 'react'
import { toast } from '@sim/emcn'
import { useParams, useRouter } from 'next/navigation'
import { buildUpgradeHref, type UpgradeReason } from '@/lib/billing/upgrade-reasons'

/**
 * Returns a callback that surfaces a usage-limit error as an actionable toast (a fixed
 * `Couldn't X` title, the limit message as its description) with an "Upgrade" button
 * deep-linking to the reason-tagged upgrade page.
 *
 * The toast persists until dismissed (emcn keeps actionable toasts open), so the
 * user always has the upgrade path within reach when they hit a limit.
 */
export function useLimitUpgradeToast() {
  const router = useRouter()
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return useCallback(
    (reason: UpgradeReason, title: string, message: string) => {
      toast.error(title, {
        description: message,
        action: {
          label: 'Upgrade',
          onClick: () => router.push(buildUpgradeHref(workspaceId, reason)),
        },
      })
    },
    [router, workspaceId]
  )
}
