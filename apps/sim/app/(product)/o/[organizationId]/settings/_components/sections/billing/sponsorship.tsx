'use client'

import type { ReactNode } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { PropertyList } from '@sim/emcn/property-list'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { SettingsRow } from '@/app/(product)/_components/settings-parts/settings-section'
import type { SponsorshipDetails, useSponsorship } from '@/app/(product)/_lib/data/sponsorship'

export type SponsorshipChoice = 'continue' | 'personal' | 'withdraw'

interface SponsorshipChoicesProps {
  details: SponsorshipDetails
  /** Opens one of the sponsorship's dialogs. */
  onChoose: (choice: SponsorshipChoice) => void
  /** The choice leads, as the primary action, once the end is near. */
  prominent: boolean
}

/** The owner's two ways the sponsorship can end, or their account team when they cannot choose. */
function SponsorshipChoices({ details, onChoose, prominent }: SponsorshipChoicesProps) {
  return (
    <>
      <Button size={prominent ? 'sm' : 'default'} onClick={() => onChoose('personal')}>
        Personal plan
      </Button>
      {details.canContinue ? (
        <Button
          size={prominent ? 'sm' : 'default'}
          variant={prominent ? 'primary' : 'default'}
          onClick={() => onChoose('continue')}
        >
          {`Continue on ${details.planName}`}
        </Button>
      ) : (
        details.accountTeamHref && (
          <Button
            size={prominent ? 'sm' : 'default'}
            variant={prominent ? 'primary' : 'default'}
            href={details.accountTeamHref}
          >
            Talk to your account team
          </Button>
        )
      )}
    </>
  )
}

interface SponsorshipNoticeProps {
  details: SponsorshipDetails
  onChoose: (choice: SponsorshipChoice) => void
}

/** The sponsorship's last two weeks, while nothing continues it: where the workspaces go, and why. */
export function SponsorshipNotice({ details, onChoose }: SponsorshipNoticeProps) {
  if (!details.ending) return null
  return (
    <InlineNotice
      intent='warning'
      title={details.ending.title}
      message={details.ending.message}
      action={
        details.isOwner ? (
          <SponsorshipChoices details={details} onChoose={onChoose} prominent />
        ) : undefined
      }
    />
  )
}

interface SponsorshipRowsProps {
  sponsorship: ReturnType<typeof useSponsorship>
  onChoose: (choice: SponsorshipChoice) => void
  /** Plan rows between the charge rows and the payment method, such as weekly refresh. */
  children?: ReactNode
}

/**
 * Subscription's rows while sponsored: the end date, the first charge once continuing, the card it
 * continues on and what happens after the end date. The owner's choice stays quiet here until the
 * notice takes it over in the last two weeks.
 */
export function SponsorshipRows({ sponsorship, onChoose, children }: SponsorshipRowsProps) {
  const details = sponsorship.details
  if (sponsorship.failed)
    return (
      <FailureNotice message='Couldn’t load the sponsorship details.' onRetry={sponsorship.retry} />
    )
  if (!details) return null
  return (
    <>
      <SettingsRow label='Sponsorship ends' description={details.endsDetail}>
        <span data-type='T043'>{details.endsOn}</span>
      </SettingsRow>
      {details.firstCharge && (
        <SettingsRow label='First charge' description='When paid billing starts'>
          <span data-type='T043'>{details.firstCharge}</span>
        </SettingsRow>
      )}
      {children}
      {details.cardLabel && <SettingsRow label='Payment method' description={details.cardLabel} />}
      <SettingsRow label={details.after.label} description={details.after.description}>
        {details.canWithdraw ? (
          <Button variant='destructive' onClick={() => onChoose('withdraw')}>
            Stop paid continuation
          </Button>
        ) : (
          details.isOwner &&
          !details.ending && (
            <SponsorshipChoices details={details} onChoose={onChoose} prominent={false} />
          )
        )}
      </SettingsRow>
    </>
  )
}

interface SponsorshipDialogsProps {
  details: SponsorshipDetails
  choice: SponsorshipChoice | null
  onClose: () => void
}

/** The sponsorship's dialogs, rendered once for the notice and the rows to share. */
export function SponsorshipDialogs({ details, choice, onClose }: SponsorshipDialogsProps) {
  const close = (open: boolean) => {
    if (!open) onClose()
  }
  return (
    <>
      {details.canContinue && (
        <Dialog
          title={`Continue on ${details.planName}`}
          description={details.continueTerms.noChargeBefore}
          open={choice === 'continue'}
          onOpenChange={close}
          confirmLabel='Add card and continue'
          onConfirm={details.startContinuation}
        >
          <PropertyList
            title='Terms'
            titleHidden
            properties={[
              { id: 'plan', label: 'Plan', kind: 'text', value: details.planName },
              { id: 'seats', label: 'Seats', kind: 'text', value: details.continueTerms.seats },
              ...(details.continueTerms.price
                ? [
                    {
                      id: 'price',
                      label: 'Price',
                      kind: 'text' as const,
                      value: details.continueTerms.price,
                    },
                  ]
                : []),
              {
                id: 'first-charge',
                label: 'First charge',
                kind: 'text',
                value: details.continueTerms.firstCharge,
              },
              {
                id: 'change-until',
                label: 'Stop anytime before',
                kind: 'text',
                value: details.continueTerms.changeUntil,
              },
            ]}
          />
        </Dialog>
      )}
      <Dialog
        variant='feedback'
        title='Keep the workspaces on a personal plan'
        description='Let the sponsorship end, then choose a plan for yourself'
        open={choice === 'personal'}
        onOpenChange={close}
        cancelLabel='Close'
      >
        <PropertyList
          title='What happens'
          titleHidden
          properties={[
            {
              id: 'end',
              label: `On ${details.endsOnLong}`,
              kind: 'text',
              value: 'Workspaces move to your account',
            },
            { id: 'members', label: 'Members', kind: 'text', value: 'Keep their access' },
            {
              id: 'then',
              label: 'Then',
              kind: 'text',
              value: `After ${details.endsOnLong}, choose Pro or Max. Everyone's usage in those workspaces is billed to your plan`,
            },
          ]}
        />
      </Dialog>
      <AlertDialog
        target={choice === 'withdraw'}
        onClose={onClose}
        title='Stop paid continuation'
        description={`On ${details.endsOnLong}, the workspaces move to your personal account. You can continue again until ${details.continueTerms.changeUntil}`}
        confirmLabel='Stop paid continuation'
        pendingLabel='Stopping…'
        onConfirm={details.withdraw}
      />
    </>
  )
}
