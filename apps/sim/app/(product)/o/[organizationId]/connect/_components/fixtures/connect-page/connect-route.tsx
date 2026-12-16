import { notFound } from 'next/navigation'
import { loadConnectFixture, loadIntegrationCatalogEntry } from '@/app/(product)/_fixtures'
import { readScenario } from '@/app/(product)/_lib/navigation'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'
import { ConnectPage } from '@/app/(product)/o/[organizationId]/connect/_components/fixtures/connect-page/connect-page'

interface ConnectRouteProps {
  section?: string
  searchParams: ProductPageProps<{ organizationId: string }>['searchParams']
}

/** Example Connect data, rendered through the live directory and app page. */
export async function ConnectRoute({ section, searchParams }: ConnectRouteProps) {
  const query = await searchParams
  const scenario = readScenario(query.state)
  const [data, catalog] = await Promise.all([
    loadConnectFixture(scenario),
    loadIntegrationCatalogEntry(scenario, section),
  ])
  if (section && !data.apps.some((app) => app.providerId === section)) notFound()
  return <ConnectPage data={data} section={section} templates={catalog?.templates} />
}
