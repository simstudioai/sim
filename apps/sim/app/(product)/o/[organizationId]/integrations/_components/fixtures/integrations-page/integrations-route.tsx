import { notFound } from 'next/navigation'
import {
  loadIntegrationCatalogEntry,
  loadIntegrationCenterData,
  loadIntegrationsData,
} from '@/app/(product)/_fixtures'
import { readScenario } from '@/app/(product)/_lib/navigation'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'
import { IntegrationsPage } from '@/app/(product)/o/[organizationId]/integrations/_components/fixtures/integrations-page/integrations-page'

interface IntegrationsRouteProps {
  section?: string
  searchParams: ProductPageProps<{ organizationId: string }>['searchParams']
}

export async function IntegrationsRoute({ section, searchParams }: IntegrationsRouteProps) {
  const query = await searchParams
  const scenario = readScenario(query.state)
  const [data, center, catalog] = await Promise.all([
    loadIntegrationsData(scenario, query.secrets),
    loadIntegrationCenterData(scenario),
    loadIntegrationCatalogEntry(scenario, section),
  ])
  if (
    section &&
    !(section === 'secrets' && data?.genericSecrets) &&
    !data?.integrations.some((item) => item.providerId === section)
  )
    notFound()
  return <IntegrationsPage data={data} center={center} section={section} catalog={catalog} />
}
