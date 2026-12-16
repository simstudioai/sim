'use client'

import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import type { LoadMoreState } from '@sim/emcn/scroll-area/use-load-more'
import { DetailCell, PersonCell } from '@/app/(product)/_components/people-cells/people-cells'
import type { Person } from '@/app/(product)/_lib/shared/people'

function detail(text: string | null | undefined) {
  return text ? <DetailCell text={text} /> : undefined
}

interface PeopleSearchProps {
  people: readonly Person[]
  loadMore: LoadMoreState
  profileHref: (memberId: string) => string
  /** Centers the chart on the person, which also ends the search. */
  onView: (memberId: string) => void
}

/**
 * Everyone the search matches, in the directory's order, in place of the chart: choosing a person
 * shows them in the chart, and a row's menu opens their profile or copies their email.
 */
export function PeopleSearch({ people, loadMore, profileHref, onView }: PeopleSearchProps) {
  const { copy } = useClipboard()
  return (
    <DataTable
      title='Matching people'
      titleHidden
      rowActions
      empty='No matching people'
      loadMore={loadMore}
      columns={[
        { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
        { key: 'title', label: 'Title', kind: 'text', showFrom: 'compact' },
        { key: 'department', label: 'Department', kind: 'text', showFrom: 'wide' },
        { key: 'manager', label: 'Reports to', kind: 'text', showFrom: 'wide' },
      ]}
      rows={people.map((person) => ({
        id: person.memberId,
        values: {
          person: person.name,
          title: person.title,
          department: person.department,
          manager: person.manager?.name ?? null,
        },
        cells: {
          person: (
            <PersonCell
              name={person.name}
              image={person.image ?? undefined}
              detail={person.title || person.email}
            />
          ),
          title: detail(person.title),
          department: detail(person.department),
          manager: detail(person.manager?.name),
        },
        onOpen: () => onView(person.memberId),
        menu: {
          label: `Actions for ${person.name}`,
          actions: () => [
            { id: 'chart', label: 'View in org chart', onSelect: () => onView(person.memberId) },
            { id: 'profile', label: 'View profile', href: profileHref(person.memberId) },
            { id: 'email', label: 'Copy email', onSelect: () => void copy(person.email) },
          ],
        },
      }))}
    />
  )
}
