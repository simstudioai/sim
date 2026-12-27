'use client'

import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { LoadingStatus } from '@/components/ui'
import { organizationRoutes } from '@/lib/navigation/paths'
import { peopleParsers, serializePeopleView } from '@/app/o/[organizationId]/people/search-params'

/** The profile's Back, to the chart it was opened from, while the person loads. */
export default function PersonLoading() {
  const { organizationId, memberId } = useParams<{ organizationId: string; memberId: string }>()
  const [{ focus, search }] = useQueryStates(peopleParsers)
  return (
    <DetailsPage
      backHref={serializePeopleView(organizationRoutes(organizationId).people, {
        focus: focus || memberId,
        search,
      })}
    >
      <LoadingStatus>Loading person…</LoadingStatus>
    </DetailsPage>
  )
}
