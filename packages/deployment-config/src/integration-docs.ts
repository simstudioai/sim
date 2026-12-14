import { INTEGRATION_METADATA } from '@sim/deployment-config/integration-metadata'
import { stripVersionSuffix } from '@sim/utils/string'

/**
 * Slugs the previous website's integration pages once had, each with the catalog slug that
 * replaced it when the block's display name was fixed. They stay indexed and linked, so each
 * keeps its own redirect.
 */
const RETIRED_INTEGRATION_SLUGS: Readonly<Record<string, string>> = {
  incidentio: 'incident-io',
  'sap-s-4hana': 'sap-s4hana',
  calcom: 'cal-com',
}

/**
 * Every `/integrations/<slug>` address the previous website answered, mapped to the docs page that
 * now documents it, as a path under the docs origin (`/integrations/gmail`).
 *
 * Docs pages are keyed by block type without its version suffix (`gmail_v2` → `gmail`), while the
 * website used the hyphenated catalog slug, and the two differ in more than spelling
 * (`microsoft_ad` documents the `azure-ad` integration). Both spellings reach the page: the catalog
 * slug from the website's own links, the docs slug from hand-written and search-indexed links.
 */
export const INTEGRATION_DOCS_PATHS: ReadonlyMap<string, string> = (() => {
  const paths = new Map<string, string>()
  for (const integration of INTEGRATION_METADATA) {
    paths.set(integration.slug, `/integrations/${stripVersionSuffix(integration.type)}`)
  }
  for (const integration of INTEGRATION_METADATA) {
    const docsSlug = stripVersionSuffix(integration.type)
    if (!paths.has(docsSlug)) paths.set(docsSlug, `/integrations/${docsSlug}`)
  }
  for (const [retired, current] of Object.entries(RETIRED_INTEGRATION_SLUGS)) {
    const docsPath = paths.get(current)
    if (docsPath && !paths.has(retired)) paths.set(retired, docsPath)
  }
  return paths
})()
