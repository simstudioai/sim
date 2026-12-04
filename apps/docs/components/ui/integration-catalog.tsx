import { INTEGRATION_TOTALS } from '@sim/deployment-config/integration-totals'
import { formatLowerBound } from '@sim/utils/formatting'
import { compareStrings } from '@sim/utils/string'
import Link from 'next/link'
import { docsInlineLinkClass } from '@/components/docs/primitives'
import { Heading } from '@/components/ui/heading'
import { listCatalogIntegrations } from '@/lib/integrations/seo'

/** Display names for the catalog's integration categories, as the app labels them. */
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  ai: 'AI',
  analytics: 'Analytics',
  commerce: 'Commerce',
  communication: 'Communication',
  databases: 'Databases',
  devops: 'DevOps',
  documents: 'Documents',
  email: 'Email',
  hr: 'HR',
  marketing: 'Marketing',
  observability: 'Observability',
  productivity: 'Productivity',
  sales: 'Sales',
  search: 'Search',
  security: 'Security',
  support: 'Support',
}

/**
 * Every integration in the catalog, by category, each linking to its page, with the catalog's
 * totals. Built from the same catalog as the app, so a new integration appears here on its own.
 */
export function IntegrationCatalog() {
  const integrations = listCatalogIntegrations()
  const byCategory = new Map<string, (typeof integrations)[number][]>()
  for (const integration of integrations) {
    const list = byCategory.get(integration.integrationType) ?? []
    list.push(integration)
    byCategory.set(integration.integrationType, list)
  }
  const categories = [...byCategory.entries()].sort(([a], [b]) =>
    compareStrings(CATEGORY_LABELS[a] ?? a, CATEGORY_LABELS[b] ?? b)
  )
  return (
    <section aria-labelledby='all-integrations'>
      <Heading as='h2' id='all-integrations'>
        Integrations for AI agents
      </Heading>
      <p className='my-5 text-[var(--docs-text)] text-docs-body'>
        Connect every tool your team uses. Sim's catalog lists {INTEGRATION_TOTALS.integrations}{' '}
        integrations that together give AI agents {formatLowerBound(INTEGRATION_TOTALS.actions)}{' '}
        actions; {INTEGRATION_TOTALS.integrationsWithTriggers} of them include triggers that start
        an agent from an event in the external service.
      </p>
      {categories.map(([category, members]) => (
        <div key={category}>
          <Heading as='h3' id={`category-${category}`}>
            {CATEGORY_LABELS[category] ?? category} ({members.length})
          </Heading>
          <ul className='my-3 list-disc space-y-1.5 pl-5 text-[var(--docs-text)] text-docs-body'>
            {members.map((integration) => (
              <li key={integration.type}>
                <Link
                  href={`/integrations/${integration.type.replace(/_v\d+$/, '')}`}
                  className={docsInlineLinkClass}
                >
                  {integration.name}
                </Link>
                : {integration.description}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
