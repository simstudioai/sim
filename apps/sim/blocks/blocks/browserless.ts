import { BrowserlessIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import { mapperOperation, parseOptionalNumberInput } from '@/blocks/utils'

export const BrowserlessBlock: BlockConfig = {
  type: 'browserless',
  name: 'Browserless',
  description: 'Scrape, search, map, and crawl websites with Browserless',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Scrape any page with Browserless Smart Scrape, which moves from a plain fetch to a real browser, proxies, and CAPTCHA solving only when a page needs it. Search the web and scrape the results, list the URLs on a site, and run crawls that scrape every page they reach.',
  docsLink: 'https://docs.sim.ai/integrations/browserless',
  category: 'tools',
  integrationType: IntegrationType.Search,
  bgColor: '#FFFFFF',
  icon: BrowserlessIcon,
  canvasPresentation: {
    defaultTitle: 'Browserless',
    sentences: {
      byOperation: {
        browserless_smart_scrape: [
          { text: 'Scrape', field: 'url', core: true },
          { text: 'as', field: 'formats' },
        ],
        browserless_search: [{ text: 'Search the web for', field: 'query', core: true }],
        browserless_map: [
          { text: 'List the URLs on', field: 'url', core: true },
          { text: 'matching', field: 'search' },
        ],
        browserless_start_crawl: [{ text: 'Crawl', field: 'url', core: true }],
        browserless_get_crawl: [{ text: 'Read crawl', field: 'crawlId', core: true }],
        browserless_list_crawls: ['List recent crawls'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Smart Scrape', id: 'browserless_smart_scrape' },
        { label: 'Search', id: 'browserless_search' },
        { label: 'Map Site', id: 'browserless_map' },
        { label: 'Start Crawl', id: 'browserless_start_crawl' },
        { label: 'Get Crawl', id: 'browserless_get_crawl' },
        { label: 'List Crawls', id: 'browserless_list_crawls' },
      ],
      value: () => 'browserless_smart_scrape',
    },
    {
      id: 'credential',
      title: 'Browserless Account',
      type: 'oauth-input',
      serviceId: 'browserless',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Browserless credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Browserless Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'url',
      title: 'URL',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: ['browserless_smart_scrape', 'browserless_map', 'browserless_start_crawl'],
      },
      placeholder: 'https://example.com',
      required: true,
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_search' },
      placeholder: 'headless browser pricing',
      required: true,
    },
    {
      id: 'formats',
      title: 'Formats',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: 'markdown, links',
    },
    {
      id: 'jsonPrompt',
      title: 'Extract as JSON',
      type: 'long-input',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: 'The plan names and their monthly prices',
    },
    {
      id: 'jsonSchema',
      title: 'JSON Schema',
      type: 'code',
      language: 'json',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: '{"type": "object", "properties": {"plans": {"type": "array"}}}',
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON Schema describing the data to extract from a web page. Return ONLY a JSON object.',
        placeholder: 'Describe the data to extract...',
        generationType: 'json-object',
      },
    },
    {
      id: 'onlyMainContent',
      title: 'Only Main Content',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['browserless_smart_scrape', 'browserless_search', 'browserless_start_crawl'],
      },
      mode: 'advanced',
    },
    {
      id: 'includeTags',
      title: 'Include Selectors',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: 'article, .content',
      mode: 'advanced',
    },
    {
      id: 'excludeTags',
      title: 'Exclude Selectors',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: 'nav, .ads',
      mode: 'advanced',
    },
    {
      id: 'waitFor',
      title: 'Wait (ms)',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      placeholder: '1000',
      mode: 'advanced',
    },
    {
      id: 'proxy',
      title: 'Proxy',
      type: 'dropdown',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      options: [
        { label: 'None', id: '' },
        { label: 'Residential', id: 'residential' },
        { label: 'Datacenter', id: 'datacenter' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'country',
      title: 'Country',
      type: 'short-input',
      condition: { field: 'operation', value: ['browserless_smart_scrape', 'browserless_search'] },
      placeholder: 'us',
      mode: 'advanced',
    },
    {
      id: 'blockAds',
      title: 'Block Ads',
      type: 'switch',
      condition: { field: 'operation', value: 'browserless_smart_scrape' },
      mode: 'advanced',
    },
    {
      id: 'sources',
      title: 'Sources',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_search' },
      placeholder: 'web, news',
      mode: 'advanced',
    },
    {
      id: 'tbs',
      title: 'Time Range',
      type: 'dropdown',
      condition: { field: 'operation', value: 'browserless_search' },
      options: [
        { label: 'Any time', id: '' },
        { label: 'Past day', id: 'day' },
        { label: 'Past week', id: 'week' },
        { label: 'Past month', id: 'month' },
        { label: 'Past year', id: 'year' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'categories',
      title: 'Categories',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_search' },
      placeholder: 'github, research, pdf',
      mode: 'advanced',
    },
    {
      id: 'lang',
      title: 'Language',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_search' },
      placeholder: 'en',
      mode: 'advanced',
    },
    {
      id: 'location',
      title: 'Location',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_search' },
      placeholder: 'Toronto, Ontario, Canada',
      mode: 'advanced',
    },
    {
      id: 'scrapeFormats',
      title: 'Scrape Formats',
      type: 'short-input',
      condition: { field: 'operation', value: ['browserless_search', 'browserless_start_crawl'] },
      placeholder: 'markdown',
      mode: 'advanced',
    },
    {
      id: 'search',
      title: 'Rank By',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_map' },
      placeholder: 'pricing',
    },
    {
      id: 'sitemap',
      title: 'Sitemap',
      type: 'dropdown',
      condition: { field: 'operation', value: 'browserless_map' },
      options: [
        { label: 'Include', id: 'include' },
        { label: 'Skip', id: 'skip' },
        { label: 'Only', id: 'only' },
      ],
      value: () => 'include',
      mode: 'advanced',
    },
    {
      id: 'includeSubdomains',
      title: 'Include Subdomains',
      type: 'switch',
      condition: { field: 'operation', value: 'browserless_map' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: [
          'browserless_search',
          'browserless_map',
          'browserless_start_crawl',
          'browserless_list_crawls',
        ],
      },
      placeholder: '10',
    },
    {
      id: 'maxDepth',
      title: 'Max Depth',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_start_crawl' },
      placeholder: '5',
      mode: 'advanced',
    },
    {
      id: 'includePaths',
      title: 'Include Paths',
      type: 'long-input',
      condition: { field: 'operation', value: 'browserless_start_crawl' },
      placeholder: 'One regex pattern per line, e.g. /blog/.*',
      mode: 'advanced',
    },
    {
      id: 'excludePaths',
      title: 'Exclude Paths',
      type: 'long-input',
      condition: { field: 'operation', value: 'browserless_start_crawl' },
      placeholder: 'One regex pattern per line, e.g. /tag/.*',
      mode: 'advanced',
    },
    {
      id: 'allowSubdomains',
      title: 'Follow Subdomains',
      type: 'switch',
      condition: { field: 'operation', value: 'browserless_start_crawl' },
      mode: 'advanced',
    },
    {
      id: 'webhookUrl',
      title: 'Webhook URL',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_start_crawl' },
      placeholder: 'https://example.com/webhooks/browserless',
      mode: 'advanced',
    },
    {
      id: 'crawlId',
      title: 'Crawl ID',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_get_crawl' },
      placeholder: 'Crawl ID from Start Crawl',
      required: true,
    },
    {
      id: 'skip',
      title: 'Skip Pages',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_get_crawl' },
      placeholder: '0',
      mode: 'advanced',
    },
    {
      id: 'status',
      title: 'Status',
      type: 'dropdown',
      condition: { field: 'operation', value: 'browserless_list_crawls' },
      options: [
        { label: 'Any', id: '' },
        { label: 'In progress', id: 'in-progress' },
        { label: 'Completed', id: 'completed' },
        { label: 'Failed', id: 'failed' },
        { label: 'Cancelled', id: 'cancelled' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      condition: { field: 'operation', value: 'browserless_list_crawls' },
      placeholder: 'nextCursor from the last call',
      mode: 'advanced',
    },
    {
      id: 'timeout',
      title: 'Timeout (ms)',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: ['browserless_smart_scrape', 'browserless_search', 'browserless_map'],
      },
      placeholder: '60000',
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'browserless_smart_scrape',
      'browserless_search',
      'browserless_map',
      'browserless_start_crawl',
      'browserless_get_crawl',
      'browserless_list_crawls',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const limitMax: Record<string, number> = {
          browserless_search: 100,
          browserless_map: 5000,
          browserless_list_crawls: 100,
        }
        return {
          ...params,
          limit: [
            'browserless_search',
            'browserless_map',
            'browserless_start_crawl',
            'browserless_list_crawls',
          ].includes(operation)
            ? parseOptionalNumberInput(params.limit, 'Limit', {
                integer: true,
                min: 1,
                max: limitMax[operation],
              })
            : undefined,
          waitFor:
            operation === 'browserless_smart_scrape'
              ? parseOptionalNumberInput(params.waitFor, 'Wait (ms)', { integer: true, min: 0 })
              : undefined,
          timeout: ['browserless_smart_scrape', 'browserless_search', 'browserless_map'].includes(
            operation
          )
            ? parseOptionalNumberInput(params.timeout, 'Timeout (ms)', { integer: true, min: 1 })
            : undefined,
          maxDepth:
            operation === 'browserless_start_crawl'
              ? parseOptionalNumberInput(params.maxDepth, 'Max Depth', {
                  integer: true,
                  min: 0,
                  max: 20,
                })
              : undefined,
          skip:
            operation === 'browserless_get_crawl'
              ? parseOptionalNumberInput(params.skip, 'Skip Pages', { integer: true, min: 0 })
              : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Browserless API token credential ID' },
    url: { type: 'string', description: 'Page or site URL' },
    query: { type: 'string', description: 'Search query' },
    formats: { type: 'string', description: 'Comma-separated scrape formats' },
    jsonPrompt: { type: 'string', description: 'What to extract as JSON' },
    jsonSchema: { type: 'json', description: 'JSON Schema for extraction' },
    onlyMainContent: { type: 'boolean', description: 'Keep only the main content' },
    includeTags: { type: 'string', description: 'CSS selectors to keep' },
    excludeTags: { type: 'string', description: 'CSS selectors to remove' },
    waitFor: { type: 'number', description: 'Milliseconds to wait after load' },
    proxy: { type: 'string', description: 'Proxy type' },
    country: { type: 'string', description: 'Country code' },
    blockAds: { type: 'boolean', description: 'Block ads' },
    sources: { type: 'string', description: 'Search sources' },
    tbs: { type: 'string', description: 'Search time range' },
    categories: { type: 'string', description: 'Search categories' },
    lang: { type: 'string', description: 'Search language' },
    location: { type: 'string', description: 'Search location' },
    scrapeFormats: { type: 'string', description: 'Formats for scraped results or crawl pages' },
    search: { type: 'string', description: 'Text to rank mapped URLs by' },
    sitemap: { type: 'string', description: 'Sitemap handling' },
    includeSubdomains: { type: 'boolean', description: 'Include subdomains in the map' },
    limit: { type: 'number', description: 'Most results, URLs, pages, or crawls to return' },
    maxDepth: { type: 'number', description: 'Crawl depth' },
    includePaths: { type: 'string', description: 'Paths to crawl' },
    excludePaths: { type: 'string', description: 'Paths to skip' },
    allowSubdomains: { type: 'boolean', description: 'Follow subdomains while crawling' },
    webhookUrl: { type: 'string', description: 'Crawl webhook URL' },
    crawlId: { type: 'string', description: 'Crawl ID' },
    skip: { type: 'number', description: 'Crawl pages to skip' },
    status: { type: 'string', description: 'Crawl status filter' },
    cursor: { type: 'string', description: 'Crawl list cursor' },
    timeout: { type: 'number', description: 'Request timeout in milliseconds' },
  },
  outputs: {
    markdown: { type: 'string', description: 'Page content as markdown' },
    html: { type: 'string', description: 'Cleaned page HTML' },
    rawText: { type: 'string', description: 'Plain text of the page' },
    content: { type: 'string', description: 'Page content in its native type' },
    links: { type: 'array', description: 'Links on the page, or URLs found on the site' },
    images: { type: 'array', description: 'Image URLs on the page' },
    json: { type: 'json', description: 'Structured data extracted from the page' },
    summary: { type: 'string', description: 'Summary of the page' },
    screenshot: { type: 'string', description: 'Base64 screenshot' },
    metadata: { type: 'json', description: 'Page metadata (title, description, statusCode)' },
    strategy: { type: 'string', description: 'How the page was read' },
    web: { type: 'array', description: 'Web search results' },
    news: { type: 'array', description: 'News search results' },
    totalResults: { type: 'number', description: 'Number of search results' },
    count: { type: 'number', description: 'Number of mapped URLs' },
    id: { type: 'string', description: 'Crawl ID' },
    status: { type: 'string', description: 'Crawl status' },
    total: { type: 'number', description: 'Pages found by the crawl' },
    completed: { type: 'number', description: 'Pages scraped by the crawl' },
    pages: {
      type: 'array',
      description: 'Crawled pages (status, contentUrl, metadata)',
    },
    nextSkip: { type: 'number', description: 'Skip value for the next batch of crawl pages' },
    crawls: { type: 'array', description: 'Recent crawls' },
    nextCursor: { type: 'string', description: 'Cursor for the next page of crawls' },
  },
}

export const BrowserlessBlockMeta = {
  tags: ['web-scraping', 'automation', 'enrichment', 'seo'],
  url: 'https://www.browserless.io',
  templates: [
    {
      icon: BrowserlessIcon,
      title: 'Browserless competitor pricing tracker',
      prompt:
        'Build a scheduled workflow that reads competitor pricing page URLs from a Sim table, scrapes each page with Browserless Smart Scrape as JSON with the plan names and monthly prices, compares them with the last saved prices, and saves the new prices and any change to the row.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['competitive-intelligence', 'monitoring'],
      featured: true,
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless docs to knowledge base',
      prompt:
        'Create a workflow that starts a Browserless crawl of a documentation site, checks the crawl until it completes, reads each crawled page as markdown, and adds every page to a Sim knowledge base with its title and URL.',
      modules: ['knowledge-base', 'workflows'],
      category: 'engineering',
      tags: ['documentation', 'rag'],
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless research brief',
      prompt:
        'Build a workflow that takes a topic, searches the web and news with Browserless and scrapes the top results as markdown, then has an agent write a one-page brief with a source link for every claim.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['research', 'content'],
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless lead enrichment from websites',
      prompt:
        'Create a workflow that reads company website URLs from a Sim table, scrapes each homepage and about page with Browserless Smart Scrape, has an agent extract the industry, product, and team size, and writes them back to the row.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'sales',
      tags: ['enrichment', 'prospecting'],
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless site audit',
      prompt:
        'Build a workflow that maps every URL on a website with Browserless, scrapes each page for its title, meta description, and status code, and saves pages with a missing title or description, or an error status, to a Sim table.',
      modules: ['tables', 'workflows'],
      category: 'marketing',
      tags: ['seo', 'audit'],
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless page change alerts',
      prompt:
        'Create a scheduled workflow that scrapes a list of policy and changelog pages with Browserless Smart Scrape as markdown, compares each with the copy saved in workspace files, saves the new copy, and posts a summary of anything that changed to Slack.',
      modules: ['scheduled', 'files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'alerts'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: BrowserlessIcon,
      title: 'Browserless news digest',
      prompt:
        'Build a scheduled workflow that searches Browserless news results from the past day for a list of company names, has an agent group the stories by company and summarize each in two sentences, and emails the digest every morning.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['news', 'monitoring'],
      alsoIntegrations: ['gmail'],
    },
  ],
  skills: [
    {
      name: 'scrape-pages-with-browserless',
      description:
        'Scrape a web page with Browserless Smart Scrape, including pages that need a real browser or block bots.',
      content:
        '# Scrape Pages with Browserless\n\nRead any page as markdown, HTML, text, or structured JSON.\n\n## Steps\n1. Pass the full URL to Smart Scrape; it starts with a plain fetch and moves to a browser, proxies, and CAPTCHA solving only when the page needs them.\n2. Ask for markdown for reading and summarizing, links to follow, or JSON with a prompt or schema for structured fields.\n3. Keep Only Main Content on to drop navigation and footers; use include and exclude selectors when a page mixes content.\n4. Add a wait in milliseconds for pages that load their content after the first render.\n5. Use a residential proxy and a country only for pages that block datacenter traffic or change by location.\n\n## Output\nThe page content in the requested formats, plus the page title, description, and status code.\n\nReference: https://docs.browserless.io',
    },
    {
      name: 'crawl-sites-with-browserless',
      description: 'Crawl a website with Browserless and read every page it scrapes.',
      content:
        "# Crawl Sites with Browserless\n\nCollect every page of a site or a section of it.\n\n## Steps\n1. Map the site first when you only need some pages, and pass a search term to rank the URLs.\n2. Start a crawl from the section's URL with a page limit, a depth, and include paths so it stays on topic.\n3. Check the crawl with Get Crawl until its status is completed, failed, or cancelled.\n4. Read pages in batches, passing nextSkip from each call until it is empty.\n5. Download each page's content from contentUrl right away, since the link expires after about an hour.\n\n## Output\nThe crawl ID, status, page counts, and each page's metadata and content link.\n\nReference: https://docs.browserless.io",
    },
    {
      name: 'research-the-web-with-browserless',
      description: 'Search the web with Browserless and scrape the results in one step.',
      content:
        "# Research the Web with Browserless\n\nFind and read sources for a question in one call.\n\n## Steps\n1. Write a specific query and pick sources: web for pages, news for recent stories, images for pictures.\n2. Narrow with a time range or a category such as github, research, or pdf when it helps.\n3. Add markdown as a scrape format to get each result page's content along with the result.\n4. Keep the limit within the plan's cap; a higher limit is rejected.\n5. Cite each result's URL with anything you take from it.\n\n## Output\nRanked results with title, URL, snippet, and page content when scraped.\n\nReference: https://docs.browserless.io",
    },
  ],
} as const satisfies BlockMeta
