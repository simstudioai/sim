'use client'

import { Chip } from '@sim/emcn'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'

interface SettingsUpgradeNoticeProps {
  /** Names the gated surface, e.g. `Sandboxes require an active Max plan`. */
  title: string
  /** A consequence the title doesn't already state. Omit a line that restates the title. */
  description?: string
  /**
   * Whether to offer the upgrade action. Members who cannot act on it are shown
   * the reason without a button that would only dead-end them.
   */
  canUpgrade?: boolean
}

/**
 * Canonical wall for a surface gated behind a plan (Max or Enterprise): one row, with a Max upgrade
 * as its bordered button, so every gated section reads and behaves the same. On a page, put it in a
 * "Plan" section.
 *
 * The action lands on billing, which redirects a member who cannot manage
 * billing to the plan-comparison page instead — so it is never a dead end.
 */
export function SettingsUpgradeNotice({
  title,
  description,
  canUpgrade = false,
}: SettingsUpgradeNoticeProps) {
  return (
    <SettingsRow label={title} description={description}>
      {canUpgrade ? <UpgradeToMaxChip /> : null}
    </SettingsRow>
  )
}

/** A gate without an upgrade (an Enterprise plan, a member) never reads the settings router. */
function UpgradeToMaxChip() {
  const { navigateToSettings } = useSettingsNavigation()
  return (
    <Chip variant='border-shadow' onClick={() => navigateToSettings({ section: 'billing' })}>
      Upgrade to Max
    </Chip>
  )
}
