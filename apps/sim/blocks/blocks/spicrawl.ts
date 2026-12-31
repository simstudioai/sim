import { SpicrawlIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import { parseOptionalNumberInput } from '@/blocks/utils'

export const SpicrawlBlock: BlockConfig = {
  type: 'spicrawl',
  name: 'Spicrawl',
  description: 'Scrape, map, and crawl websites',
  authMode: AuthMode.OAuth,
  longDescription:
    'Turn any web page into markdown, list the URLs of a website, or crawl a whole site and read every page as markdown.',
  docsLink: 'https://docs.sim.ai/integrations/spicrawl',
  category: 'tools',
  integrationType: IntegrationType.Search,
  bgColor: '#000000',
  icon: SpicrawlIcon,
  canvasPresentation: {
    defaultTitle: 'Spicrawl',
    sentences: {
      byOperation: {
        spicrawl_scrape: [{ text: 'Scrape content from', field: 'url', core: true }],
        spicrawl_map: [
          { text: 'Map the URLs on', field: 'url', core: true },
          { text: ', up to', field: 'limit', after: 'links' },
        ],
        spicrawl_crawl: [
          { text: 'Crawl the site at', field: 'url', core: true },
          { text: ', up to', field: 'limit', after: 'pages' },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Scrape', id: 'spicrawl_scrape' },
        { label: 'Map', id: 'spicrawl_map' },
        { label: 'Crawl', id: 'spicrawl_crawl' },
      ],
      value: () => 'spicrawl_scrape',
    },
    {
      id: 'credential',
      title: 'Spicrawl Account',
      type: 'oauth-input',
      serviceId: 'spicrawl',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Spicrawl credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Spicrawl Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'url',
      title: 'Website URL',
      type: 'short-input',
      placeholder: 'https://example.com',
      required: true,
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Defaults to 10 pages (crawl) or 1000 links (map)',
      condition: { field: 'operation', value: ['spicrawl_map', 'spicrawl_crawl'] },
    },
    {
      id: 'maxDepth',
      title: 'Max Depth',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Defaults to 3',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    {
      id: 'includePaths',
      title: 'Include Paths',
      type: 'long-input',
      mode: 'advanced',
      placeholder: '/docs/*, /blog/*',
      condition: { field: 'operation', value: ['spicrawl_map', 'spicrawl_crawl'] },
    },
    {
      id: 'excludePaths',
      title: 'Exclude Paths',
      type: 'long-input',
      mode: 'advanced',
      placeholder: '/admin/*, /login',
      condition: { field: 'operation', value: ['spicrawl_map', 'spicrawl_crawl'] },
    },
    {
      id: 'jsRender',
      title: 'Always Render JavaScript',
      type: 'switch',
      tooltip:
        'Turn on for pages that build their content with JavaScript. When off, a browser is used only if the plain fetch fails or is blocked.',
      mode: 'advanced',
      condition: { field: 'operation', value: ['spicrawl_scrape', 'spicrawl_crawl'] },
    },
    {
      id: 'fullPage',
      title: 'Include Full Page',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: ['spicrawl_scrape', 'spicrawl_crawl'] },
    },
  ],
  tools: {
    access: ['spicrawl_scrape', 'spicrawl_map', 'spicrawl_crawl'],
    config: {
      tool: (params) => params.operation,
      params: (params) => ({
        limit: parseOptionalNumberInput(params.limit, 'Limit', { integer: true, min: 1 }),
        maxDepth: parseOptionalNumberInput(params.maxDepth, 'Max Depth', { integer: true, min: 0 }),
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Spicrawl credential' },
    url: { type: 'string', description: 'Page or start URL' },
    limit: { type: 'number', description: 'Maximum pages to crawl or links to map' },
    maxDepth: { type: 'number', description: 'Link hops to follow from the start URL' },
    includePaths: { type: 'json', description: 'Path patterns to keep' },
    excludePaths: { type: 'json', description: 'Path patterns to drop' },
    jsRender: {
      type: 'boolean',
      description:
        'Turn on for pages that build their content with JavaScript. When off, a browser is used only if the plain fetch fails or is blocked.',
    },
    fullPage: { type: 'boolean', description: 'Keep the whole page, not only the main content' },
  },
  outputs: {
    markdown: {
      type: 'string',
      description: 'Page content as markdown',
      condition: { field: 'operation', value: 'spicrawl_scrape' },
    },
    url: {
      type: 'string',
      description: 'The requested URL',
      condition: { field: 'operation', value: 'spicrawl_scrape' },
    },
    finalUrl: {
      type: 'string',
      description: 'URL after redirects',
      condition: { field: 'operation', value: 'spicrawl_scrape' },
    },
    statusCode: {
      type: 'number',
      description: 'HTTP status the site answered with',
      condition: { field: 'operation', value: 'spicrawl_scrape' },
    },
    warnings: {
      type: 'array',
      description: 'Warnings about how the page was fetched',
      condition: { field: 'operation', value: 'spicrawl_scrape' },
    },
    links: {
      type: 'array',
      description: 'URLs found on the site',
      condition: { field: 'operation', value: 'spicrawl_map' },
    },
    total: {
      type: 'number',
      description: 'Number of URLs that matched, which can be more than the number returned',
      condition: { field: 'operation', value: 'spicrawl_map' },
    },
    complete: {
      type: 'boolean',
      description: 'Whether every sitemap of the site was read',
      condition: { field: 'operation', value: 'spicrawl_map' },
    },
    crawlId: {
      type: 'string',
      description: 'Spicrawl crawl ID',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    status: {
      type: 'string',
      description: 'Crawl status',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    pages: {
      type: 'array',
      description: 'Crawled pages [{url, depth, statusCode, markdown, title, description}]',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    failedCount: {
      type: 'number',
      description: 'Number of pages that could not be fetched',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    crawlError: {
      type: 'string',
      description: 'Why the crawl failed or stopped early',
      condition: { field: 'operation', value: 'spicrawl_crawl' },
    },
    truncated: { type: 'boolean', description: 'Whether content or results were cut off' },
    creditsUsed: { type: 'number', description: 'Spicrawl credits charged' },
  },
}

export const SpicrawlBlockMeta = {
  tags: ['web-scraping', 'automation'],
  url: 'https://spicrawl.com',
  templates: [
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl page summarizer',
      prompt:
        'Build a workflow that takes a URL, scrapes it to markdown with Spicrawl, and has an agent write a short summary with the key facts.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['research', 'content'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl pricing watcher',
      prompt:
        'Build a scheduled workflow that scrapes competitor pricing pages with Spicrawl each morning, compares them with the last saved copy in a table, and posts changes to Slack.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['monitoring', 'research'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl docs knowledge base',
      prompt:
        'Build a workflow that crawls a documentation site with Spicrawl and saves every page as markdown into a knowledge base an agent can answer questions from.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'content'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl lead researcher',
      prompt:
        'Build a workflow that reads company websites from a table, scrapes each homepage with Spicrawl, and writes what the company sells and who it sells to back to the row.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'research'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl site inventory',
      prompt:
        'Build a workflow that maps a website with Spicrawl and writes every URL to a table so the team can review which pages exist.',
      modules: ['tables', 'workflows'],
      category: 'operations',
      tags: ['seo', 'analysis'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl content gap report',
      prompt:
        'Build a workflow that maps my website and a competitor website with Spicrawl, compares the URL lists, and has an agent write a report of topics the competitor covers that I do not.',
      modules: ['agent', 'files', 'workflows'],
      category: 'marketing',
      tags: ['seo', 'content'],
    },
    {
      icon: SpicrawlIcon,
      title: 'Spicrawl ticket page reader',
      prompt:
        'Build a workflow that takes a link a customer sent, scrapes it with Spicrawl, and has an agent draft a support reply that refers to what the page says.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support'],
    },
  ],
  skills: [
    {
      name: 'read-web-page',
      description: 'Read one web page as markdown and answer from it. Use when you have a URL.',
      content:
        '# Read a Web Page\n\n## Steps\n1. Scrape the URL.\n2. If the scrape fails, report the reason. Never answer from a blocked page.\n3. Answer from the returned markdown.\n\n## Output\nThe answer, with the URL as its source.',
    },
    {
      name: 'find-page-on-site',
      description:
        'Find the right page on a website, then read it. Use when you only have a domain.',
      content:
        '# Find a Page on a Site\n\n## Steps\n1. Map the site, using include paths if you know the section.\n2. Pick the URLs that fit the question.\n3. Scrape only those pages.\n\n## Output\nThe answer and the URLs it came from.',
    },
    {
      name: 'ingest-documentation-site',
      description:
        'Crawl a documentation or help site into markdown. Use when many pages of one site are needed.',
      content:
        '# Ingest a Documentation Site\n\n## Steps\n1. Crawl from the section root with include paths and a page limit.\n2. Check the failed count and whether the result was truncated.\n3. Keep each page with its URL and title.\n\n## Output\nThe pages, plus what was left out.',
    },
    {
      name: 'compare-page-with-snapshot',
      description: 'Check what changed on a page since it was last saved. Use for monitoring.',
      content:
        '# Compare a Page With a Snapshot\n\n## Steps\n1. Scrape the page.\n2. Compare the markdown with the saved copy.\n3. Ignore navigation and date stamps.\n\n## Output\nA short list of meaningful changes, or that nothing changed.',
    },
  ],
} as const satisfies BlockMeta
