'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Badge,
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  OverflowText,
  Tooltip,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { useQueryState } from 'nuqs'
import type { OrganizationSponsorship } from '@/lib/api/contracts/sponsorship'
import { SPONSORSHIP_SETUP_RETURN_PARAM } from '@/lib/api/contracts/sponsorship'
import { sponsorshipSetupReturnParam } from '@/app/workspace/[workspaceId]/settings/components/billing/search-params'
import {
  useContinueSponsorship,
  useStartSponsorshipContinuation,
  useWithdrawSponsorshipContinuation,
} from '@/hooks/queries/organization-sponsorship'

const logger = createLogger('SponsorshipBilling')

const DAY_MS = 24 * 60 * 60 * 1000
/** How long before the end the server stops accepting changes to how a sponsorship ends. */
const CHANGE_WINDOW_MS = 60 * 60 * 1000
/** From this many days before the end, the choice of how the sponsorship ends is prominent. */
const ENDING_SOON_DAYS = 14
const ACCOUNT_TEAM_HREF = 'mailto:sales@sim.ai?subject=Sponsorship'

function formatLongDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

/**
 * The last moment the owner can change how the sponsorship ends, an hour before it ends, with the
 * viewer's time zone named.
 */
function formatChangeCutoff(endsAt: string): string {
  return new Date(new Date(endsAt).getTime() - CHANGE_WINDOW_MS).toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

function formatShortDate(iso: string): string {
  return formatDate(new Date(iso))
}

function formatDollars(dollars: number): string {
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function daysLeft(endsAt: string): number {
  return Math.max(0, Math.ceil((new Date(endsAt).getTime() - Date.now()) / DAY_MS))
}

/** The header subtitle for a sponsored plan, with the price it continues at once chosen. */
export function sponsoredPriceText(sponsorship: OrganizationSponsorship): string {
  const until = `Sponsored until ${formatShortDate(sponsorship.endsAt)}`
  if (sponsorship.continuation && sponsorship.pricePerSeatDollars !== null) {
    return `${until}, then $${sponsorship.pricePerSeatDollars} per user/month`
  }
  return until
}

export interface SponsorshipActions {
  sponsorship: OrganizationSponsorship
  isOwner: boolean
  openContinue: () => void
  openPersonal: () => void
  withdraw: () => void
  isWithdrawing: boolean
}

interface SponsorshipModalsState {
  continueOpen: boolean
  setContinueOpen: (open: boolean) => void
  personalOpen: boolean
  setPersonalOpen: (open: boolean) => void
}

/**
 * The sponsorship's actions and dialog state, shared by the ending callout and the subscription
 * rows. Confirms a continuation when the owner returns from Stripe's card setup page.
 */
export function useSponsorshipActions(
  organizationId: string | null,
  sponsorship: OrganizationSponsorship | null,
  isOwner: boolean
): { actions: SponsorshipActions | null; modals: SponsorshipModalsState } {
  const [continueOpen, setContinueOpen] = useState(false)
  const [personalOpen, setPersonalOpen] = useState(false)
  const [setupSessionId, setSetupSessionId] = useQueryState(
    sponsorshipSetupReturnParam.key,
    sponsorshipSetupReturnParam.parser
  )
  const continueSponsorship = useContinueSponsorship()
  const withdraw = useWithdrawSponsorshipContinuation()
  const attemptedSessionRef = useRef<string | null>(null)
  const confirm = continueSponsorship.mutate

  useEffect(() => {
    if (!setupSessionId || !organizationId || attemptedSessionRef.current === setupSessionId) {
      return
    }
    attemptedSessionRef.current = setupSessionId
    // The session id stays in the URL until the continuation is confirmed, so a failed confirm
    // can be retried; confirming the same setup again is idempotent on the server.
    const confirmSetup = () =>
      confirm(
        { organizationId, setupSessionId },
        {
          onSuccess: ({ data }) => {
            void setSetupSessionId(null, { history: 'replace', scroll: false })
            const next = data.sponsorship
            if (!next) return
            toast.success(`Continuing on ${next.planName}`, {
              description: `The first charge is on ${formatShortDate(next.endsAt)}.`,
            })
          },
          onError: (error) => {
            logger.error('Failed to confirm sponsorship continuation', { error })
            toast.error("Couldn't continue on paid", {
              description: getErrorMessage(error, 'Please try again in a moment.'),
              action: { label: 'Try again', onClick: confirmSetup },
            })
          },
        }
      )
    confirmSetup()
  }, [setupSessionId, organizationId, confirm, setSetupSessionId])

  const modals = { continueOpen, setContinueOpen, personalOpen, setPersonalOpen }
  if (!sponsorship || !organizationId) return { actions: null, modals }
  return {
    actions: {
      sponsorship,
      isOwner,
      openContinue: () => setContinueOpen(true),
      openPersonal: () => setPersonalOpen(true),
      withdraw: () =>
        withdraw.mutate(
          { organizationId },
          {
            onSuccess: () => toast.success('Paid continuation stopped'),
            onError: (error) => {
              logger.error('Failed to withdraw sponsorship continuation', { error })
              toast.error("Couldn't stop paid continuation", {
                description: getErrorMessage(error, 'Please try again in a moment.'),
              })
            },
          }
        ),
      isWithdrawing: withdraw.isPending,
    },
    modals,
  }
}

export function SponsoredBadge() {
  return (
    <Badge variant='gray-secondary' size='sm'>
      Sponsored
    </Badge>
  )
}

/** The plan chip, disabled while sponsored, with the reason on hover. */
interface SponsoredExplorePlansChipProps {
  label: string
}

export function SponsoredExplorePlansChip({ label }: SponsoredExplorePlansChipProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <span className='inline-flex'>
          <Chip variant='border-shadow' disabled>
            {label}
          </Chip>
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content>
        <p>Plan changes are unavailable while the organization is sponsored</p>
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

interface AccountTeamLinkProps {
  primary?: boolean
}

function AccountTeamLink({ primary }: AccountTeamLinkProps) {
  return (
    <ChipLink href={ACCOUNT_TEAM_HREF} variant={primary ? 'primary' : undefined}>
      Talk to your account team
    </ChipLink>
  )
}

/**
 * The prominent notice in the sponsorship's last two weeks, while nothing continues it: where the
 * workspaces go, and the owner's way to keep them on a paid plan.
 */
interface SponsorshipEndingCalloutProps {
  actions: SponsorshipActions
}

export function SponsorshipEndingCallout({ actions }: SponsorshipEndingCalloutProps) {
  const { sponsorship, isOwner } = actions
  const days = daysLeft(sponsorship.endsAt)
  if (sponsorship.continuation || days > ENDING_SOON_DAYS) return null
  const end = formatLongDate(sponsorship.endsAt)
  const isTeam = sponsorship.kind === 'team'
  return (
    <div className='flex items-center gap-3 rounded-xl border border-[var(--border)] px-4 py-3'>
      <span className='mt-[7px] size-[7px] shrink-0 self-start rounded-full bg-[var(--badge-orange-text)]' />
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className='text-[var(--text-primary)] text-sm'>
          {days === 1 ? 'Sponsorship ends in 1 day' : `Sponsorship ends in ${days} days`}
        </span>
        <span className='text-[var(--text-muted)] text-caption'>
          {isOwner
            ? `On ${end}, the workspaces move to your personal account on Free. Workflows, files, history and members' access are kept.`
            : `On ${end}, the workspaces move to the owner's personal account. Ask the owner about continuing.`}
        </span>
      </div>
      {isOwner && (
        <span className='flex shrink-0 items-center gap-2'>
          <Chip onClick={actions.openPersonal}>Personal plan</Chip>
          {isTeam ? (
            <Chip variant='primary' onClick={actions.openContinue}>
              {`Continue on ${sponsorship.planName}`}
            </Chip>
          ) : (
            <AccountTeamLink primary />
          )}
        </span>
      )}
    </div>
  )
}

interface RowProps {
  label: string
  children: React.ReactNode
}

function Row({ label, children }: RowProps) {
  return (
    <div className='flex items-center justify-between gap-3'>
      <OverflowText label={label} className='text-[var(--text-body)] text-small' />
      {children}
    </div>
  )
}

interface ValueProps {
  children: string
}

function Value({ children }: ValueProps) {
  return <span className='shrink-0 text-[var(--text-muted)] text-small'>{children}</span>
}

/** The end date, with "Extended" when an admin moved it, and the date it was issued with. */
interface EndRowProps {
  sponsorship: OrganizationSponsorship
}

function EndRow({ sponsorship }: EndRowProps) {
  const extended = sponsorship.endsAt !== sponsorship.originalEndsAt
  return (
    <Row label='Sponsorship ends'>
      <span className='flex shrink-0 items-center gap-2'>
        {extended && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <span className='inline-flex'>
                <Badge variant='gray-secondary' size='sm'>
                  {new Date(sponsorship.endsAt) > new Date(sponsorship.originalEndsAt)
                    ? 'Extended'
                    : 'Moved'}
                </Badge>
              </span>
            </Tooltip.Trigger>
            <Tooltip.Content>
              <p>{`Originally ${formatShortDate(sponsorship.originalEndsAt)}`}</p>
            </Tooltip.Content>
          </Tooltip.Root>
        )}
        <Value>{formatShortDate(sponsorship.endsAt)}</Value>
      </span>
    </Row>
  )
}

function firstChargeText(sponsorship: OrganizationSponsorship): string | null {
  const continuation = sponsorship.continuation
  if (!continuation) return null
  const date = formatShortDate(sponsorship.endsAt)
  if (continuation.contract) {
    return `${date} · ${formatDollars(continuation.contract.invoiceAmountCents / 100)}`
  }
  if (sponsorship.monthlyTotalDollars === null) return date
  return `${date} · ${formatDollars(sponsorship.monthlyTotalDollars)}`
}

/**
 * The Subscription section's rows while sponsored: the end date, the first charge once
 * continuing, the card it continues on, and what happens after the end date. The choice is quiet
 * here until the ending callout takes it over in the last two weeks.
 */
interface SponsorshipSubscriptionRowsProps {
  actions: SponsorshipActions
  /** Plan rows that sit between the charge rows and the payment method, as weekly refresh. */
  children?: React.ReactNode
}

export function SponsorshipSubscriptionRows({
  actions,
  children,
}: SponsorshipSubscriptionRowsProps) {
  const { sponsorship, isOwner } = actions
  const continuation = sponsorship.continuation
  const endShort = formatShortDate(sponsorship.endsAt)
  const calloutShown = !continuation && daysLeft(sponsorship.endsAt) <= ENDING_SOON_DAYS
  const firstCharge = firstChargeText(sponsorship)
  const isTeam = sponsorship.kind === 'team'

  return (
    <>
      <EndRow sponsorship={sponsorship} />
      {firstCharge && (
        <Row label='First charge'>
          <Value>{firstCharge}</Value>
        </Row>
      )}
      {children}
      {isTeam && (
        <div className='flex items-center justify-between gap-3'>
          <div className='flex min-w-0 flex-col'>
            <span className='text-[var(--text-body)] text-small'>Payment method</span>
            <OverflowText
              label={continuation?.cardLabel ?? 'No card on file'}
              className='text-[var(--text-muted)] text-caption'
            />
          </div>
        </div>
      )}
      {continuation ? (
        <Row label={`Continues on ${sponsorship.planName} after ${endShort}`}>
          {isOwner && continuation.source === 'owner' ? (
            <Chip disabled={actions.isWithdrawing} onClick={actions.withdraw}>
              Stop paid continuation
            </Chip>
          ) : null}
        </Row>
      ) : calloutShown ? null : isOwner ? (
        <Row label={`After ${endShort}, workspaces move to you`}>
          <span className='flex shrink-0 items-center gap-2'>
            <Chip onClick={actions.openPersonal}>Personal plan</Chip>
            {isTeam ? (
              <Chip onClick={actions.openContinue}>{`Continue on ${sponsorship.planName}`}</Chip>
            ) : (
              <AccountTeamLink />
            )}
          </span>
        </Row>
      ) : (
        <Row label={`After ${endShort}`}>
          <Value>Moves to the owner's account</Value>
        </Row>
      )}
    </>
  )
}

/** The consent dialog: the plan, seats, price and first charge, before Stripe saves the card. */
interface ContinueModalProps {
  organizationId: string
  sponsorship: OrganizationSponsorship
  open: boolean
  onOpenChange: (open: boolean) => void
}

function ContinueModal({ organizationId, sponsorship, open, onOpenChange }: ContinueModalProps) {
  const startSetup = useStartSponsorshipContinuation()
  const firstCharge = formatShortDate(sponsorship.endsAt)

  const handleConfirm = () => {
    const returnUrl = new URL(window.location.href)
    returnUrl.searchParams.delete(SPONSORSHIP_SETUP_RETURN_PARAM)
    startSetup.mutate(
      { organizationId, returnUrl: returnUrl.toString() },
      {
        onSuccess: ({ url }) => {
          window.location.href = url
        },
        onError: (error) => {
          logger.error('Failed to start sponsorship card setup', { error })
          toast.error("Couldn't open card setup", {
            description: getErrorMessage(error, 'Please try again in a moment.'),
          })
        },
      }
    )
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Continue on paid'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>
        {`Continue on ${sponsorship.planName}`}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title='Plan'>
          <Value>{sponsorship.planName}</Value>
        </ChipModalField>
        <ChipModalField type='custom' title='Seats'>
          <Value>{String(sponsorship.seats)}</Value>
        </ChipModalField>
        {sponsorship.pricePerSeatDollars !== null && (
          <ChipModalField type='custom' title='Price'>
            <Value>{`$${sponsorship.pricePerSeatDollars} per user/month`}</Value>
          </ChipModalField>
        )}
        <ChipModalField
          type='custom'
          title='First charge'
          hint={`Nothing is charged before ${firstCharge}. You can stop paid continuation until ${formatChangeCutoff(sponsorship.endsAt)}.`}
        >
          <Value>
            {sponsorship.monthlyTotalDollars === null
              ? firstCharge
              : `${firstCharge} · ${formatDollars(sponsorship.monthlyTotalDollars)}`}
          </Value>
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        cancelDisabled={startSetup.isPending}
        primaryAction={{
          label: startSetup.isPending ? 'Opening Stripe...' : 'Add card and continue',
          onClick: handleConfirm,
          disabled: startSetup.isPending,
        }}
      />
    </ChipModal>
  )
}

/** Explains the personal path: let the sponsorship end, then choose a personal plan. */
interface PersonalModalProps {
  sponsorship: OrganizationSponsorship
  open: boolean
  onOpenChange: (open: boolean) => void
}

function PersonalModal({ sponsorship, open, onOpenChange }: PersonalModalProps) {
  const end = formatLongDate(sponsorship.endsAt)
  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle='Keep the workspaces on a personal plan'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>
        Keep the workspaces on a personal plan
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title={`On ${end}`}>
          <Value>Workspaces move to your account</Value>
        </ChipModalField>
        <ChipModalField type='custom' title='Members'>
          <Value>Keep their access</Value>
        </ChipModalField>
        <ChipModalField
          type='custom'
          title='Then'
          hint={`A personal plan is available from this page after ${end}; it isn't available while the sponsorship covers you. Usage by everyone in those workspaces is billed to your plan.`}
        >
          <Value>Choose Pro or Max for yourself</Value>
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter
        hideCancel
        primaryAction={{ label: 'Got it', onClick: () => onOpenChange(false) }}
      />
    </ChipModal>
  )
}

/** The sponsorship's two dialogs, rendered once for the callout and the rows to share. */
interface SponsorshipModalsProps {
  organizationId: string
  actions: SponsorshipActions
  modals: SponsorshipModalsState
}

export function SponsorshipModals({ organizationId, actions, modals }: SponsorshipModalsProps) {
  return (
    <>
      {actions.sponsorship.kind === 'team' && (
        <ContinueModal
          organizationId={organizationId}
          sponsorship={actions.sponsorship}
          open={modals.continueOpen}
          onOpenChange={modals.setContinueOpen}
        />
      )}
      <PersonalModal
        sponsorship={actions.sponsorship}
        open={modals.personalOpen}
        onOpenChange={modals.setPersonalOpen}
      />
    </>
  )
}
