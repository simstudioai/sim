'use client'

import { Button } from '@sim/emcn/button'
import { PlatformSurface } from '@sim/emcn-platform/surface/platform-surface'
import { SIM_SITE_URL } from '@sim/utils/site'
import styles from '@/app/(product)/_components/consent-banner/consent-banner.module.css'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import { useConsentBanner } from '@/app/(product)/_lib/data/cookie-consent'

interface ConsentBannerProps {
  /** The page's own: a deployed chat is light whatever its visitor's device prefers. */
  theme: 'system' | 'light'
}

/**
 * Hosted cookie consent on the product root: a non-modal card docked opposite the notification tray
 * that never dims or blocks the page. Customize expands the same card into the category switches.
 * Accept and reject carry the same weight, as GDPR requires.
 */
export function ConsentBanner({ theme }: ConsentBannerProps) {
  const { visible, expanded, allowedActions, categories, stage, customize, choose, save } =
    useConsentBanner()
  if (!visible) return null
  return (
    <PlatformSurface theme={theme}>
      <section
        aria-label='Cookie preferences'
        className={styles.banner}
        data-material='floating'
        data-elevation='control'
      >
        <div className={styles.copy}>
          <span data-type='T043'>Cookies</span>
          <p className={styles.description} data-type='T052'>
            Necessary cookies keep Sim working. Optional cookies help us understand usage, measure
            campaigns, and personalize ads on other sites. You can change or withdraw consent at any
            time in Privacy settings or through our{' '}
            <a href={`${SIM_SITE_URL}/cookie-policy`} target='_blank' rel='noopener noreferrer'>
              Cookie Policy
            </a>
            .
          </p>
        </div>
        {expanded && (
          <div className={styles.categories}>
            {categories.map((category) => (
              <SwitchRow
                key={category.name}
                label={category.title}
                description={category.description}
                checked={category.checked}
                disabled={category.locked}
                onCheckedChange={(checked) => stage(category.name, checked)}
              />
            ))}
          </div>
        )}
        <div className={styles.footer}>
          <div className={styles.actions}>
            {!expanded && allowedActions.includes('customize') && (
              <Button size='sm' onClick={() => customize()}>
                Customize
              </Button>
            )}
          </div>
          <div className={styles.actions}>
            {allowedActions.includes('reject') && (
              <Button size='sm' onClick={() => void choose('reject')}>
                Reject all
              </Button>
            )}
            {allowedActions.includes('accept') && (
              <Button size='sm' onClick={() => void choose('accept')}>
                Accept all
              </Button>
            )}
            {expanded && (
              <Button size='sm' variant='primary' onClick={() => void save()}>
                Save
              </Button>
            )}
          </div>
        </div>
      </section>
    </PlatformSurface>
  )
}
