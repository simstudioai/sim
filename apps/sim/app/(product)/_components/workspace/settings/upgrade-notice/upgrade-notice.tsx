'use client'

import { Button } from '@sim/emcn/button'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface UpgradeNoticeProps {
  /** What the plan lacks, such as `Sandboxes require an active Max plan`. */
  message: string
  /** Members who cannot act on it see the reason without an action that would dead-end them. */
  canUpgrade: boolean
}

/**
 * A section the workspace's plan does not include: one line on the page's text edge, never a padded
 * block floating under the header, and Upgrade to Max top right in the header for those who may
 * upgrade (decision of 2026-12-17).
 */
export function UpgradeNotice({ message, canUpgrade }: UpgradeNoticeProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  return (
    <>
      {canUpgrade && (
        <SettingsHeaderActions>
          <Button iconLeft='I023' href={hrefFor(surfaceHref(scope, '/settings/billing/plans'))}>
            Upgrade to Max
          </Button>
        </SettingsHeaderActions>
      )}
      <Muted>{message}</Muted>
    </>
  )
}
