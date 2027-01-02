'use client'

import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { LoadingStatus } from '@/components/ui'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  connectionsSearchParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'

/** Generic secrets' Back, to the filtered integrations list, while the secrets load. */
export default function OrganizationSecretsLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const [search] = useQueryStates(connectionsSearchParsers)
  return (
    <DetailsPage
      backHref={serializeIntegrationView(organizationRoutes(organizationId).integrations, search)}
    >
      <LoadingStatus>Loading secrets…</LoadingStatus>
    </DetailsPage>
  )
}
