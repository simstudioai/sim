import { WebsiteIcon } from '@/components/icons'
import type { ConnectorMeta } from '@/connectors/types'

/** Pages indexed per sync when `maxPages` is not configured. */
export const WEBSITE_DEFAULT_MAX_PAGES = 500

/** Hard ceiling on the configurable `maxPages` value. */
export const WEBSITE_MAX_PAGES_LIMIT = 5000

/** Client-safe metadata for the website connector: its setup fields, auth and tags. */
export const websiteConnectorMeta: ConnectorMeta = {
  id: 'website',
  name: 'Website',
  description: 'Sync the pages of a website from its sitemap',
  version: '1.0.0',
  icon: WebsiteIcon,

  /**
   * Public sites need nothing. A site behind a gateway that accepts a service credential in one
   * header, such as an API key, takes one `Name: value` line. Cookies are refused: a session cookie
   * is a person's identity, and everything it unlocks would become readable to everyone with
   * access to the knowledge base.
   */
  auth: {
    mode: 'apiKey',
    label: 'Request Header',
    placeholder: 'Only for sites that require a service header, e.g. X-Api-Key: value',
    optional: true,
  },

  configFields: [
    {
      id: 'siteUrl',
      title: 'Website URL',
      type: 'short-input',
      placeholder: 'https://www.example.com',
      required: true,
      description:
        'Pages are discovered from the sitemaps the site lists in robots.txt, or its sitemap.xml. Only pages on this host and under this path are synced, and robots.txt rules are honored.',
    },
    {
      id: 'sitemapUrl',
      title: 'Sitemap URL',
      type: 'short-input',
      placeholder: 'e.g. https://www.example.com/pages-sitemap.xml',
      required: false,
      description: 'A sitemap on the same host to read instead of the discovered ones',
    },
    {
      id: 'includePaths',
      title: 'Include Paths',
      type: 'short-input',
      placeholder: 'e.g. /benefits, /help/*/faq',
      required: false,
      description:
        'Comma-separated path prefixes to sync; * matches any characters. Leave empty to sync every page.',
    },
    {
      id: 'excludePaths',
      title: 'Exclude Paths',
      type: 'short-input',
      placeholder: 'e.g. /blog, /archive',
      required: false,
      description: 'Comma-separated path prefixes never to sync; * matches any characters.',
    },
    {
      id: 'maxPages',
      title: 'Max Pages',
      type: 'short-input',
      placeholder: `e.g. 200 (default: ${WEBSITE_DEFAULT_MAX_PAGES}, max: ${WEBSITE_MAX_PAGES_LIMIT})`,
      required: false,
      description: 'Maximum number of pages to index',
    },
  ],

  tagDefinitions: [
    { id: 'section', displayName: 'Section', fieldType: 'text' },
    { id: 'lastModified', displayName: 'Last Modified', fieldType: 'date' },
  ],
}
