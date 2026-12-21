import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { SEARCH_SOURCE_TYPES } from '@/lib/knowledge/connectors/search-connectors'
import { searchSetupParam } from '@/lib/knowledge/connectors/search-setup-params'
import { organizationRoutes } from '@/lib/navigation/paths'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { serializeOrganizationPeople } from '@/app/o/[organizationId]/settings/components/integrations/search-params'
import { OrganizationProviderDetail } from '@/app/o/[organizationId]/settings/integrations/providers/[connectorType]/provider-detail'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { LIVE_SEARCH_SERVICE_PROVIDERS } from '@/ee/sim-search/live/policy-schema'

interface OrganizationProviderPageProps {
  params: Promise<{ organizationId: string; connectorType: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({
  params,
}: OrganizationProviderPageProps): Promise<Metadata> {
  const { connectorType } = await params
  return {
    title: SEARCH_SOURCE_TYPES.find(([type]) => type === connectorType)?.[1].name ?? 'Integration',
  }
}

export default async function OrganizationProviderPage({
  params,
  searchParams,
}: OrganizationProviderPageProps) {
  const { organizationId, connectorType } = await params
  if (!SEARCH_SOURCE_TYPES.some(([type]) => type === connectorType)) notFound()
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).searchProvider(connectorType),
        isInviteFlow: false,
      })
    )
  if (
    !(await authorizeOrganizationSettingsSection({
      organizationId,
      userId: session.user.id,
      section: 'integrations',
    }))
  )
    notFound()
  if (!LIVE_SEARCH_SERVICE_PROVIDERS.includes(connectorType))
    redirect(organizationRoutes(organizationId).settingsSection('integrations'))
  const query = await searchParams
  const activeSetup =
    typeof query.addConnector === 'string'
      ? searchSetupParam.parser.parse(query.addConnector)
      : null
  if (query.view === 'accounts' && activeSetup === null) {
    redirect(
      serializeOrganizationPeople(
        organizationRoutes(organizationId).settingsSection('integrations'),
        {
          tab: 'people',
          integration: connectorType,
          'credential-group-people':
            typeof query['credential-group-people'] === 'string'
              ? query['credential-group-people']
              : null,
        }
      )
    )
  }
  return (
    <Suspense
      fallback={<SettingsEmptyState variant='inline'>Loading integration</SettingsEmptyState>}
    >
      <OrganizationProviderDetail connectorType={connectorType} />
    </Suspense>
  )
}
