import { describe, expect, it } from 'vitest'
import { selectRelevantToolkitIds, type ToolSelectionCandidate } from '@/providers/tool-selection'

const warehouse = Array.from({ length: 24 }, (_, index) => ({
  id: `warehouse_inventory_${index}`,
  description: 'Count available products in a warehouse inventory.',
  group: { id: 'warehouse', name: 'Warehouse' },
}))

const candidates: ToolSelectionCandidate[] = [
  ...warehouse,
  {
    id: 'alias_send_email',
    name: 'send_email',
    description: 'Send an email with an optional attachment.',
    group: { id: 'gmail-account', name: 'Gmail' },
  },
  {
    id: 'alias_slack_post_message',
    name: 'post_message',
    description: 'Post a message to a Slack channel.',
    group: { id: 'slack-account', name: 'Slack' },
  },
  {
    id: 'alias_slack_read_channels',
    name: 'read_channels',
    description: 'Find conversation destinations.',
    group: { id: 'slack-account', name: 'Slack' },
  },
]

describe('selectRelevantToolkitIds', () => {
  it('recognizes a toolkit name even when its member operations do not contain the name', () => {
    expect(selectRelevantToolkitIds('Use Slack', candidates)).toEqual(new Set(['slack-account']))
  })

  it('retains independent intents expressed through toolkit names and regular word variants', () => {
    expect(
      selectRelevantToolkitIds(
        'Use postMessage in Slack, then sending emails with attachments.',
        candidates
      )
    ).toEqual(new Set(['slack-account', 'gmail-account']))
  })

  it.each([
    ['Use Slack and delete_customer', undefined],
    ['Use Slack and delete the customer', undefined],
    ['Use Slack and delete customers', undefined],
    ['Use Slack then consider delete_customer', 'Use Slack'],
  ])(
    'retains an independently named operation despite overlaps in the named toolkit (%s)',
    (query, primary) => {
      const catalog = [
        ...candidates,
        {
          id: 'get_customer',
          description: 'Find a customer.',
          group: { id: 'slack-account', name: 'Slack' },
        },
        {
          id: 'delete_order',
          description: 'Delete an order.',
          group: { id: 'slack-account', name: 'Slack' },
        },
        {
          id: 'delete_customer',
          description: 'Delete a customer.',
          group: { id: 'crm-account', name: 'CRM' },
        },
      ]

      expect(selectRelevantToolkitIds(query, catalog, primary)).toEqual(
        new Set(['slack-account', 'crm-account'])
      )
      expect(
        selectRelevantToolkitIds('Use Slack to delete an order for the customer', catalog)
      ).toEqual(new Set(['slack-account']))
    }
  )

  it('does not expand a named toolkit from a weak secondary word', () => {
    const catalog = [
      ...candidates,
      {
        id: 'custom_fetch',
        description: 'Retrieve the current forecast.',
        group: { id: 'weather', name: 'Weather' },
      },
    ]

    expect(selectRelevantToolkitIds('Post on Slack with the forecast', catalog)).toEqual(
      new Set(['slack-account'])
    )
  })

  it('does not expand a confidently named task from generic system phrases', () => {
    const catalog = [
      ...candidates,
      {
        id: 'complete_task',
        description: 'Complete a user task.',
        group: { id: 'tasks', name: 'Tasks' },
      },
      {
        id: 'report_outcome',
        description: 'Report the actual outcome.',
        group: { id: 'reports', name: 'Reports' },
      },
    ]

    expect(
      selectRelevantToolkitIds(
        'Use Slack\nComplete the user task and report the actual outcome.',
        catalog,
        'Use Slack'
      )
    ).toEqual(new Set(['slack-account']))
  })

  it('does not let repeated matches across a large toolkit outweigh the named toolkit', () => {
    const catalog = [
      ...candidates,
      ...Array.from({ length: 120 }, (_, index) => ({
        id: `support_ticket_${index}`,
        description: 'Post a message to a Slack channel.',
        group: { id: 'support', name: 'Support' },
      })),
    ]

    expect(selectRelevantToolkitIds('Post a message on Slack', catalog)).toEqual(
      new Set(['slack-account'])
    )
  })

  it('keeps separately bound instances when the task does not distinguish their shared name', () => {
    const catalog = [
      ...candidates,
      {
        id: 'other_slack_post_message',
        name: 'post_message',
        description: 'Post a message to a Slack channel.',
        group: { id: 'other-slack-account', name: 'Slack' },
      },
      {
        id: 'other_slack_list_channels',
        description: 'List channels.',
        group: { id: 'other-slack-account', name: 'Slack' },
      },
    ]

    expect(selectRelevantToolkitIds('Use Slack', catalog)).toEqual(
      new Set(['other-slack-account', 'slack-account'])
    )
  })

  it('keeps all toolkits when confidence depends on later context', () => {
    const catalog = [
      ...candidates,
      {
        id: 'archive_legacy_campaign_send_email_receipts',
        description: 'Archive legacy campaign delivery receipts.',
        group: { id: 'archive', name: 'Archive' },
      },
    ]
    const primary = 'Find my clinic'
    expect(
      selectRelevantToolkitIds(`${primary}\nConsider sendEmail`, catalog, primary)
    ).toBeUndefined()
  })

  it.each([
    `postMessage ${'x'.repeat(8192)}`,
    `postMessage ${Array.from({ length: 129 }, (_, index) => `term${index}`).join(' ')}`,
  ])('keeps the catalog when the primary task exceeds a ranking budget', (primary) => {
    expect(selectRelevantToolkitIds('postMessage', candidates, primary)).toBeUndefined()
  })

  it.each(['', 'Please use a tool for me', 'Determine astronomical eclipses'])(
    'keeps the complete catalog without meaningful lexical evidence for %j',
    (query) => {
      expect(selectRelevantToolkitIds(query, candidates)).toBeUndefined()
    }
  )

  it('keeps the catalog when a single operation name match is incidental to the task', () => {
    const catalog = [
      ...candidates,
      {
        id: 'find_facility',
        description: 'Search nearby health facilities.',
        group: { id: 'maps', name: 'Maps' },
      },
      {
        id: 'clinic_calendar',
        description: 'View clinic appointment availability.',
        group: { id: 'calendar', name: 'Calendar' },
      },
    ]

    expect(selectRelevantToolkitIds('Locate the nearest clinic', catalog)).toBeUndefined()
  })

  it('avoids filtering an already small callable catalog', () => {
    expect(selectRelevantToolkitIds('Use Slack', candidates.slice(-3))).toBeUndefined()
  })

  it('keeps the complete catalog when all configured tools share a binding', () => {
    expect(selectRelevantToolkitIds('Inventory products', warehouse)).toBeUndefined()
  })

  it('keeps the catalog when a metadata budget would hide one group member from ranking', () => {
    const catalog = [
      ...candidates,
      {
        id: 'custom_fetch',
        description: `${'a '.repeat(4096)}post_message`,
        group: { id: 'custom', name: 'Custom' },
      },
    ]

    expect(selectRelevantToolkitIds('postMessage', catalog)).toBeUndefined()
  })

  it('keeps the catalog when trusted group names disagree for a binding', () => {
    const catalog = [
      ...candidates,
      {
        id: 'different_alias',
        description: 'Read a customer record.',
        group: { id: 'slack-account', name: 'CRM' },
      },
    ]

    expect(selectRelevantToolkitIds('Use Slack', catalog)).toBeUndefined()
  })

  it('uses stable ranking when equivalent group members arrive in another order', () => {
    const catalog = [
      ...candidates,
      {
        id: 'z_weather_forecast',
        name: 'weather_forecast',
        description: 'Get a weather forecast.',
        group: { id: 'z-weather', name: 'Weather' },
      },
      {
        id: 'a_weather_forecast',
        name: 'weather_forecast',
        description: 'Get a weather forecast.',
        group: { id: 'a-weather', name: 'Weather' },
      },
    ]

    const selection = selectRelevantToolkitIds('Weather forecast', catalog)
    expect([...(selection ?? [])]).toEqual(['a-weather', 'z-weather'])
    expect(selectRelevantToolkitIds('Weather forecast', [...catalog].reverse())).toEqual(selection)
  })
})
