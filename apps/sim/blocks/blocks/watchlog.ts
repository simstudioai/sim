import { WatchlogIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

export const WatchlogBlock: BlockConfig = {
  type: 'watchlog',
  name: 'Watchlog',
  description: 'Track watch prices by reference with history and price alerts',
  authMode: AuthMode.ApiKey,
  longDescription:
    "Search watches and read the price history of any reference number, optionally narrowed to a condition and sellers' region, or of a single listing, then keep a watchlist checked on a schedule: track a watch with a target price, list and read tracked watches with their lowest, highest and first price, change alerts and check intervals, check a price now or stop tracking.",
  docsLink: 'https://docs.sim.ai/integrations/watchlog',
  category: 'tools',
  integrationType: IntegrationType.Commerce,
  bgColor: '#0e3b2e',
  icon: WatchlogIcon,
  canvasPresentation: {
    defaultTitle: 'Watchlog',
    sentences: {
      byOperation: {
        search_products: [
          { text: 'Search the watch market for', field: 'query', core: true },
          { text: 'in', field: 'marketplace' },
        ],
        get_price_history: [
          { text: 'Get the price history of', field: 'watchId', core: true },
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
      placeholder: 'Rolex Submariner',
      condition: { field: 'operation', value: 'search_products' },
      required: { field: 'operation', value: 'search_products' },
    },
    {
      id: 'watchId',
      title: 'Watch Reference',
      type: 'short-input',
      placeholder: '126610LN',
      condition: { field: 'operation', value: ['get_price_history', 'list_products'] },
      required: { field: 'operation', value: 'get_price_history' },
    },
    {
      id: 'product',
      title: 'Product',
      type: 'short-input',
      placeholder: '126610LN, 126610LN:used:europe or a listing link',
      condition: { field: 'operation', value: 'track_product' },
      required: { field: 'operation', value: 'track_product' },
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
      id: 'marketplace',
      title: 'Currency',
      type: 'dropdown',
      options: [
        { label: 'USD', id: 'com' },
        { label: 'EUR', id: 'eu' },
        { label: 'GBP', id: 'co.uk' },
      ],
      value: () => 'com',
      condition: {
        field: 'operation',
        value: ['search_products', 'get_price_history', 'track_product'],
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
      placeholder: 'Enter your Watchlog API key',
      password: true,
      required: true,
    },
  ],
  tools: {
    access: [
      'watchlog_search_products',
      'watchlog_get_price_history',
      'watchlog_track_product',
      'watchlog_list_products',
      'watchlog_get_product',
      'watchlog_update_product',
      'watchlog_check_product',
      'watchlog_untrack_product',
    ],
    config: {
      tool: (params) => `watchlog_${params.operation}`,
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
    query: { type: 'string', description: 'Search terms (e.g., "Rolex Submariner")' },
    marketplace: {
      type: 'string',
      description: 'Currency of the prices: com (USD), eu (EUR), co.uk (GBP) (defaults to "com")',
    },
    watchId: {
      type: 'string',
      description:
        "Watch reference number (126610LN), optionally narrowed to a condition and sellers' region (126610LN:used:europe), or listing id (id49860660)",
    },
    days: {
      type: 'number',
      description: 'Days of history to return (defaults to 90; the free plan reads the last 30)',
    },
    product: {
      type: 'string',
      description:
        'Reference number (126610LN), with its filters if any (126610LN:used:europe), listing id (id49860660) or listing link',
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
      description: 'Email the owner when the price drops or the product is back in stock',
    },
    paused: {
      type: 'boolean',
      description: 'true stops checking (and charging) for now; false resumes',
    },
    apiKey: { type: 'string', description: 'Watchlog API key' },
  },
  outputs: {
    results: { type: 'json', description: 'Products found on the watch market' },
    products: { type: 'json', description: 'Tracked products on this page' },
    total: { type: 'number', description: 'Products matching the filters' },
    page: { type: 'number', description: 'Page returned' },
    productId: { type: 'string', description: 'Id of this watchlist entry' },
    watchId: {
      type: 'string',
      description:
        "A watch model's reference number (126610LN), optionally followed by a condition (:new, :used) and where its sellers are (:europe, :north-america, :asia-pacific, :middle-east, or a country such as :de or :uk): 126610LN:used:europe",
    },
    marketplace: { type: 'string', description: 'Currency: com (USD), eu (EUR), co.uk (GBP)' },
    url: {
      type: 'string',
      description: "Link to the watch's listings (a model) or to the listing",
    },
    title: { type: 'string', description: 'null until the first check' },
    image: { type: 'string', description: 'Main product image' },
    brand: { type: 'string', description: 'Watch brand' },
    currency: { type: 'string', description: 'ISO 4217 code of the prices' },
    price: {
      type: 'number',
      description:
        "Latest price: a model's lowest asking price among the listings matching its filters, or the listing's; null when none has a price",
    },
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
    stock: {
      type: 'string',
      description:
        'How many listings match a model ("42 listings"), or "For sale" / "Sold" for a listing',
    },
    seller: {
      type: 'string',
      description:
        "Country code of the seller (US, DE, UK…): of the cheapest matching listing for a model, of the listing's seller for a listing",
    },
    targetPrice: { type: 'number', description: 'Alert threshold' },
    alertOnDrop: {
      type: 'boolean',
      description:
        'Email when the price drops or the product is back in stock (on the free plan, for the first 5 products with an alert)',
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

export const WatchlogBlockMeta = {
  tags: ['monitoring', 'web-scraping', 'data-analytics'],
  url: 'https://www.watchlog.dev',
  templates: [
    {
      icon: WatchlogIcon,
      title: 'Watch price drop alert',
      prompt:
        'Build a workflow that tracks a list of watch reference numbers with Watchlog, each with my target price, and emails me when the lowest asking price goes at or below its target.',
      modules: ['scheduled', 'workflows'],
      category: 'productivity',
      tags: ['monitoring', 'ecommerce'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: WatchlogIcon,
      title: 'Watch market check',
      prompt:
        "Create an agent that takes a watch reference number, reads its 90-day price history with Watchlog, and tells me whether today's lowest asking price is high or low compared with the period's lowest, highest and average price.",
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['analysis', 'ecommerce'],
    },
    {
      icon: WatchlogIcon,
      title: 'Watch dealer price log',
      prompt:
        'Build a scheduled workflow that lists my tracked watches with Watchlog every morning, writes each lowest asking price and listing count to a table, and posts the references whose price dropped to Slack.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'sales',
      tags: ['monitoring', 'ecommerce'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: WatchlogIcon,
      title: 'Watch region comparison',
      prompt:
        'Build a workflow that reads the price history of one reference number with Watchlog for new and used watches from Europe and North America, and writes a table comparing the lowest asking price of each.',
      modules: ['tables', 'workflows'],
      category: 'sales',
      tags: ['analysis', 'ecommerce'],
    },
    {
      icon: WatchlogIcon,
      title: 'Watch collection valuation',
      prompt:
        'Create a workflow that reads the current lowest asking price of every reference in my collection table with Watchlog and has an agent write a short valuation with the total and the biggest movers.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['research', 'ecommerce'],
    },
  ],
  skills: [
    {
      name: 'check-watch-price',
      description:
        "Judge whether a watch's current asking price is high or low from its Watchlog price history.",
      content:
        "# Check Watch Price\n\nTell whether now is a good time to buy or sell a reference.\n\n## Steps\n1. Run the get price history operation for the reference number, narrowed to a condition and region if the user gave one, over 90 days or more.\n2. Compare the latest price with the lowest, highest and average price of the period.\n3. Note how many listings matched at the last reading.\n\n## Output\nReturn whether today's lowest asking price is low, normal or high, with the current, lowest and average price.",
    },
    {
      name: 'set-watch-price-alert',
      description:
        'Track a watch reference with Watchlog and set the price at which its owner gets an email.',
      content:
        '# Set Watch Price Alert\n\nGet an email when a reference reaches a price.\n\n## Steps\n1. Search watches if only the model name is known, and take its reference number.\n2. Run the track product operation with the reference (and its condition and region filters, if any) and the target price.\n3. Read the tracked watch back and confirm its current price and target.\n\n## Output\nReturn the model, current lowest asking price, target price and how often it is checked.',
    },
    {
      name: 'report-watch-watchlist',
      description:
        'Summarize a Watchlog watchlist: price drops, references at target and listings that sold.',
      content:
        '# Report Watch Watchlist\n\nGive a short status of every tracked watch.\n\n## Steps\n1. Run the list products operation with the drops, target and attention filters.\n2. For each watch, compare the current price with its first and lowest price.\n3. Note single listings that are sold and checks that failed.\n\n## Output\nReturn three short lists: price drops, watches at or below target, watches that need attention.',
    },
  ],
} as const satisfies BlockMeta
