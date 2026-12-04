import Link from 'next/link'
import { docsInlineLinkClass } from '@/components/docs/primitives'
import { Heading } from '@/components/ui/heading'
import { getIntegrationCatalogContent } from '@/lib/integrations/seo'

/**
 * Every integration in the catalog, by category, each linking to its page, with the catalog's
 * totals. Built from the same catalog as the app, so a new integration appears here on its own.
 */
export function IntegrationCatalog() {
  const { intro, categories } = getIntegrationCatalogContent()
  return (
    <section aria-labelledby='all-integrations'>
      <Heading as='h2' id='all-integrations'>
        Integrations for AI agents
      </Heading>
      <p className='my-5 text-[var(--docs-text)] text-docs-body'>{intro}</p>
      {categories.map((category) => (
        <div key={category.id}>
          <Heading as='h3' id={`category-${category.id}`}>
            {category.label} ({category.integrations.length})
          </Heading>
          <ul className='my-3 list-disc space-y-1.5 pl-5 text-[var(--docs-text)] text-docs-body'>
            {category.integrations.map((integration) => (
              <li key={integration.path}>
                <Link href={integration.path} className={docsInlineLinkClass}>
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
