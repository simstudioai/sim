'use client'

import { Button } from '@sim/emcn/button'
import styles from '@/app/(product)/_components/session-state/session-state.module.css'
import { SettingsLeaveGuard } from '@/app/(product)/_components/session-state/settings-leave-guard'
import {
  useImpersonation,
  usePendingSubscriptionOffer,
  useSessionRecovery,
} from '@/app/(product)/_lib/data/session'

function ImpersonationBanner() {
  const { active, name, email, stopping, stop } = useImpersonation()
  if (!active) return null
  return (
    <div className={styles.banner} role='status'>
      <span data-type='T043'>
        Impersonating {name}
        {email ? ` (${email})` : ''}. Changes will apply to this account until you switch back.
      </span>
      <Button size='sm' variant='destructive' disabled={stopping} onClick={stop}>
        {stopping ? 'Returning…' : 'Stop impersonating'}
      </Button>
    </div>
  )
}

/**
 * A plan someone at Sim offered to the viewer's verified email, until they claim it. It sits in the
 * shell's banner row, as impersonation does, because the offer is the viewer's on every page and
 * waits on one action from them.
 */
function SubscriptionOfferBanner() {
  const offer = usePendingSubscriptionOffer()
  if (!offer) return null
  return (
    <div className={styles.banner} data-tone='offer' role='status'>
      <span data-type='T043'>{offer.message}</span>
      <Button size='sm' href={offer.href}>
        Review offer
      </Button>
    </div>
  )
}

function SessionExpired() {
  const { expired, failed, wasImpersonation, attemptRecovery } = useSessionRecovery()
  if (!expired) return null
  const subject = wasImpersonation ? 'The impersonation session expired' : 'Your session expired'
  return (
    <div className={styles.takeover}>
      <p data-type='T043' role='status'>
        {failed ? `${subject}, but signing out failed.` : `${subject}. Signing you out…`}
      </p>
      {failed && (
        <Button variant='primary' onClick={attemptRecovery}>
          Try again
        </Button>
      )}
    </div>
  )
}

export function SessionState() {
  return (
    <>
      <ImpersonationBanner />
      <SubscriptionOfferBanner />
      <SessionExpired />
      <SettingsLeaveGuard />
    </>
  )
}
