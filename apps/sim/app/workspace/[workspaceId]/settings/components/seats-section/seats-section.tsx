import type { ReactNode } from 'react'
import { Badge, ChipLink } from '@sim/emcn'
import { formatDollars } from '@sim/utils/formatting'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import type { OrganizationBillingSummary } from '@/lib/api/contracts/organization'
import { checkEnterprisePlan } from '@/lib/billing/subscriptions/utils'
import { SegmentedMeter } from '@/app/workspace/[workspaceId]/settings/components/segmented-meter'

/** One pill per seat up to this many; a larger allotment reads as a percentage, like the budget meter. */
const MAX_SEAT_SEGMENTS = 10

interface SeatUsage {
  billingHref?: string
  subscription: { plan: string; status: string } | null
  totalSeats: number
  /** Seats consumed by actual members. Pending invites are not counted here. */
  usedSeats: number
  /** Outstanding invites that have not been accepted yet (do not consume a seat). */
  pendingSeats?: number
  /** A self-serve Enterprise contract, whose members may outgrow its seats and true up. */
  seatsAreBaseline?: boolean
}

interface SeatContract {
  terms: NonNullable<OrganizationBillingSummary['enterpriseSelfServe']>
  billingInterval: 'month' | 'year'
}

interface SeatsSectionProps {
  /** Who holds a seat now: the members page. */
  usage?: SeatUsage
  /** What the self-serve Enterprise contract sets: the subscription page. */
  contract?: SeatContract
}

interface SeatRowProps {
  label: string
  description?: string
  value: string
  /** Shown before the value, such as `2 pending`. */
  badges?: ReactNode
}

/** One seat fact: a label and any description, then any badges and its value. */
function SeatRow({ label, description, value, badges }: SeatRowProps) {
  return (
    <SettingsRow label={label} description={description}>
      <span className='flex shrink-0 items-center gap-2'>
        {badges}
        <span className='text-sm text-[var(--text-primary)]'>{value}</span>
      </span>
    </SettingsRow>
  )
}

/** The seat count, its badges, and for a fixed allotment the meter and how to change it. */
function SeatUsageRows({
  billingHref,
  subscription,
  totalSeats,
  usedSeats,
  pendingSeats = 0,
  seatsAreBaseline = false,
}: SeatUsage) {
  if (!subscription) {
    return (
      <SettingsRow label='Subscription' description='Choose an organization plan to invite members'>
        {billingHref && (
          <ChipLink variant='border-shadow' href={billingHref}>
            View plans
          </ChipLink>
        )}
      </SettingsRow>
    )
  }

  const pendingBadge = pendingSeats > 0 ? <Badge>{pendingSeats} pending</Badge> : null

  /**
   * Team plans have no fixed seat cap — the seat count is reconciled to the
   * member count, so a used/total ratio (and its meter) is always 100% and
   * carries no information. Show a plain seat count instead, and reserve the
   * cap meter for Enterprise, where seats are a fixed allotment.
   */
  if (!checkEnterprisePlan(subscription)) {
    return (
      <SeatRow
        label='Seats'
        description='One for each member'
        value={String(usedSeats)}
        badges={pendingBadge}
      />
    )
  }

  const isOverLimit = !seatsAreBaseline && totalSeats > 0 && usedSeats > totalSeats
  return (
    <div className='flex flex-col gap-2.5'>
      <SeatRow
        label='Seats'
        value={`${usedSeats} used / ${totalSeats} total`}
        badges={
          <>
            {pendingBadge}
            {isOverLimit && <Badge variant='amber'>Over limit</Badge>}
          </>
        }
      />
      <SegmentedMeter
        used={usedSeats}
        total={totalSeats}
        segments={Math.min(Math.max(totalSeats, usedSeats, 1), MAX_SEAT_SEGMENTS)}
      />
      <p className='text-caption text-[var(--text-muted)]'>
        {isOverLimit
          ? 'You have more members than seats. Contact support to add seats'
          : 'Contact support to change your seat count'}
      </p>
    </div>
  )
}

/**
 * The one Seats section, on the members page (who holds a seat) and the subscription page (what
 * a self-serve Enterprise contract sets). Additional seats are the open true-up window's peak (a
 * quarter, or the month on a monthly contract), which the next true-up bills.
 */
export function SeatsSection({ usage, contract }: SeatsSectionProps) {
  /** A team plan's seat count arrives after its subscription; show nothing until it does. */
  const usagePending =
    usage?.subscription && !checkEnterprisePlan(usage.subscription) && usage.totalSeats === 0
  if (usagePending || (!usage && !contract)) return null

  const trueUpWindow = contract?.billingInterval === 'year' ? 'quarter' : 'month'
  return (
    <SettingsSection label='Seats'>
      {usage && <SeatUsageRows {...usage} />}
      {contract && (
        <>
          <SeatRow label='Contracted seats' value={String(contract.terms.contractSeats)} />
          <SeatRow
            label='Additional seat price'
            value={`${formatDollars(contract.terms.seatPriceCents / 100)} per seat per month`}
          />
          <SeatRow
            label='Additional seats'
            description={`Peak this ${trueUpWindow}, billed at the next true-up`}
            value={String(contract.terms.peakExtraSeats)}
          />
        </>
      )}
    </SettingsSection>
  )
}
