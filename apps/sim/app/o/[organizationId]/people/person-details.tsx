import type { ReactNode } from 'react'
import { ActivityRow, Avatar, cn, focusRingOutsetClass, OverflowText, Section } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import Link from 'next/link'
import type { Person, PersonSummary } from '@/lib/api/contracts/people'
import { countLabel } from '@/lib/core/utils/count-label'

const SOURCE_NAMES = {
  scim: 'SCIM provisioning',
  okta: 'Okta',
  entra: 'Microsoft Entra ID',
} as const

/** `2024-01-31` as a calendar date, with how long ago it was: "Jan 31, 2024 · 2 yrs". */
function describeStartDate(startDate: string): string {
  const start = new Date(`${startDate}T00:00:00Z`)
  const now = new Date()
  const months =
    (now.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    now.getUTCMonth() -
    start.getUTCMonth() -
    (now.getUTCDate() < start.getUTCDate() ? 1 : 0)
  const tenure =
    months < 0
      ? 'starts soon'
      : months < 1
        ? 'new'
        : months < 12
          ? `${months} mo`
          : countLabel(Math.floor(months / 12), 'yr')
  // Read as local midnight, so the calendar date reads the same in every time zone.
  return `${formatDate(new Date(`${startDate}T00:00:00`))} · ${tenure}`
}

const linkClass = cn(
  'rounded-sm break-words text-[var(--text-primary)] hover-hover:underline',
  focusRingOutsetClass
)

interface PersonDetailsProps {
  person: Person
  /** The heading's size: `sm` in the chart's card, as its other sections are. */
  size?: 'sm' | 'default'
  /** Where the manager's name leads: their profile, or their place in the chart. */
  managerHref: (memberId: string) => string
  /** Moves to someone in place on a plain click; the link still opens in a new tab. */
  onPick?: (memberId: string) => void
}

/**
 * A link that, given `onPick`, moves in place rather than reloading the page: the chart's pick is
 * a URL update, and a navigation to the same page would remount it behind its loading state.
 */
function pickLinkProps(memberId: string, onPick?: (memberId: string) => void) {
  return onPick
    ? {
        onNavigate: (event: { preventDefault: () => void }) => {
          event.preventDefault()
          onPick(memberId)
        },
      }
    : {}
}

/**
 * A person's details as the profile and the chart's card both list them, under a "Details"
 * heading: one label and value per line, and only what is recorded.
 */
export function PersonDetails({ person, size, managerHref, onPick }: PersonDetailsProps) {
  const rows: [string, ReactNode][] = []
  const add = (label: string, value: ReactNode) => {
    if (value) rows.push([label, value])
  }
  add(
    'Email',
    // An address never breaks mid-word: it fades where it runs out of room, its whole on hover.
    <a className={cn(linkClass, 'flex min-w-0')} href={`mailto:${person.email}`}>
      <OverflowText label={person.email} focusTarget='nearest-interactive' />
    </a>
  )
  add('Department', person.department)
  add('Location', person.location)
  add(
    'Manager',
    person.manager && (
      <Link
        className={linkClass}
        href={managerHref(person.manager.memberId)}
        {...pickLinkProps(person.manager.memberId, onPick)}
      >
        {person.manager.name || person.manager.email}
      </Link>
    )
  )
  add('Start date', person.startDate && describeStartDate(person.startDate))
  add('Cost center', person.costCenter)
  add('Division', person.division)
  add('Employee type', person.employeeType)
  add('Joined Sim', person.joinedAt && formatDate(new Date(person.joinedAt)))
  add('Synced from', person.directorySource && SOURCE_NAMES[person.directorySource])
  return (
    <Section label='Details' size={size} bleed empty={null}>
      <dl className='grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 px-2 text-sm'>
        {rows.map(([label, value]) => (
          <div key={label} className='contents'>
            <dt className='text-[var(--text-muted)]'>{label}</dt>
            <dd className='min-w-0 break-words text-[var(--text-primary)]'>{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

interface PersonRowProps {
  person: PersonSummary
  href: string
  /** Moves to this person in place on a plain click; the link still opens in a new tab. */
  onPick?: (memberId: string) => void
}

/** One person in a list: their avatar, name and title, opening `href`. */
export function PersonRow({ person, href, onPick }: PersonRowProps) {
  const name = person.name || person.email
  return (
    <ActivityRow
      render={<Link href={href} {...pickLinkProps(person.memberId, onPick)} />}
      leading={<Avatar size='sm' name={name} src={person.image} aria-hidden />}
      title={name}
      detail={person.title || person.email}
    />
  )
}
