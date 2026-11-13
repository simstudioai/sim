import { notFound } from 'next/navigation'
import {
  loadConnectData,
  loadIntegrationCatalogEntry,
  loadIntegrationsData,
} from '@/app/(product)/_fixtures'
import { readScenario } from '@/app/(product)/_lib/navigation'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'
import { ConnectPage } from '@/app/(product)/o/[organizationId]/connect/_components/fixtures/connect-page/connect-page'

interface ConnectRouteProps {
  section?: string
  searchParams: ProductPageProps<{ organizationId: string }>['searchParams']
}

export async function ConnectRoute({ section, searchParams }: ConnectRouteProps) {
  const query = await searchParams
  const scenario = readScenario(query.state)
  const [data, center, catalog] = await Promise.all([
    loadIntegrationsData(scenario, query.secrets),
    loadConnectData(scenario),
    loadIntegrationCatalogEntry(scenario, section),
  ])
  if (
    section &&
    !(section === 'secrets' && data?.genericSecrets) &&
    !data?.integrations.some((item) => item.providerId === section)
  )
    notFound()
  return <ConnectPage data={data} center={center} section={section} catalog={catalog} />
}
