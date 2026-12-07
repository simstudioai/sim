import { OhSpottedIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

export const OhSpottedBlock: BlockConfig = {
  type: 'ohspotted',
  name: 'OhSpotted',
  description: 'Company and hiring signals from LinkedIn company pages and job posts',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Follow public LinkedIn company pages and job posts and read what changed on them each day: hiring started or stopped, jobs opened, closed or changed, team size, follower jumps, new taglines, descriptions and posts. Use it for B2B prospecting and for account and competitor monitoring: follow or stop following a page, list the pages you follow, read the signals of one page or of the whole list, pause or mute a page and mark signals as seen.',
  docsLink: 'https://docs.sim.ai/integrations/ohspotted',
  category: 'tools',
  integrationType: IntegrationType.Sales,
  bgColor: '#ff2e88',
  icon: OhSpottedIcon,
  canvasPresentation: {
    defaultTitle: 'OhSpotted',
    sentences: {
      byOperation: {
        follow_page: [{ text: 'Follow', field: 'url', core: true }],
        list_pages: [
          'List followed pages',
          { text: ', of kind', field: 'kind' },
          { text: ', matching', field: 'url' },
        ],
        get_page: [{ text: 'Get followed page', field: 'pageId', core: true }],
        update_page: [{ text: 'Update followed page', field: 'pageId', core: true }],
        unfollow_page: [{ text: 'Stop following', field: 'pageId', core: true }],
        get_page_signals: [{ text: 'Read signals of followed page', field: 'pageId', core: true }],
        list_signals: ['Read latest signals', { text: ', up to', field: 'limit' }],
        mark_signals_seen: ['Mark every signal as seen'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Follow Page', id: 'follow_page' },
        { label: 'List Followed Pages', id: 'list_pages' },
        { label: 'Get Followed Page', id: 'get_page' },
        { label: 'Update Followed Page', id: 'update_page' },
        { label: 'Stop Following', id: 'unfollow_page' },
        { label: 'Get Page Signals', id: 'get_page_signals' },
        { label: 'List Signals', id: 'list_signals' },
        { label: 'Mark Signals Seen', id: 'mark_signals_seen' },
      ],
      value: () => 'list_signals',
    },
    {
      id: 'url',
      title: 'LinkedIn Address',
      type: 'short-input',
      placeholder: 'linkedin.com/company/... or linkedin.com/jobs/view/...',
      condition: { field: 'operation', value: ['follow_page', 'list_pages'] },
      required: { field: 'operation', value: 'follow_page' },
    },
    {
      id: 'pageId',
      title: 'Page ID',
      type: 'short-input',
      placeholder: 'Id returned when the page was followed',
      condition: {
        field: 'operation',
        value: ['get_page', 'update_page', 'unfollow_page', 'get_page_signals'],
      },
      required: {
        field: 'operation',
        value: ['get_page', 'update_page', 'unfollow_page', 'get_page_signals'],
      },
    },
    {
      id: 'kind',
      title: 'Kind',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Company Pages', id: 'company' },
        { label: 'Job Posts', id: 'job' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'list_pages' },
    },
    {
      id: 'paused',
      title: 'Pause Daily Read',
      type: 'dropdown',
      options: [
        { label: 'Leave As Is', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_page' },
    },
    {
      id: 'muted',
      title: 'Mute in Daily Email',
      type: 'dropdown',
      options: [
        { label: 'Leave As Is', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_page' },
    },
    {
      id: 'seen',
      title: 'Mark Signals as Seen',
      type: 'switch',
      condition: { field: 'operation', value: 'update_page' },
    },
    {
      id: 'unread',
      title: 'Unread Only',
      type: 'switch',
      condition: { field: 'operation', value: ['get_page_signals', 'list_signals'] },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Defaults to 50',
      condition: {
        field: 'operation',
        value: ['get_page_signals', 'list_signals', 'list_pages'],
      },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'Defaults to 1',
      condition: { field: 'operation', value: 'list_pages' },
      mode: 'advanced',
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your OhSpotted API key',
      password: true,
      required: true,
    },
  ],
  tools: {
    access: [
      'ohspotted_follow_page',
      'ohspotted_list_pages',
      'ohspotted_get_page',
      'ohspotted_update_page',
      'ohspotted_unfollow_page',
      'ohspotted_get_page_signals',
      'ohspotted_list_signals',
      'ohspotted_mark_signals_seen',
    ],
    config: {
      tool: (params) => `ohspotted_${params.operation}`,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const result: Record<string, unknown> = {}
        if (
          operation === 'get_page_signals' ||
          operation === 'list_signals' ||
          operation === 'list_pages'
        ) {
          result.limit = parseOptionalNumberInput(params.limit, 'Limit', {
            integer: true,
            min: 1,
            max: 100,
          })
        }
        if (operation === 'list_pages') {
          result.page = parseOptionalNumberInput(params.page, 'Page', { integer: true, min: 1 })
        }
        if (operation === 'get_page_signals' || operation === 'list_signals') {
          result.unread = parseOptionalBooleanInput(params.unread)
        }
        if (operation === 'update_page') {
          result.paused = parseOptionalBooleanInput(params.paused)
          result.muted = parseOptionalBooleanInput(params.muted)
          result.seen = parseOptionalBooleanInput(params.seen)
        }
        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    url: {
      type: 'string',
      description:
        'LinkedIn address of a company page (linkedin.com/company/...) or job post (linkedin.com/jobs/view/...)',
    },
    pageId: { type: 'string', description: 'Id of the followed page, returned when it was added' },
    kind: { type: 'string', description: 'Only this kind of page: company or job' },
    paused: {
      type: 'boolean',
      description:
        'true stops the daily read (and its cost); false resumes it, which needs the credits of one read',
    },
    muted: {
      type: 'boolean',
      description: 'true leaves the page out of the daily email; it is still read',
    },
    seen: {
      type: 'boolean',
      description: 'true marks every signal found on the page so far as seen',
    },
    unread: {
      type: 'boolean',
      description: 'true for the signals not seen yet only (defaults to false)',
    },
    limit: { type: 'number', description: 'Results returned (defaults to 50, at most 100)' },
    page: { type: 'number', description: 'Page of results (defaults to 1)' },
    apiKey: { type: 'string', description: 'OhSpotted API key' },
  },
  outputs: {
    pages: { type: 'json', description: 'Followed pages on this page of results' },
    total: { type: 'number', description: 'Pages on the list (of that kind)' },
    page: { type: 'number', description: 'Page of results returned' },
    pageId: { type: 'string', description: 'Id of the followed page' },
    kind: { type: 'string', description: 'Kind of page: company or job' },
    url: { type: 'string', description: "The page's LinkedIn address" },
    name: {
      type: 'string',
      description: 'Company or job name, from the latest read; null before it',
    },
    headline: {
      type: 'string',
      description: "The company's tagline, or the company of a job post",
    },
    status: { type: 'string', description: 'active or paused' },
    pauseReason: {
      type: 'string',
      description:
        'Why a paused page is paused: user (you), credits (no credits left), plan (beyond the plan) or admin',
    },
    muted: { type: 'boolean', description: 'Left out of the daily email' },
    waitingFirstRead: { type: 'boolean', description: "The first read isn't done yet" },
    unavailable: { type: 'boolean', description: "The page can't be read any more" },
    unreadSignals: { type: 'number', description: 'Signals found since the account last looked' },
    latestSignal: { type: 'json', description: 'The latest signal found on the page, if any' },
    lastReadAt: { type: 'string', description: 'When the page was last read' },
    addedAt: { type: 'string', description: 'When it was added to the list' },
    deleted: { type: 'boolean', description: 'Whether the page was removed' },
    signals: { type: 'json', description: 'Signals found, newest first' },
    unreadTotal: { type: 'number', description: 'Unread signals left' },
    seen: { type: 'boolean', description: 'Whether every signal is now seen' },
  },
}

export const OhSpottedBlockMeta = {
  tags: ['sales-engagement', 'monitoring', 'enrichment'],
  url: 'https://www.ohspotted.com',
  templates: [
    {
      icon: OhSpottedIcon,
      title: 'Hiring signals for target accounts',
      prompt:
        'Build a scheduled workflow that reads my unread OhSpotted signals every morning, keeps the hiring signals (hiring started, jobs opened) on the company pages I follow, and posts them to Slack with a link to each page.',
      modules: ['scheduled', 'workflows'],
      category: 'sales',
      tags: ['prospecting', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: OhSpottedIcon,
      title: 'Competitor change digest',
      prompt:
        'Create a weekly workflow that reads the OhSpotted signals of the competitor company pages I follow, has an agent summarize what changed (team size, open jobs, new posts, new tagline) and emails me the digest.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['research', 'monitoring'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: OhSpottedIcon,
      title: 'Account list sync',
      prompt:
        'Build a workflow that takes the LinkedIn company page addresses from a table of target accounts, follows each one with OhSpotted, and writes back the page id and state.',
      modules: ['tables', 'workflows'],
      category: 'sales',
      tags: ['prospecting', 'automation'],
    },
    {
      icon: OhSpottedIcon,
      title: 'Closed job post log',
      prompt:
        'Create a scheduled workflow that reads the OhSpotted signals of the job posts I follow and logs every job that closed or changed status to a table.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'hiring'],
    },
  ],
  skills: [
    {
      name: 'triage-company-signals',
      description:
        'Turn the unread OhSpotted signals of followed company pages into a short list of accounts worth contacting.',
      content:
        '# Triage Company Signals\n\nFind the accounts that moved.\n\n## Steps\n1. Run the list signals operation with unread only.\n2. Keep the signals of importance 2 or 3, and group them by page.\n3. Put hiring signals (hiring started, jobs opened) and team size changes first.\n\n## Output\nReturn one line per company: its name, what changed, the before and after values when there are some, and the link to see it on LinkedIn.',
    },
    {
      name: 'follow-target-accounts',
      description:
        'Add a list of LinkedIn company pages to OhSpotted and confirm what is followed.',
      content:
        '# Follow Target Accounts\n\nFollow the companies on an account list.\n\n## Steps\n1. For each company page address, run the list followed pages operation with that address to skip pages already followed.\n2. Run the follow page operation for the others.\n3. Run the list followed pages operation with the company kind to confirm the list.\n\n## Output\nReturn the pages added, those already followed, and any address that was refused.',
    },
  ],
} as const satisfies BlockMeta
