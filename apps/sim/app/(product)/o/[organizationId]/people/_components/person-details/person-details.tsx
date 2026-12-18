import { PropertyList } from '@sim/emcn/property-list'
import { type Person, SYNC_SOURCE_NAMES } from '@/app/(product)/_lib/shared/people'
import { formatCalendarDate, formatInstantDate } from '@/app/(product)/_lib/shared/time'

type Property = Parameters<typeof PropertyList>[0]['properties'][number]

function properties(person: Person, managerHref: string | undefined): Property[] {
  const text = (id: string, label: string, value: string | null): Property[] =>
    value ? [{ id, label, kind: 'text', value }] : []
  return [
    {
      id: 'email',
      label: 'Email',
      kind: 'link',
      value: person.email,
      href: `mailto:${person.email}`,
    },
    ...text('department', 'Department', person.department),
    ...text('location', 'Location', person.location),
    ...(person.manager && managerHref
      ? [
          {
            id: 'manager',
            label: 'Manager',
            kind: 'link' as const,
            value: person.manager.name,
            href: managerHref,
          },
        ]
      : []),
    ...text(
      'start',
      'Start date',
      person.startDate && formatCalendarDate(person.startDate, 'full')
    ),
    ...text('costCenter', 'Cost center', person.costCenter),
    ...text('division', 'Division', person.division),
    ...text('employeeType', 'Employee type', person.employeeType),
    ...text('joined', 'Joined Sim', person.joinedAt && formatInstantDate(person.joinedAt)),
    ...text(
      'source',
      'Synced from',
      person.directorySource && SYNC_SOURCE_NAMES[person.directorySource]
    ),
  ]
}

interface PersonDetailsProps {
  person: Person
  /** Where the manager's name leads: their profile, or their place in the chart. */
  managerHref: string | undefined
}

/** A person's details as the profile and the chart's details card both list them. */
export function PersonDetails({ person, managerHref }: PersonDetailsProps) {
  return <PropertyList title='Details' properties={properties(person, managerHref)} />
}
