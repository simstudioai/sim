import type { Metadata } from 'next'
import { createLoader, type SearchParams } from 'nuqs/server'
import { OrganizationSecretsPage } from '@/components/secrets/organization-secrets-page'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  connectionsSearchParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'
import OrganizationSecretsLoading from '@/app/o/[organizationId]/integrations/secrets/loading'

export const metadata: Metadata = { title: 'Generic secrets' }

interface MemberSecretsPageProps {
  params: Promise<{ organizationId: string }>
  searchParams: Promise<SearchParams>
}

const loadSearch = createLoader(connectionsSearchParsers)

export default async function Page({ params, searchParams }: MemberSecretsPageProps) {
  const { organizationId } = await params
  const search = await loadSearch(searchParams)
  return (
    <OrganizationSecretsPage
      organizationId={organizationId}
      mode='member'
      fallback={<OrganizationSecretsLoading />}
      backHref={serializeIntegrationView(organizationRoutes(organizationId).integrations, search)}
    />
  )
}
