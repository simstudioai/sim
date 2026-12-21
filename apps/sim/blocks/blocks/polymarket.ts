import { PolymarketIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { IntegrationType } from '@/blocks/types'
import { mapperOperation } from '@/blocks/utils'

const MARKET_REF_FIELD = ['marketId', 'marketSlug'] as const
const EVENT_REF_FIELD = ['eventId', 'eventSlug'] as const

export const PolymarketBlock: BlockConfig = {
  type: 'polymarket',
  name: 'Polymarket',
  description: 'Access prediction markets data from Polymarket',
  longDescription:
    'Get markets, market, events, event, tags, series, orderbook, price, midpoint, price history, last trade price, spread, tick size, positions, trades, activity, leaderboard, holders, and search.',
  docsLink: 'https://docs.sim.ai/integrations/polymarket',
  category: 'tools',
  integrationType: IntegrationType.Analytics,
  bgColor: '#4C82FB',
  iconColor: '#4C82FB',
  icon: PolymarketIcon,
  canvasPresentation: {
    defaultTitle: 'Polymarket',
    sentences: {
      byOperation: {
        get_markets: [
          'List prediction markets',
          { text: ', sorted by', field: 'order' },
          { text: ', tagged', field: 'tagId' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_market: [{ text: 'Fetch market', field: MARKET_REF_FIELD, core: true }],
        get_events: [
          'List events',
          { text: ', sorted by', field: 'orderEvents' },
          { text: ', tagged', field: 'tagId' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_event: [{ text: 'Fetch event', field: EVENT_REF_FIELD, core: true }],
        get_tags: [
          'List the tags available for filtering markets',
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        search: [{ text: 'Search markets, events, and profiles for', field: 'query', core: true }],
        get_series: [
          'List series of related markets',
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_series_by_id: [{ text: 'Fetch series', field: 'seriesId', core: true }],
        get_orderbook: [{ text: 'Read the order book for token', field: 'tokenId', core: true }],
        get_price: [
          { text: 'Read the price of token', field: 'tokenId', core: true },
          { text: ', on the', field: 'side', after: 'side' },
        ],
        get_midpoint: [{ text: 'Read the midpoint price of token', field: 'tokenId', core: true }],
        get_price_history: [
          { text: 'Read price history for token', field: 'tokenId', core: true },
          { text: ', over', field: 'interval' },
          { text: ', at', field: 'fidelity', after: 'minute resolution' },
        ],
        get_last_trade_price: [
          { text: 'Read the last trade price of token', field: 'tokenId', core: true },
        ],
        get_spread: [{ text: 'Read the bid-ask spread of token', field: 'tokenId', core: true }],
        get_tick_size: [
          { text: 'Read the minimum tick size of token', field: 'tokenId', core: true },
        ],
        get_positions: [
          { text: 'List positions held by', field: 'user', core: true },
          { text: ', in market', field: 'market' },
          { text: ', worth at least', field: 'sizeThreshold' },
        ],
        get_trades: [
          'List trades',
          { text: ', by', field: 'user' },
          { text: ', in market', field: 'market' },
          { text: ', on the', field: 'tradeSide', after: 'side' },
        ],
        get_activity: [
          { text: 'List on-chain activity for', field: 'activityUser', core: true },
          { text: ', of type', field: 'activityType' },
          { text: ', in market', field: 'activityMarket' },
        ],
        get_leaderboard: [
          'Rank top traders',
          { text: ', by', field: 'leaderboardOrderBy' },
          { text: ', in', field: 'leaderboardCategory' },
          { text: ', over', field: 'leaderboardTimePeriod' },
        ],
        get_holders: [
          { text: 'List top holders of market', field: 'holdersMarket', core: true },
          { text: ', holding at least', field: 'holdersMinBalance' },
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
        { label: 'Get Markets', id: 'get_markets' },
        { label: 'Get Market', id: 'get_market' },
        { label: 'Get Events', id: 'get_events' },
        { label: 'Get Event', id: 'get_event' },
        { label: 'Get Tags', id: 'get_tags' },
        { label: 'Search', id: 'search' },
        { label: 'Get Series', id: 'get_series' },
        { label: 'Get Series by ID', id: 'get_series_by_id' },
        { label: 'Get Orderbook', id: 'get_orderbook' },
        { label: 'Get Price', id: 'get_price' },
        { label: 'Get Midpoint', id: 'get_midpoint' },
        { label: 'Get Price History', id: 'get_price_history' },
        { label: 'Get Last Trade Price', id: 'get_last_trade_price' },
        { label: 'Get Spread', id: 'get_spread' },
        { label: 'Get Tick Size', id: 'get_tick_size' },
        { label: 'Get Positions', id: 'get_positions' },
        { label: 'Get Trades', id: 'get_trades' },
        { label: 'Get Activity', id: 'get_activity' },
        { label: 'Get Leaderboard', id: 'get_leaderboard' },
        { label: 'Get Market Holders', id: 'get_holders' },
      ],
      value: () => 'get_markets',
    },
    // Get Market fields - marketId or slug (one is required)
    {
      id: 'marketId',
      title: 'Market ID',
      type: 'short-input',
      placeholder: 'Numeric market ID (required if no slug)',
      condition: { field: 'operation', value: ['get_market'] },
    },
    {
      id: 'marketSlug',
      title: 'Market Slug',
      type: 'short-input',
      placeholder: 'Market slug (required if no ID)',
      condition: { field: 'operation', value: ['get_market'] },
    },
    // Get Event fields - eventId or slug (one is required)
    {
      id: 'eventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'Numeric event ID (required if no slug)',
      condition: { field: 'operation', value: ['get_event'] },
    },
    {
      id: 'eventSlug',
      title: 'Event Slug',
      type: 'short-input',
      placeholder: 'Event slug (required if no ID)',
      condition: { field: 'operation', value: ['get_event'] },
    },
    {
      id: 'seriesId',
      title: 'Series ID',
      type: 'short-input',
      placeholder: 'Series ID',
      required: true,
      condition: { field: 'operation', value: ['get_series_by_id'] },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Search term',
      required: true,
      condition: { field: 'operation', value: ['search'] },
    },
    {
      id: 'user',
      title: 'User Wallet Address',
      type: 'short-input',
      placeholder: 'Wallet address',
      required: true,
      condition: { field: 'operation', value: ['get_positions'] },
    },
    {
      id: 'user',
      title: 'User Wallet Address',
      type: 'short-input',
      placeholder: 'Wallet address (optional filter)',
      condition: { field: 'operation', value: ['get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'market',
      title: 'Condition ID',
      type: 'short-input',
      placeholder: 'Condition ID filter (comma-separated)',
      condition: { field: 'operation', value: ['get_positions', 'get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'positionEventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'Event ID filter (alternative to Condition ID)',
      condition: { field: 'operation', value: ['get_positions', 'get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'sizeThreshold',
      title: 'Size Threshold',
      type: 'short-input',
      placeholder: 'Minimum current size in shares (default: 0.1)',
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'redeemable',
      title: 'Redeemable',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Redeemable Only', id: 'true' },
        { label: 'Non-Redeemable Only', id: 'false' },
      ],
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'mergeable',
      title: 'Mergeable',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Mergeable Only', id: 'true' },
        { label: 'Non-Mergeable Only', id: 'false' },
      ],
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'positionSortBy',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Tokens', id: 'TOKENS' },
        { label: 'Current Value', id: 'CURRENT' },
        { label: 'Initial Value', id: 'INITIAL', hidden: true },
        { label: 'Cash P&L', id: 'CASHPNL' },
        { label: 'Realized P&L', id: 'REALIZED_PNL' },
        { label: 'Total P&L', id: 'TOTAL_PNL' },
        { label: 'Percent P&L', id: 'PERCENTPNL', hidden: true },
        { label: 'Title', id: 'TITLE', hidden: true },
        { label: 'Price', id: 'PRICE' },
        { label: 'Avg Price', id: 'AVGPRICE', hidden: true },
        { label: 'Last Activity', id: 'TIMESTAMP' },
      ],
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'positionSortDirection',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Descending', id: 'DESC' },
        { label: 'Ascending', id: 'ASC' },
      ],
      fillWhenShown: 'DESC',
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'positionTitle',
      title: 'Title Filter',
      type: 'short-input',
      placeholder: 'Search by title',
      condition: { field: 'operation', value: ['get_positions'] },
      mode: 'advanced',
    },
    {
      id: 'tradeSide',
      title: 'Trade Side',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Buy', id: 'BUY' },
        { label: 'Sell', id: 'SELL' },
      ],
      condition: { field: 'operation', value: ['get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'takerOnly',
      title: 'Taker Only',
      type: 'dropdown',
      options: [
        { label: 'Yes (default)', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      fillWhenShown: 'true',
      condition: { field: 'operation', value: ['get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'filterType',
      title: 'Filter Type',
      type: 'dropdown',
      options: [
        { label: 'None', id: '' },
        { label: 'Cash', id: 'CASH' },
        { label: 'Tokens', id: 'TOKENS' },
      ],
      condition: { field: 'operation', value: ['get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'filterAmount',
      title: 'Filter Amount',
      type: 'short-input',
      placeholder: 'Minimum amount threshold',
      condition: { field: 'operation', value: ['get_trades'] },
      mode: 'advanced',
    },
    {
      id: 'activityUser',
      title: 'User Wallet Address',
      type: 'short-input',
      placeholder: 'Wallet address (0x-prefixed)',
      required: true,
      condition: { field: 'operation', value: ['get_activity'] },
    },
    {
      id: 'activityType',
      title: 'Activity Type',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Trade', id: 'TRADE' },
        { label: 'Split', id: 'SPLIT' },
        { label: 'Merge', id: 'MERGE' },
        { label: 'Redeem', id: 'REDEEM' },
        { label: 'Reward', id: 'REWARD' },
        { label: 'Conversion', id: 'CONVERSION' },
        { label: 'Maker Rebate', id: 'MAKER_REBATE' },
        { label: 'Referral Reward', id: 'REFERRAL_REWARD' },
      ],
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activityMarket',
      title: 'Condition ID',
      type: 'short-input',
      placeholder: 'Condition ID filter (comma-separated)',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activityEventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'Event ID filter (comma-separated)',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activitySide',
      title: 'Trade Side',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Buy', id: 'BUY' },
        { label: 'Sell', id: 'SELL' },
      ],
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activitySortBy',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Timestamp', id: 'TIMESTAMP' },
        { label: 'Tokens', id: 'TOKENS', hidden: true },
        { label: 'Cash', id: 'CASH', hidden: true },
      ],
      fillWhenShown: 'TIMESTAMP',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activitySortDirection',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Descending', id: 'DESC' },
        { label: 'Ascending', id: 'ASC' },
      ],
      fillWhenShown: 'DESC',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activityStart',
      title: 'Start Timestamp',
      type: 'short-input',
      placeholder: 'Unix timestamp (seconds)',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'activityEnd',
      title: 'End Timestamp',
      type: 'short-input',
      placeholder: 'Unix timestamp (seconds)',
      condition: { field: 'operation', value: ['get_activity'] },
      mode: 'advanced',
    },
    {
      id: 'leaderboardCategory',
      title: 'Category',
      type: 'dropdown',
      options: [
        { label: 'Overall', id: 'OVERALL' },
        { label: 'Politics', id: 'POLITICS' },
        { label: 'Sports', id: 'SPORTS' },
        { label: 'Crypto', id: 'CRYPTO' },
        { label: 'Culture', id: 'CULTURE' },
        { label: 'Mentions', id: 'MENTIONS' },
        { label: 'Weather', id: 'WEATHER' },
        { label: 'Economics', id: 'ECONOMICS' },
        { label: 'Tech', id: 'TECH' },
        { label: 'Finance', id: 'FINANCE' },
      ],
      fillWhenShown: 'OVERALL',
      condition: { field: 'operation', value: ['get_leaderboard'] },
      mode: 'advanced',
    },
    {
      id: 'leaderboardTimePeriod',
      title: 'Time Period',
      type: 'dropdown',
      options: [
        { label: 'Day', id: 'DAY' },
        { label: 'Week', id: 'WEEK' },
        { label: 'Month', id: 'MONTH' },
        { label: 'All Time', id: 'ALL' },
      ],
      fillWhenShown: 'DAY',
      condition: { field: 'operation', value: ['get_leaderboard'] },
      mode: 'advanced',
    },
    {
      id: 'leaderboardOrderBy',
      title: 'Order By',
      type: 'dropdown',
      options: [
        { label: 'Profit/Loss', id: 'PNL' },
        { label: 'Volume', id: 'VOL' },
      ],
      fillWhenShown: 'PNL',
      condition: { field: 'operation', value: ['get_leaderboard'] },
      mode: 'advanced',
    },
    {
      id: 'leaderboardUser',
      title: 'User Address',
      type: 'short-input',
      placeholder: "Look up one wallet's rank",
      condition: { field: 'operation', value: ['get_leaderboard'] },
      mode: 'advanced',
    },
    {
      id: 'leaderboardUserName',
      title: 'Username',
      type: 'short-input',
      placeholder: 'No longer supported by Polymarket; use User Address',
      condition: { field: 'operation', value: ['get_leaderboard'] },
      mode: 'advanced',
    },
    {
      id: 'holdersMarket',
      title: 'Condition ID',
      type: 'short-input',
      placeholder: 'Condition ID (comma-separated)',
      required: true,
      condition: { field: 'operation', value: ['get_holders'] },
    },
    {
      id: 'holdersMinBalance',
      title: 'Min Balance',
      type: 'short-input',
      placeholder: 'Minimum balance threshold (default: 1)',
      condition: { field: 'operation', value: ['get_holders'] },
      mode: 'advanced',
    },
    {
      id: 'tokenId',
      title: 'Token ID',
      type: 'short-input',
      placeholder: 'CLOB Token ID from market',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'get_orderbook',
          'get_price',
          'get_midpoint',
          'get_price_history',
          'get_last_trade_price',
          'get_spread',
          'get_tick_size',
        ],
      },
    },
    {
      id: 'side',
      title: 'Side',
      type: 'dropdown',
      options: [
        { label: 'Buy', id: 'buy' },
        { label: 'Sell', id: 'sell' },
      ],
      condition: { field: 'operation', value: ['get_price'] },
      required: true,
    },
    {
      id: 'interval',
      title: 'Interval',
      type: 'dropdown',
      options: [
        { label: 'None (use timestamps)', id: '' },
        { label: '1 Minute', id: '1m' },
        { label: '1 Hour', id: '1h' },
        { label: '6 Hours', id: '6h' },
        { label: '1 Day', id: '1d' },
        { label: '1 Week', id: '1w' },
        { label: 'Max', id: 'max' },
      ],
      condition: { field: 'operation', value: ['get_price_history'] },
      mode: 'advanced',
    },
    {
      id: 'fidelity',
      title: 'Fidelity (minutes)',
      type: 'short-input',
      placeholder: 'Data resolution in minutes (e.g., 60)',
      condition: { field: 'operation', value: ['get_price_history'] },
      mode: 'advanced',
    },
    {
      id: 'startTs',
      title: 'Start Timestamp',
      type: 'short-input',
      placeholder: 'Unix timestamp UTC (if no interval)',
      condition: { field: 'operation', value: ['get_price_history'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a Unix timestamp (seconds since epoch) based on the user's description.
Examples:
- "yesterday" -> Unix timestamp for yesterday at 00:00:00 UTC
- "last week" -> Unix timestamp for 7 days ago at 00:00:00 UTC
- "beginning of this month" -> Unix timestamp for the 1st of the current month at 00:00:00 UTC

Return ONLY the Unix timestamp as a number - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start time (e.g., "last week", "beginning of month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endTs',
      title: 'End Timestamp',
      type: 'short-input',
      placeholder: 'Unix timestamp UTC (if no interval)',
      condition: { field: 'operation', value: ['get_price_history'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a Unix timestamp (seconds since epoch) based on the user's description.
Examples:
- "now" -> Current Unix timestamp
- "yesterday" -> Unix timestamp for yesterday at 23:59:59 UTC
- "end of last week" -> Unix timestamp for last Sunday at 23:59:59 UTC

Return ONLY the Unix timestamp as a number - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end time (e.g., "now", "end of last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'closed',
      title: 'Closed Status',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Open Only', id: 'false' },
        { label: 'Closed Only', id: 'true' },
      ],
      condition: { field: 'operation', value: ['get_markets', 'get_events'] },
      mode: 'advanced',
    },
    {
      id: 'order',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Volume', id: 'volumeNum' },
        { label: 'Liquidity', id: 'liquidityNum' },
        { label: 'Start Date', id: 'startDate' },
        { label: 'End Date', id: 'endDate' },
        { label: 'Created At', id: 'createdAt' },
        { label: 'Updated At', id: 'updatedAt' },
      ],
      condition: { field: 'operation', value: ['get_markets'] },
      mode: 'advanced',
    },
    {
      id: 'orderEvents',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Volume', id: 'volume' },
        { label: 'Liquidity', id: 'liquidity' },
        { label: 'Start Date', id: 'startDate' },
        { label: 'End Date', id: 'endDate' },
        { label: 'Created At', id: 'createdAt' },
        { label: 'Updated At', id: 'updatedAt' },
      ],
      condition: { field: 'operation', value: ['get_events'] },
      mode: 'advanced',
    },
    {
      id: 'ascending',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Descending', id: 'false' },
        { label: 'Ascending', id: 'true' },
      ],
      fillWhenShown: 'false',
      condition: { field: 'operation', value: ['get_markets', 'get_events'] },
      mode: 'advanced',
    },
    {
      id: 'tagId',
      title: 'Tag ID',
      type: 'short-input',
      placeholder: 'Filter by tag ID',
      condition: { field: 'operation', value: ['get_markets', 'get_events'] },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Number of results (max 50)',
      condition: {
        field: 'operation',
        value: [
          'get_markets',
          'get_events',
          'get_tags',
          'search',
          'get_series',
          'get_trades',
          'get_positions',
          'get_activity',
          'get_leaderboard',
          'get_holders',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Pagination offset',
      condition: {
        field: 'operation',
        value: [
          'get_markets',
          'get_events',
          'get_tags',
          'get_series',
          'get_trades',
          'get_positions',
          'get_activity',
          'get_leaderboard',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from the previous page',
      condition: {
        field: 'operation',
        value: ['get_trades', 'get_positions', 'get_activity', 'get_leaderboard', 'get_holders'],
      },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'Page number (1-indexed)',
      condition: { field: 'operation', value: ['search'] },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'polymarket_get_markets',
      'polymarket_get_market',
      'polymarket_get_events',
      'polymarket_get_event',
      'polymarket_get_tags',
      'polymarket_search',
      'polymarket_get_series',
      'polymarket_get_series_by_id',
      'polymarket_get_orderbook',
      'polymarket_get_price',
      'polymarket_get_midpoint',
      'polymarket_get_price_history',
      'polymarket_get_last_trade_price',
      'polymarket_get_spread',
      'polymarket_get_tick_size',
      'polymarket_get_positions',
      'polymarket_get_trades',
      'polymarket_get_activity',
      'polymarket_get_leaderboard',
      'polymarket_get_holders',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'get_markets':
            return 'polymarket_get_markets'
          case 'get_market':
            return 'polymarket_get_market'
          case 'get_events':
            return 'polymarket_get_events'
          case 'get_event':
            return 'polymarket_get_event'
          case 'get_tags':
            return 'polymarket_get_tags'
          case 'search':
            return 'polymarket_search'
          case 'get_series':
            return 'polymarket_get_series'
          case 'get_series_by_id':
            return 'polymarket_get_series_by_id'
          case 'get_orderbook':
            return 'polymarket_get_orderbook'
          case 'get_price':
            return 'polymarket_get_price'
          case 'get_midpoint':
            return 'polymarket_get_midpoint'
          case 'get_price_history':
            return 'polymarket_get_price_history'
          case 'get_last_trade_price':
            return 'polymarket_get_last_trade_price'
          case 'get_spread':
            return 'polymarket_get_spread'
          case 'get_tick_size':
            return 'polymarket_get_tick_size'
          case 'get_positions':
            return 'polymarket_get_positions'
          case 'get_trades':
            return 'polymarket_get_trades'
          case 'get_activity':
            return 'polymarket_get_activity'
          case 'get_leaderboard':
            return 'polymarket_get_leaderboard'
          case 'get_holders':
            return 'polymarket_get_holders'
          default:
            return 'polymarket_get_markets'
        }
      },
      params: (params, context) => {
        const {
          marketSlug,
          eventSlug,
          orderEvents,
          order,
          positionEventId,
          tradeSide,
          positionSortBy,
          positionSortDirection,
          positionTitle,
          activityUser,
          activityType,
          activityMarket,
          activityEventId,
          activitySide,
          activitySortBy,
          activitySortDirection,
          activityStart,
          activityEnd,
          leaderboardCategory,
          leaderboardTimePeriod,
          leaderboardOrderBy,
          leaderboardUser,
          leaderboardUserName,
          holdersMarket,
          holdersMinBalance,
          ...rest
        } = params
        const operation = mapperOperation(params, context)
        const cleanParams: Record<string, any> = {}

        if (operation === 'get_market' && marketSlug) {
          cleanParams.slug = marketSlug
        }

        if (operation === 'get_event' && eventSlug) {
          cleanParams.slug = eventSlug
        }

        // Map order field based on operation (markets use volumeNum/liquidityNum, events use volume/liquidity)
        if (operation === 'get_markets' && order) {
          cleanParams.order = order
        } else if (operation === 'get_events' && orderEvents) {
          cleanParams.order = orderEvents
        }

        if ((operation === 'get_positions' || operation === 'get_trades') && positionEventId) {
          cleanParams.eventId = positionEventId
        }

        if (operation === 'get_trades' && tradeSide) {
          cleanParams.side = tradeSide
        }

        if (operation === 'get_positions') {
          if (positionSortBy) cleanParams.sortBy = positionSortBy
          if (positionSortDirection) cleanParams.sortDirection = positionSortDirection
          if (positionTitle) cleanParams.title = positionTitle
        }

        if (operation === 'get_activity') {
          if (activityUser) cleanParams.user = activityUser
          if (activityType) cleanParams.type = activityType
          if (activityMarket) cleanParams.market = activityMarket
          if (activityEventId) cleanParams.eventId = activityEventId
          if (activitySide) cleanParams.side = activitySide
          if (activitySortBy) cleanParams.sortBy = activitySortBy
          if (activitySortDirection) cleanParams.sortDirection = activitySortDirection
          if (activityStart != null && activityStart !== '') cleanParams.start = activityStart
          if (activityEnd != null && activityEnd !== '') cleanParams.end = activityEnd
        }

        if (operation === 'get_leaderboard') {
          if (leaderboardCategory) cleanParams.category = leaderboardCategory
          if (leaderboardTimePeriod) cleanParams.timePeriod = leaderboardTimePeriod
          if (leaderboardOrderBy) cleanParams.orderBy = leaderboardOrderBy
          if (leaderboardUser) cleanParams.user = leaderboardUser
          if (leaderboardUserName) cleanParams.userName = leaderboardUserName
        }

        if (operation === 'get_holders') {
          if (holdersMarket) cleanParams.market = holdersMarket
          if (holdersMinBalance) cleanParams.minBalance = holdersMinBalance
        }

        if (operation === 'get_price_history') {
          if (rest.fidelity) cleanParams.fidelity = Number(rest.fidelity)
          if (rest.startTs) cleanParams.startTs = Number(rest.startTs)
          if (rest.endTs) cleanParams.endTs = Number(rest.endTs)
          rest.fidelity = undefined
          rest.startTs = undefined
          rest.endTs = undefined
        }

        // A key mapped from a block field above wins over the same-named value in `rest`.
        Object.entries(rest).forEach(([key, value]) => {
          if (key in cleanParams) return
          if (value !== undefined && value !== null && value !== '') {
            cleanParams[key] = value
          }
        })

        return cleanParams
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    marketId: { type: 'string', description: 'Market ID' },
    marketSlug: { type: 'string', description: 'Market slug' },
    eventId: { type: 'string', description: 'Event ID' },
    eventSlug: { type: 'string', description: 'Event slug' },
    seriesId: { type: 'string', description: 'Series ID' },
    query: { type: 'string', description: 'Search query' },
    user: { type: 'string', description: 'User wallet address' },
    market: { type: 'string', description: 'Condition ID filter' },
    positionEventId: { type: 'string', description: 'Event ID filter for positions/trades' },
    tokenId: { type: 'string', description: 'CLOB Token ID' },
    side: { type: 'string', description: 'Order side (buy/sell)' },
    interval: { type: 'string', description: 'Price history interval' },
    fidelity: { type: 'number', description: 'Data resolution in minutes' },
    startTs: { type: 'number', description: 'Start timestamp (Unix)' },
    endTs: { type: 'number', description: 'End timestamp (Unix)' },
    sizeThreshold: { type: 'string', description: 'Minimum position size threshold' },
    redeemable: { type: 'string', description: 'Filter by redeemable status' },
    mergeable: { type: 'string', description: 'Filter by mergeable status' },
    positionSortBy: { type: 'string', description: 'Sort positions by field' },
    positionSortDirection: { type: 'string', description: 'Sort direction (ASC/DESC)' },
    positionTitle: { type: 'string', description: 'Filter positions by title' },
    tradeSide: { type: 'string', description: 'Filter trades by side (BUY/SELL)' },
    takerOnly: { type: 'string', description: 'Filter to taker trades only' },
    filterType: { type: 'string', description: 'Trade filter type (CASH/TOKENS)' },
    filterAmount: { type: 'string', description: 'Minimum trade amount threshold' },
    closed: { type: 'string', description: 'Filter by closed status' },
    order: { type: 'string', description: 'Sort field for markets' },
    orderEvents: { type: 'string', description: 'Sort field for events' },
    ascending: { type: 'string', description: 'Sort order (true/false)' },
    tagId: { type: 'string', description: 'Filter by tag ID' },
    limit: { type: 'string', description: 'Number of results per page' },
    offset: { type: 'string', description: 'Pagination offset' },
    cursor: {
      type: 'string',
      description: 'Data API v2 pagination cursor (nextCursor from the previous page)',
    },
    page: { type: 'string', description: 'Page number for search' },
    activityUser: { type: 'string', description: 'User wallet address for activity' },
    activityType: { type: 'string', description: 'Activity type filter' },
    activityMarket: { type: 'string', description: 'Condition ID filter for activity' },
    activityEventId: { type: 'string', description: 'Event ID filter for activity' },
    activitySide: { type: 'string', description: 'Trade side filter for activity' },
    activitySortBy: { type: 'string', description: 'Sort field for activity' },
    activitySortDirection: { type: 'string', description: 'Sort direction for activity' },
    activityStart: { type: 'string', description: 'Start timestamp for activity' },
    activityEnd: { type: 'string', description: 'End timestamp for activity' },
    leaderboardCategory: { type: 'string', description: 'Leaderboard category' },
    leaderboardTimePeriod: { type: 'string', description: 'Leaderboard time period' },
    leaderboardOrderBy: { type: 'string', description: 'Leaderboard order by field' },
    leaderboardUser: { type: 'string', description: 'Filter leaderboard by user' },
    leaderboardUserName: { type: 'string', description: 'Filter leaderboard by username' },
    holdersMarket: { type: 'string', description: 'Condition ID for holders lookup' },
    holdersMinBalance: { type: 'string', description: 'Minimum balance threshold' },
  },
  outputs: {
    markets: { type: 'json', description: 'Array of market objects (get_markets)' },
    events: { type: 'json', description: 'Array of event objects (get_events)' },
    tags: { type: 'json', description: 'Array of tag objects (get_tags)' },
    series: {
      type: 'json',
      description: 'Array or single series object (get_series, get_series_by_id)',
    },
    positions: { type: 'json', description: 'Array of position objects (get_positions)' },
    trades: { type: 'json', description: 'Array of trade objects (get_trades)' },
    market: { type: 'json', description: 'Single market object (get_market)' },
    event: { type: 'json', description: 'Single event object (get_event)' },
    results: {
      type: 'json',
      description: 'Search results with events, tags, profiles (search)',
    },
    orderbook: {
      type: 'json',
      description: 'Order book with bids and asks (get_orderbook)',
    },
    price: { type: 'string', description: 'Market price (get_price, get_last_trade_price)' },
    side: { type: 'string', description: 'Last trade side - BUY or SELL (get_last_trade_price)' },
    midpoint: { type: 'string', description: 'Midpoint price (get_midpoint)' },
    history: { type: 'json', description: 'Price history entries (get_price_history)' },
    spread: { type: 'json', description: 'Spread value object (get_spread)' },
    tickSize: { type: 'string', description: 'Minimum tick size (get_tick_size)' },
    activity: { type: 'json', description: 'Array of user activity entries (get_activity)' },
    leaderboard: { type: 'json', description: 'Array of leaderboard entries (get_leaderboard)' },
    holders: { type: 'json', description: 'Array of market holder groups (get_holders)' },
    nextCursor: {
      type: 'string',
      description:
        'Cursor for the next page (get_trades, get_positions, get_activity, get_leaderboard, get_holders)',
    },
    hasMore: {
      type: 'boolean',
      description:
        'Whether another page exists (get_trades, get_positions, get_activity, get_leaderboard, get_holders)',
    },
  },
}

export const PolymarketBlockMeta = {
  tags: ['prediction-markets', 'data-analytics'],
  url: 'https://polymarket.com',
  templates: [
    {
      icon: PolymarketIcon,
      title: 'Polymarket position monitor',
      prompt:
        'Create a scheduled workflow that fetches Polymarket prices for tracked markets, computes price changes vs entry, writes the portfolio to a table, and pings Slack when any position swings beyond a threshold.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket research digest',
      prompt:
        'Build a scheduled weekly workflow that pulls top-volume Polymarket markets, summarizes the implied odds and recent moves, and writes a markdown research file for the trading group.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'operations',
      tags: ['finance', 'research'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket price-move alerter',
      prompt:
        'Build a scheduled workflow that polls Polymarket prices for tracked markets, detects sharp moves since the last run, and writes the price reactions to a research table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['research', 'analysis'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket + Similarweb event volume tracker',
      prompt:
        'Create a workflow that overlays Polymarket market activity with Similarweb traffic for the involved entities, identifies volume-driving news, and writes the analysis.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'research'],
      alsoIntegrations: ['similarweb'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket large-order tracker',
      prompt:
        'Build a scheduled workflow that pulls Polymarket order book activity, identifies unusually large orders on tracked markets, and pings Slack on whale activity.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket position digest',
      prompt:
        'Create a scheduled daily workflow that summarizes Polymarket holdings, PnL per market, and notable movements, and emails the report to the trading team.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'reporting'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: PolymarketIcon,
      title: 'Polymarket arbitrage scanner',
      prompt:
        'Build a scheduled workflow that fetches prices for related Polymarket markets, detects when complementary outcomes sum away from fair value, writes the mispriced pairs to a table, and pings Slack with the implied edge for each opportunity.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'analysis', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'find-market-odds',
      description:
        'Look up a Polymarket market and report the current implied odds and price for each outcome.',
      content:
        '# Find Market Odds\n\nGet the live implied probability for a question.\n\n## Steps\n1. Use Search or Get Markets to locate the market, or Get Market with a known market ID or slug.\n2. Read the outcome token IDs from the market, then use Get Price or Get Midpoint per token to get the current price.\n3. Treat the price (0 to 1) as the implied probability of that outcome.\n\n## Output\nFor the market, list each outcome with its current price as a percentage probability, plus the market volume and whether it is still open.',
    },
    {
      name: 'list-top-markets',
      description:
        'List the highest-volume or most-liquid Polymarket markets, optionally filtered by category tag.',
      content:
        '# List Top Markets\n\nSurface the markets attracting the most attention.\n\n## Steps\n1. Use Get Markets (or Get Events) sorted by Volume or Liquidity in descending order.\n2. Optionally filter by a Tag ID for a category and set Closed Status to open only.\n3. Set a Limit and use the offset to page through results.\n\n## Output\nA ranked list of markets with title, volume, liquidity, and current implied odds for the leading outcome.',
    },
    {
      name: 'track-price-history',
      description:
        'Pull Polymarket price history for an outcome token over an interval and summarize the trend.',
      content:
        '# Track Price History\n\nSee how an outcome moved over time.\n\n## Steps\n1. Identify the outcome token ID from the market.\n2. Use Get Price History with that Token ID and either a preset Interval (1h, 6h, 1d, 1w, max) or a Start and End timestamp with a Fidelity in minutes.\n3. Compare the latest price against the start of the window to compute the move.\n\n## Output\nThe price at the start and end of the window, the net change, and a one-line read on the trend (rising, falling, or flat).',
    },
    {
      name: 'analyze-wallet-positions',
      description:
        "Fetch a Polymarket wallet's open positions and summarize value and profit and loss.",
      content:
        '# Analyze Wallet Positions\n\nReview what a trader holds and how it is performing.\n\n## Steps\n1. Use Get Positions with the User Wallet Address, optionally sorted by Cash P&L or Current Value.\n2. Filter with a Size Threshold or by redeemable status to focus on meaningful holdings.\n3. Optionally use Get Activity for the same wallet to see recent trades and redemptions.\n\n## Output\nA summary of the wallet positions: total current value, aggregate profit and loss, and the largest winners and losers by market.',
    },
  ],
} as const satisfies BlockMeta
