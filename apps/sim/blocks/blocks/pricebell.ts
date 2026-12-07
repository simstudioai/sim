import { PriceBellIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

export const PriceBellBlock: BlockConfig = {
  type: 'pricebell',
  name: 'PriceBell',
  description: 'Track Google Shopping prices in 33 countries with history and alerts',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Search Google Shopping in 33 countries and read the price history of any product ID, then keep a watchlist of Google Shopping products checked on a schedule: track a product in a country with a target price, list and read tracked products with their lowest, highest and first price, change alerts and check intervals, check a price now or stop tracking.',
  docsLink: 'https://docs.sim.ai/integrations/pricebell',
  category: 'tools',
  integrationType: IntegrationType.Commerce,
  bgColor: '#FFFFFF',
  icon: PriceBellIcon,
  canvasPresentation: {
    defaultTitle: 'PriceBell',
    sentences: {
      byOperation: {
        search_products: [
          { text: 'Search Google Shopping for', field: 'query', core: true },
          { text: 'in', field: 'marketplace' },
        ],
        get_price_history: [
          { text: 'Get the price history of', field: 'googleProductId', core: true },
          { text: 'over', field: 'days', after: 'days' },
        ],
        track_product: [
          { text: 'Track', field: 'product', core: true },
          { text: 'with a target price of', field: 'targetPrice' },
        ],
        list_products: [{ text: 'List tracked products matching', field: 'filter', core: true }],
        get_product: [{ text: 'Get tracked product', field: 'productId', core: true }],
        update_product: [
          { text: 'Update tracked product', field: 'productId', core: true },
          { text: 'with a target price of', field: 'targetPrice' },
        ],
        check_product: [
          { text: 'Check the price of tracked product', field: 'productId', core: true },
        ],
        untrack_product: [{ text: 'Stop tracking', field: 'productId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Search Products', id: 'search_products' },
        { label: 'Get Price History', id: 'get_price_history' },
        { label: 'Track Product', id: 'track_product' },
        { label: 'List Tracked Products', id: 'list_products' },
        { label: 'Get Tracked Product', id: 'get_product' },
        { label: 'Update Tracked Product', id: 'update_product' },
        { label: 'Check Price Now', id: 'check_product' },
        { label: 'Stop Tracking', id: 'untrack_product' },
      ],
      value: () => 'search_products',
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'airpods pro',
      condition: { field: 'operation', value: 'search_products' },
      required: { field: 'operation', value: 'search_products' },
    },
    {
      id: 'googleProductId',
      title: 'Google Product ID',
      type: 'short-input',
      placeholder: '6883422599141817139',
      condition: { field: 'operation', value: ['get_price_history', 'list_products'] },
      required: { field: 'operation', value: 'get_price_history' },
    },
    {
      id: 'product',
      title: 'Product',
      type: 'short-input',
      placeholder: 'Product ID or a Google Shopping link',
      condition: { field: 'operation', value: 'track_product' },
      required: { field: 'operation', value: 'track_product' },
    },
    {
      id: 'marketplace',
      title: 'Country',
      type: 'dropdown',
      options: [
        { label: 'United States (USD)', id: 'us' },
        { label: 'United Kingdom (GBP)', id: 'gb' },
        { label: 'France (EUR)', id: 'fr' },
        { label: 'Germany (EUR)', id: 'de' },
        { label: 'Spain (EUR)', id: 'es' },
        { label: 'Italy (EUR)', id: 'it' },
        { label: 'Netherlands (EUR)', id: 'nl' },
        { label: 'Belgium (EUR)', id: 'be' },
        { label: 'Austria (EUR)', id: 'at' },
        { label: 'Switzerland (CHF)', id: 'ch' },
        { label: 'Ireland (EUR)', id: 'ie' },
        { label: 'Portugal (EUR)', id: 'pt' },
        { label: 'Poland (PLN)', id: 'pl' },
        { label: 'Sweden (SEK)', id: 'se' },
        { label: 'Denmark (DKK)', id: 'dk' },
        { label: 'Norway (NOK)', id: 'no' },
        { label: 'Finland (EUR)', id: 'fi' },
        { label: 'Czechia (CZK)', id: 'cz' },
        { label: 'Hungary (HUF)', id: 'hu' },
        { label: 'Romania (RON)', id: 'ro' },
        { label: 'Greece (EUR)', id: 'gr' },
        { label: 'Canada (CAD)', id: 'ca' },
        { label: 'Mexico (MXN)', id: 'mx' },
        { label: 'Brazil (BRL)', id: 'br' },
        { label: 'Argentina (ARS)', id: 'ar' },
        { label: 'Chile (CLP)', id: 'cl' },
        { label: 'Colombia (COP)', id: 'co' },
        { label: 'Australia (AUD)', id: 'au' },
        { label: 'New Zealand (NZD)', id: 'nz' },
        { label: 'India (INR)', id: 'in' },
        { label: 'Singapore (SGD)', id: 'sg' },
        { label: 'United Arab Emirates (AED)', id: 'ae' },
        { label: 'South Africa (ZAR)', id: 'za' },
      ],
      value: () => 'us',
      condition: {
        field: 'operation',
        value: ['search_products', 'get_price_history', 'track_product'],
      },
    },
    {
      id: 'productId',
      title: 'Product ID',
      type: 'short-input',
      placeholder: 'Id returned when the product was tracked',
      condition: {
        field: 'operation',
        value: ['get_product', 'update_product', 'check_product', 'untrack_product'],
      },
      required: {
        field: 'operation',
        value: ['get_product', 'update_product', 'check_product', 'untrack_product'],
      },
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'dropdown',
      options: [
        { label: 'All', id: 'all' },
        { label: 'Price Drops', id: 'drops' },
        { label: 'At Target Price', id: 'target' },
        { label: 'Out of Stock', id: 'out_of_stock' },
        { label: 'Needs Attention', id: 'attention' },
        { label: 'Paused', id: 'paused' },
      ],
      value: () => 'all',
      condition: { field: 'operation', value: 'list_products' },
    },
    {
      id: 'targetPrice',
      title: 'Target Price',
      type: 'short-input',
      placeholder: 'Email me at or below this price',
      condition: { field: 'operation', value: ['track_product', 'update_product'] },
    },
    {
      id: 'intervalMinutes',
      title: 'Check Interval',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Daily', id: '1440' },
        { label: 'Every 12 hours', id: '720' },
        { label: 'Every 6 hours', id: '360' },
        { label: 'Hourly', id: '60' },
        { label: 'Every 30 minutes', id: '30' },
        { label: 'Every 5 minutes', id: '5' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['track_product', 'update_product'] },
      mode: 'advanced',
    },
    {
      id: 'alertOnDrop',
      title: 'Alert on Price Drop',
      type: 'dropdown',
      options: [
        { label: 'Leave As Is', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_product' },
    },
    {
      id: 'paused',
      title: 'Pause Checks',
      type: 'dropdown',
      options: [
        { label: 'Leave As Is', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_product' },
    },
    {
      id: 'wait',
      title: 'Wait for the Check',
      type: 'switch',
      condition: { field: 'operation', value: ['track_product', 'check_product'] },
      mode: 'advanced',
    },
    {
      id: 'days',
      title: 'Days',
      type: 'short-input',
      placeholder: 'Defaults to 90',
      condition: { field: 'operation', value: ['get_price_history', 'get_product'] },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'Defaults to 1',
      condition: { field: 'operation', value: 'list_products' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Defaults to 20',
      condition: { field: 'operation', value: 'list_products' },
      mode: 'advanced',
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your PriceBell API key',
      password: true,
      required: true,
    },
  ],
  tools: {
    access: [
      'pricebell_search_products',
      'pricebell_get_price_history',
      'pricebell_track_product',
      'pricebell_list_products',
      'pricebell_get_product',
      'pricebell_update_product',
      'pricebell_check_product',
      'pricebell_untrack_product',
    ],
    config: {
      tool: (params) => `pricebell_${params.operation}`,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const result: Record<string, unknown> = {}
        if (operation === 'get_price_history' || operation === 'get_product') {
          result.days = parseOptionalNumberInput(params.days, 'Days', { integer: true, min: 1 })
        }
        if (operation === 'list_products') {
          result.page = parseOptionalNumberInput(params.page, 'Page', { integer: true, min: 1 })
          result.limit = parseOptionalNumberInput(params.limit, 'Limit', { integer: true, min: 1 })
        }
        if (operation === 'track_product' || operation === 'update_product') {
          result.targetPrice = parseOptionalNumberInput(params.targetPrice, 'Target Price', {
            min: 0,
          })
          result.intervalMinutes = parseOptionalNumberInput(
            params.intervalMinutes,
            'Check Interval',
            {
              integer: true,
              min: 1,
            }
          )
        }
        if (operation === 'update_product') {
          result.alertOnDrop = parseOptionalBooleanInput(params.alertOnDrop)
          result.paused = parseOptionalBooleanInput(params.paused)
        }
        if (operation === 'track_product' || operation === 'check_product') {
          result.wait = parseOptionalBooleanInput(params.wait)
        }
        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    query: { type: 'string', description: 'Search terms (e.g., "airpods pro")' },
    marketplace: {
      type: 'string',
      description:
        'Google Shopping country, as a two-letter code: us (default), gb, fr, de, ca, au and 27 more; prices are in its currency',
    },
    googleProductId: {
      type: 'string',
      description:
        'Google Shopping product ID (the number after catalogid: in a Google Shopping link) (e.g., "6883422599141817139")',
    },
    days: {
      type: 'number',
      description: 'Days of history to return (defaults to 90; the free plan reads the last 30)',
    },
    product: {
      type: 'string',
      description:
        'Google Shopping product ID (6883422599141817139) or Google Shopping product link',
    },
    targetPrice: {
      type: 'number',
      description: 'Email the owner when the price goes at or below this amount',
    },
    intervalMinutes: {
      type: 'number',
      description:
        'Minutes between two checks: 5, 30, 60, 360, 720, 1440 (1440 = daily, the default). Checks faster than daily need a paid plan or a credit pack',
    },
    wait: {
      type: 'boolean',
      description: 'Answer once the check is done, up to 45 seconds (defaults to false)',
    },
    filter: {
      type: 'string',
      description:
        'Watchlist filter: all (default), drops (cheaper than when added), target (at or below the target price), out_of_stock, attention (last check failed) or paused',
    },
    page: { type: 'number', description: 'Page number (defaults to 1)' },
    limit: { type: 'number', description: 'Products per page (defaults to 20)' },
    productId: {
      type: 'string',
      description: 'Id of the tracked product, returned when it was added',
    },
    alertOnDrop: {
      type: 'boolean',
      description: 'Email the owner when the price drops or the product is offered again',
    },
    paused: {
      type: 'boolean',
      description: 'true stops checking (and charging) for now; false resumes',
    },
    apiKey: { type: 'string', description: 'PriceBell API key' },
  },
  outputs: {
    results: { type: 'json', description: 'Products found on Google Shopping' },
    products: { type: 'json', description: 'Tracked products on this page' },
    total: { type: 'number', description: 'Products matching the filters' },
    page: { type: 'number', description: 'Page returned' },
    productId: { type: 'string', description: 'Id of this watchlist entry' },
    googleProductId: {
      type: 'string',
      description:
        'Google Shopping product ID (the number after catalogid: in a Google Shopping link)',
    },
    marketplace: { type: 'string', description: 'Google Shopping country' },
    url: { type: 'string', description: 'Product page on Google Shopping' },
    title: { type: 'string', description: 'null until the first check' },
    image: { type: 'string', description: 'Main product image' },
    brand: { type: 'string', description: 'Brand shown by Google Shopping' },
    currency: { type: 'string', description: 'ISO 4217 code of the prices' },
    price: { type: 'number', description: 'Latest price; null when there is no offer' },
    firstPrice: { type: 'number', description: 'Price at the first check' },
    lowestPrice: {
      type: 'number',
      description: 'Lowest price seen, or of the period for a price history',
    },
    highestPrice: {
      type: 'number',
      description: 'Highest price seen, or of the period for a price history',
    },
    inStock: { type: 'boolean', description: 'null until the first check' },
    stock: { type: 'string', description: "Google Shopping's availability text" },
    seller: { type: 'string', description: 'Seller of the offer shown (Buy Box)' },
    targetPrice: { type: 'number', description: 'Alert threshold' },
    alertOnDrop: {
      type: 'boolean',
      description:
        'Email when the price drops or the product is offered again (on the free plan, for the first 5 products with an alert)',
    },
    alertsPaused: {
      type: 'boolean',
      description:
        "true when the product has an alert set (alert_on_drop or target_price) but no email goes: past the free plan's 5 products with an alert",
    },
    intervalMinutes: { type: 'number', description: 'Minutes between two checks' },
    status: { type: 'string', description: "Paused products aren't checked" },
    pauseReason: {
      type: 'string',
      description:
        'Who paused it: user (you, resumed with paused: false) or team (our team: only we resume it, write to us; paused: false answers paused_by_team)',
    },
    lastError: {
      type: 'string',
      description: "Why the last check didn't go through, if it didn't",
    },
    checking: { type: 'boolean', description: "A check is due or running; poll until it's false" },
    lastCheckedAt: { type: 'string', description: 'When the last check ran' },
    nextCheckAt: { type: 'string', description: 'When the next one is due' },
    createdAt: { type: 'string', description: 'When it was added' },
    averagePrice: { type: 'number', description: "Average of the period's prices" },
    historyDays: { type: 'number', description: 'Days the history covers' },
    historyLimited: {
      type: 'boolean',
      description: "true when the period asked for was cut to the free plan's 30 days",
    },
    history: { type: 'json', description: 'Prices read over the period, oldest first' },
    deleted: { type: 'boolean', description: 'Whether the product was removed' },
  },
}

export const PriceBellBlockMeta = {
  tags: ['monitoring', 'web-scraping', 'data-analytics'],
  url: 'https://www.pricebell.dev',
  templates: [
    {
      icon: PriceBellIcon,
      title: 'Google Shopping price drop alert',
      prompt:
        'Build a workflow that tracks a list of Google Shopping products with PriceBell, each in its country and with my target price, and emails me when one of them goes at or below its target.',
      modules: ['scheduled', 'workflows'],
      category: 'productivity',
      tags: ['monitoring', 'ecommerce'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: PriceBellIcon,
      title: 'Google Shopping deal checker',
      prompt:
        "Create an agent that takes a Google Shopping product ID and a country, reads its 90-day price history with PriceBell, and tells me whether today's price is a real deal compared with the period's lowest, highest and average price.",
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['analysis', 'ecommerce'],
    },
    {
      icon: PriceBellIcon,
      title: 'Competitor price log',
      prompt:
        'Build a scheduled workflow that lists my tracked Google Shopping products with PriceBell every morning, writes each price, stock status and seller to a table, and posts the products whose price dropped to Slack.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'sales',
      tags: ['monitoring', 'ecommerce'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PriceBellIcon,
      title: 'Product research across countries',
      prompt:
        'Create a workflow that searches Google Shopping with PriceBell for a product category in several countries, saves the results with price, rating and review count to a table, and has an agent shortlist the best candidates.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'sales',
      tags: ['research', 'ecommerce'],
    },
    {
      icon: PriceBellIcon,
      title: 'Stock-out monitor',
      prompt:
        'Build a scheduled workflow that lists my tracked Google Shopping products with PriceBell using the out of stock filter and alerts the team in Slack about any product that has no offer.',
      modules: ['scheduled', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'ecommerce'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'check-google-shopping-deal',
      description:
        "Judge whether a Google Shopping product's current price is a good deal from its PriceBell price history.",
      content:
        "# Check Google Shopping Deal\n\nTell whether today's price is worth buying at.\n\n## Steps\n1. Run the get price history operation for the product ID and country, with enough days to cover recent sales (for example 90).\n2. Compare the latest price with the lowest, highest and average price of the period.\n3. Note the stock-outs in the history.\n\n## Output\nReturn buy, wait or skip, with the current, lowest and average price and how far today's price is from the lowest.",
    },
    {
      name: 'set-google-shopping-price-alert',
      description:
        'Track a Google Shopping product with PriceBell and set the price at which its owner gets an email.',
      content:
        '# Set Google Shopping Price Alert\n\nGet an email when a product reaches a price.\n\n## Steps\n1. Search Google Shopping in the right country for the product if only its name is known, and take its product ID.\n2. Run the track product operation with the product ID or link, the country and the target price.\n3. Read the tracked product back and confirm its current price and target.\n\n## Output\nReturn the product title, current price, target price and how often it is checked.',
    },
    {
      name: 'report-google-shopping-watchlist',
      description:
        'Summarize a PriceBell watchlist: price drops, products at target and products that need attention.',
      content:
        '# Report Google Shopping Watchlist\n\nGive a short status of every tracked product.\n\n## Steps\n1. Run the list products operation with the drops, target and attention filters.\n2. For each product, compare the current price with its first and lowest price.\n3. Note products whose last check failed and why.\n\n## Output\nReturn three short lists: price drops, products at or below target, products that need attention.',
    },
  ],
} as const satisfies BlockMeta
