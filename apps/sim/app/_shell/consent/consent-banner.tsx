'use client'

import { Chip } from '@sim/emcn-legacy'
import { SIM_SITE_URL } from '@sim/utils/site'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { CONSENT_LINK_CLASS, ConsentPreferences } from '@/app/_shell/consent/consent-preferences'
import { useConsentBanner } from '@/app/(product)/_lib/data/cookie-consent'

/** Shared expo-out easing and timings, matching the toast stack's motion. */
const EASE = [0.22, 1, 0.36, 1] as const
const ENTER_TRANSITION = { duration: 0.28, ease: EASE } as const
const EXPAND_TRANSITION = { duration: 0.22, ease: EASE } as const

const CATEGORIES_COLLAPSED = { height: 0, opacity: 0 } as const
const CATEGORIES_OPEN = { height: 'auto', opacity: 1 } as const

/**
 * Cookie consent banner — a non-modal card docked bottom-left, opposite the
 * toast stack and wearing the same chrome. It never dims, blocks, or reflows
 * the page, and "Customize" expands this same card into the per-category
 * switches rather than opening a dialog over the app.
 *
 * Visibility and the available actions come from the jurisdiction policy the
 * consent runtime resolves, so the banner is absent entirely where no consent
 * is required and never offers an action the policy does not allow. Accept and
 * reject carry identical weight, which GDPR requires.
 *
 * It follows the visitor's theme. Every surface it can appear on either pins
 * the light layer on `<html>` through `ThemeProvider`'s forced theme, or is a
 * themed app page where inheriting is what should happen — the card no longer
 * decides for itself.
 *
 * When it shows, and what it offers, is `useConsentBanner`'s rule, which the product root's banner
 * shares: never volunteered from the generic policy the runtime substitutes when its policy lookup
 * fails, while a dialog the visitor opened themselves always renders.
 */
export function ConsentBanner() {
  const { visible, expanded, allowedActions, customize, choose, save } = useConsentBanner()
  const prefersReducedMotion = useReducedMotion()
  const enterOffset = prefersReducedMotion ? 0 : 8

  return (
    <AnimatePresence>
      {visible && (
        <motion.section
          aria-label='Cookie preferences'
          initial={{ opacity: 0, y: enterOffset }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: enterOffset }}
          transition={ENTER_TRANSITION}
          className='fixed bottom-4 left-4 z-[var(--z-toast)] flex w-[min(100vw-2rem,380px)] flex-col gap-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 shadow-overlay'
        >
          <div className='flex flex-col gap-1'>
            <p className='text-[var(--text-body)] text-sm leading-5'>Cookies</p>
            <p className='text-[var(--text-muted)] text-small leading-[18px]'>
              Necessary cookies keep Sim working. Optional cookies help us understand usage, measure
              campaigns, and personalize ads on other sites. You can change or withdraw consent at
              any time in Privacy settings or through our{' '}
              <a
                href={`${SIM_SITE_URL}/cookie-policy`}
                target='_blank'
                rel='noopener noreferrer'
                className={CONSENT_LINK_CLASS}
              >
                Cookie Policy
              </a>
              .
            </p>
          </div>

          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                key='categories'
                initial={CATEGORIES_COLLAPSED}
                animate={CATEGORIES_OPEN}
                exit={CATEGORIES_COLLAPSED}
                transition={EXPAND_TRANSITION}
                className='overflow-hidden'
              >
                <ConsentPreferences />
              </motion.div>
            )}
          </AnimatePresence>

          {/* Two clusters, not `mr-auto` on the chip: chips carry no outer margin. */}
          <div className='flex items-center justify-between gap-1'>
            <div className='flex items-center gap-1'>
              {!expanded && allowedActions.includes('customize') && (
                <Chip onClick={customize}>Customize</Chip>
              )}
            </div>
            <div className='flex items-center gap-1'>
              {allowedActions.includes('reject') && (
                <Chip
                  variant='border'
                  onClick={() => void choose('reject')}
                >
                  Reject all
                </Chip>
              )}
              {allowedActions.includes('accept') && (
                <Chip
                  variant='border'
                  onClick={() => void choose('accept')}
                >
                  Accept all
                </Chip>
              )}
              {expanded && (
                <Chip variant='primary' onClick={() => void save()}>
                  Save
                </Chip>
              )}
            </div>
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  )
}
