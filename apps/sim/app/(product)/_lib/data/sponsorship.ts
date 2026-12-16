'use client'

import { useEffect, useRef } from 'react'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { parseAsString, useQueryState } from 'nuqs'
import {
  type OrganizationSponsorship,
  SPONSORSHIP_SETUP_RETURN_PARAM,
} from '@/lib/api/contracts/sponsorship'
import { formatInvoiceAmount } from '@/lib/billing/invoices'
import {
  formatSponsorshipChangeCutoff,
  formatSponsorshipDate,
} from '@/lib/billing/sponsorships/dates'
import { toast } from '@/lib/toast/sink'
import { DAY_MS } from '@/app/(product)/_lib/shared/time'
import {
  useContinueSponsorship,
  useOrganizationSponsorship,
  useStartSponsorshipContinuation,
  useWithdrawSponsorshipContinuation,
} from '@/hooks/queries/organization-sponsorship'

const logger = createLogger('PlatformSponsorship')

/** From this many days before the end, how the sponsorship ends is the page's first notice. */
const ENDING_SOON_DAYS = 14
const ACCOUNT_TEAM_HREF = 'mailto:sales@sim.ai?subject=Sponsorship'

function daysLeft(endsAt: string): number {
  return Math.max(0, Math.ceil((new Date(endsAt).getTime() - Date.now()) / DAY_MS))
}

/** A dollar amount from the sponsorship read, shown the way invoices show money. */
function formatUsd(dollars: number): string {
  return formatInvoiceAmount(Math.round(dollars * 100), 'usd')
}

/** The plan row's price line while sponsored, with the price it continues at once chosen. */
function sponsoredPriceText(sponsorship: OrganizationSponsorship | null): string {
  if (!sponsorship) return 'Sponsored'
  const until = `Sponsored until ${formatSponsorshipDate(sponsorship.endsAt, 'short')}`
  const price = sponsorship.pricePerSeatDollars
  return sponsorship.continuation && price !== null
    ? `${until}, then ${formatUsd(price)} per user/month`
    : until
}

function firstCharge(sponsorship: OrganizationSponsorship): string | null {
  const continuation = sponsorship.continuation
  if (!continuation) return null
  const date = formatSponsorshipDate(sponsorship.endsAt, 'short')
  const cents = continuation.contract
    ? continuation.contract.invoiceAmountCents
    : sponsorship.monthlyTotalDollars === null
      ? null
      : Math.round(sponsorship.monthlyTotalDollars * 100)
  return cents === null ? date : `${date} · ${formatInvoiceAmount(cents, 'usd')}`
}

/**
 * An organization's sponsorship as its billing page shows it: when it ends, how it continues, and
 * the owner's choice between continuing on paid and letting the workspaces return to them. Reads
 * nothing unless the billing summary says the organization is sponsored, and confirms a paid
 * continuation when the owner returns from Stripe's card setup page.
 */
export function useSponsorship(organizationId: string, sponsored: boolean, isOwner: boolean) {
  const query = useOrganizationSponsorship(organizationId, { enabled: sponsored })
  const startSetup = useStartSponsorshipContinuation()
  const continuation = useContinueSponsorship()
  const withdrawal = useWithdrawSponsorshipContinuation()
  const [setupSessionId, setSetupSessionId] = useQueryState(
    SPONSORSHIP_SETUP_RETURN_PARAM,
    parseAsString
  )
  const attempted = useRef<string | null>(null)
  const confirm = continuation.mutate

  useEffect(() => {
    if (!setupSessionId || attempted.current === setupSessionId) return
    attempted.current = setupSessionId
    // The session id stays in the URL until the continuation is confirmed, so a failed confirm can
    // be retried; confirming the same setup again is idempotent on the server.
    const confirmSetup = () =>
      confirm(
        { organizationId, setupSessionId },
        {
          onSuccess: ({ data }) => {
            void setSetupSessionId(null, { history: 'replace', scroll: false })
            if (!data.sponsorship) return
            toast.success(`Continuing on ${data.sponsorship.planName}`, {
              description: `The first charge is on ${formatSponsorshipDate(data.sponsorship.endsAt, 'short')}.`,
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

  const sponsorship = sponsored ? (query.data ?? null) : null
  const base = {
    priceText: sponsoredPriceText(sponsorship),
    /** Settled without a sponsorship (an error, or none while the summary still says sponsored). */
    failed: sponsored && !query.isPending && !sponsorship,
    retry: () => void query.refetch(),
  }
  if (!sponsorship) return { ...base, details: null }

  const days = daysLeft(sponsorship.endsAt)
  const end = formatSponsorshipDate(sponsorship.endsAt)
  const endShort = formatSponsorshipDate(sponsorship.endsAt, 'short')
  const moved = sponsorship.endsAt !== sponsorship.originalEndsAt
  const extended = new Date(sponsorship.endsAt) > new Date(sponsorship.originalEndsAt)
  const continuing = sponsorship.continuation
  const endingSoon = !continuing && days <= ENDING_SOON_DAYS
  const canContinue = isOwner && sponsorship.kind === 'team' && sponsorship.canManage

  return {
    ...base,
    details: {
      planName: sponsorship.planName,
      isOwner,
      canContinue,
      /** An owner who cannot continue on their own reaches the account team instead. */
      accountTeamHref: isOwner && !canContinue ? ACCOUNT_TEAM_HREF : null,
      endsOn: endShort,
      endsDetail: moved
        ? `${extended ? 'Extended' : 'Moved'} from ${formatSponsorshipDate(sponsorship.originalEndsAt, 'short')}`
        : 'When the sponsored period ends',
      firstCharge: firstCharge(sponsorship),
      /** A Team sponsorship continues on the owner's card; an Enterprise one is invoiced. */
      cardLabel: sponsorship.kind === 'team' ? (continuing?.cardLabel ?? 'No card on file') : null,
      ending: endingSoon
        ? {
            title: days === 1 ? 'Sponsorship ends in 1 day' : `Sponsorship ends in ${days} days`,
            message: isOwner
              ? `On ${end}, the workspaces move to your personal account on Free. Workflows, files, history and members' access are kept.`
              : `On ${end}, the workspaces move to the owner's personal account. Ask the owner about continuing.`,
          }
        : null,
      after: continuing
        ? {
            label: `Continues on ${sponsorship.planName} after ${endShort}`,
            description: undefined,
          }
        : {
            label: `After ${endShort}`,
            description: isOwner
              ? 'The workspaces move to your personal account'
              : "The workspaces move to the owner's personal account",
          },
      /** Only the owner who chose to continue can stop it; an admin's continuation is the account team's. */
      canWithdraw: Boolean(continuing && sponsorship.canManage && continuing.source === 'owner'),
      continueTerms: {
        seats: String(sponsorship.seats),
        price:
          sponsorship.pricePerSeatDollars === null
            ? null
            : `${formatUsd(sponsorship.pricePerSeatDollars)} per user/month`,
        firstCharge:
          sponsorship.monthlyTotalDollars === null
            ? endShort
            : `${endShort} · ${formatUsd(sponsorship.monthlyTotalDollars)}`,
        noChargeBefore: `Nothing is charged before ${endShort}`,
        changeUntil: formatSponsorshipChangeCutoff(sponsorship.endsAt),
      },
      endsOnLong: end,
      /** Opens Stripe's page that saves the card; the page returns here to confirm. */
      startContinuation: async () => {
        const returnUrl = new URL(window.location.href)
        returnUrl.searchParams.delete(SPONSORSHIP_SETUP_RETURN_PARAM)
        const { url } = await startSetup.mutateAsync({
          organizationId,
          returnUrl: returnUrl.toString(),
        })
        window.location.href = url
      },
      withdraw: async () => {
        await withdrawal.mutateAsync({ organizationId })
        toast.success('Paid continuation stopped')
      },
    },
  }
}

export type SponsorshipDetails = NonNullable<ReturnType<typeof useSponsorship>['details']>
