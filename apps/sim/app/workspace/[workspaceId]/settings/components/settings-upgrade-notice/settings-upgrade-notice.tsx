'use client'

import { Chip } from '@sim/emcn'
import { ArrowRight } from '@sim/emcn/icons'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'

interface SettingsUpgradeNoticeProps {
  /** Names the gated surface, e.g. `Sandboxes require an active Max plan`. */
  title: string
  /** One sentence on what the plan unlocks. */
  description: string
  /**
   * Whether to offer the upgrade action. Members who cannot act on it are shown
   * the reason without a button that would only dead-end them.
   */
  canUpgrade?: boolean
}

/**
 * Canonical wall for a surface gated behind the Max plan. Owns the copy rhythm
 * and the route to upgrade, so every gated section reads and behaves the same.
 *
 * The action lands on billing, which redirects a member who cannot manage
 * billing to the plan-comparison page instead — so it is never a dead end.
 */
export function SettingsUpgradeNotice({
  title,
  description,
  canUpgrade = false,
}: SettingsUpgradeNoticeProps) {
  const { navigateToSettings } = useSettingsNavigation()

  return (
    <div className='flex flex-col items-start gap-3'>
      <div>
        <h3 className='text-sm text-[var(--text-primary)]'>{title}</h3>
        <p className='mt-0.5 text-sm text-[var(--text-muted)]'>{description}</p>
      </div>
      {canUpgrade && (
        <Chip rightIcon={ArrowRight} onClick={() => navigateToSettings({ section: 'billing' })}>
          Upgrade to Max
        </Chip>
      )}
    </div>
  )
}
