/**
 * @vitest-environment jsdom
 *
 * Opening a deployed trigger reads its webhook into the draft's values, which any save of the
 * whole canvas stores and the next deploy builds the webhook from. The answer comes from the real
 * presenter, so what it leaves out is also left out here.
 */
import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
/** Change detection reads declared defaults, which the globally mocked registry has none of. */
vi.unmock('@/blocks/registry')
vi.mock('@/blocks/registry-maps', async () => {
  const { partialBlockRegistry } = await import('@sim/testing/mocks/block-registry.mock')
  return partialBlockRegistry(
    await import('@/blocks/blocks/generic_webhook'),
    await import('@/blocks/blocks/quickbooks')
  )
})

import { listWebhooksByBlockContract } from '@/lib/api/contracts/webhooks'
import { buildProviderConfig } from '@/lib/webhooks/deploy'
import { presentWebhook } from '@/lib/webhooks/presenter'
import { hasWebhookConfigChanged } from '@/lib/webhooks/provider-subscriptions'
import { hasWorkflowChanged } from '@/lib/workflows/comparison/compare'
import { WorkflowScopeProvider } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { invalidateDeploymentQueries } from '@/hooks/queries/deployments'
import { useWebhookManagement } from '@/hooks/use-webhook-management'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { BlockState, WorkflowState } from '@/stores/workflows/workflow/types'
import { getTrigger } from '@/triggers'

const WORKFLOW_ID = 'workflow-1'
const BLOCK_ID = 'block-1'

let root: Root
let queryClient: QueryClient

function draftBlock(type: string, values: Record<string, unknown>): BlockState {
  return {
    id: BLOCK_ID,
    type,
    name: type,
    position: { x: 0, y: 0 },
    enabled: true,
    triggerMode: true,
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
    ),
  } as BlockState
}

type DeployedRow = {
  provider: string
  path: string | null
  providerConfig: Record<string, unknown>
}

const QUICKBOOKS_URL = {
  providerPath: 'quickbooks',
  routingKeySubBlockId: 'quickBooksWebhookAppKey',
}

/** Answers the editor's webhook read with `row` presented as the server presents it, or with none. */
function deployedWebhook(row: DeployedRow | null) {
  const webhooks = row
    ? [
        {
          webhook: presentWebhook({
            id: 'webhook-1',
            blockId: BLOCK_ID,
            isActive: true,
            ...row,
          } as never),
        },
      ]
    : []
  apiClientRequestMockFns.mockRequestJson.mockImplementation(async () =>
    listWebhooksByBlockContract.response.schema.parse({ webhooks })
  )
}

/** Opens the panel of `block` and returns what it shows and the draft any save would store. */
async function openPanel(
  block: BlockState,
  providerWebhookUrl?: { providerPath: string; routingKeySubBlockId: string }
) {
  const blocks = { [BLOCK_ID]: block }
  useWorkflowRegistry.setState({ activeWorkflowId: WORKFLOW_ID })
  useWorkflowStore.setState({ blocks })
  useSubBlockStore.getState().initializeFromWorkflow(WORKFLOW_ID, blocks)

  const panel: { shown?: ReturnType<typeof useWebhookManagement> } = {}
  function Panel() {
    panel.shown = useWebhookManagement({
      blockId: BLOCK_ID,
      useWebhookUrl: !providerWebhookUrl,
      providerWebhookUrl,
    })
    return null
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <WorkflowScopeProvider workspaceId='workspace-1' workflowId={WORKFLOW_ID}>
          <Panel />
        </WorkflowScopeProvider>
      </QueryClientProvider>
    )
  })
  await vi.waitFor(() => expect(panel.shown?.isLoading).toBe(false))
  return { panel, draft: () => mergeSubblockState(blocks, WORKFLOW_ID)[BLOCK_ID] }
}

/** The webhook config the next deploy of `draft` registers. */
function nextConfig(draft: BlockState, triggerId: string) {
  return buildProviderConfig(draft, triggerId, getTrigger(triggerId)).providerConfig
}

const stateWith = (block: BlockState) =>
  ({ blocks: { [BLOCK_ID]: block }, edges: [], loops: {}, parallels: {} }) as WorkflowState

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  root = createRoot(document.createElement('div'))
  queryClient = new QueryClient()
})

afterEach(async () => {
  await act(async () => root.unmount())
})

describe('opening a deployed trigger', () => {
  it.each([
    ['generic_webhook', 'generic', { allowedIps: ['10.1.1.1'] }],
    ['google_forms_webhook', 'google_forms', { formId: 'form-1' }],
  ])('keeps a %s setting no field shows', async (triggerId, provider, kept) => {
    deployedWebhook({ provider, path: 'hook', providerConfig: { triggerId, ...kept } })
    const { draft } = await openPanel(draftBlock(triggerId, { triggerConfig: kept }))
    expect(nextConfig(draft(), triggerId)).toMatchObject(kept)
  })

  it('leaves a polled Gmail trigger in place when it is opened and redeployed unchanged', async () => {
    const settings = { labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE' }
    const stored = {
      ...nextConfig(draftBlock('gmail_poller', settings), 'gmail_poller'),
      userId: 'user-1',
      includeRawEmail: false,
      maxEmailsPerPoll: 25,
      pollingInterval: 5,
      historyId: '100',
      lastCheckedTimestamp: '2026-12-21T09:00:00.000Z',
      setupCompleted: true,
    }
    deployedWebhook({ provider: 'gmail', path: null, providerConfig: stored })
    const { draft } = await openPanel(draftBlock('gmail_poller', settings))
    expect(hasWebhookConfigChanged(stored, nextConfig(draft(), 'gmail_poller'))).toBe(false)
  })

  it('shows an older Airtable full-record setting on the switch, so turning it off takes effect', async () => {
    deployedWebhook({
      provider: 'airtable',
      path: 'hook',
      providerConfig: { triggerId: 'airtable_webhook', includeCellValuesInFieldIds: 'all' },
    })
    const { draft } = await openPanel(draftBlock('airtable_webhook', {}))
    expect(nextConfig(draft(), 'airtable_webhook')).toMatchObject({ includeCellValues: true })

    useSubBlockStore.getState().setValue(BLOCK_ID, 'includeCellValues', false)
    const turnedOff = nextConfig(draft(), 'airtable_webhook')
    expect(turnedOff).toMatchObject({ includeCellValues: false })
    expect(turnedOff).not.toHaveProperty('includeCellValuesInFieldIds')
  })

  it('keeps the settings of a webhook saved without its trigger', async () => {
    const settings = { secretHeaderName: 'X-Key', exposeRequestHeaders: true }
    deployedWebhook({ provider: 'generic', path: 'hook', providerConfig: settings })
    const { draft } = await openPanel(draftBlock('generic_webhook', {}))
    expect(nextConfig(draft(), 'generic_webhook')).toMatchObject(settings)
  })

  it.each([null, 'earlier-app-key'])(
    'shows the deployed QuickBooks URL and leaves the draft unchanged when it holds %s',
    async (savedKey) => {
      deployedWebhook(quickBooksRow('deployed-app-key'))
      const { panel, draft } = await openPanel(quickBooksBlock(savedKey), QUICKBOOKS_URL)
      expect(panel.shown?.webhookUrl).toMatch(/\/api\/webhooks\/quickbooks\/deployed-app-key$/)
      expect(JSON.stringify(draft())).not.toContain('deployed-app-key')
      expect(hasWorkflowChanged(stateWith(draft()), stateWith(quickBooksBlock(null)))).toBe(false)
    }
  )

  it.each([
    ['a first deploy', null],
    ['a redeploy onto another app', quickBooksRow('earlier-app-key')],
  ])('shows the QuickBooks URL of %s as soon as it finishes', async (_name, before) => {
    deployedWebhook(before)
    const { panel } = await openPanel(quickBooksBlock(null), QUICKBOOKS_URL)
    deployedWebhook(quickBooksRow('deployed-app-key'))
    await act(() => invalidateDeploymentQueries(queryClient, WORKFLOW_ID))
    await vi.waitFor(() =>
      expect(panel.shown?.webhookUrl).toMatch(/\/api\/webhooks\/quickbooks\/deployed-app-key$/)
    )
  })
})

const QUICKBOOKS_TRIGGER = 'quickbooks_bill_events'

function quickBooksBlock(savedKey: string | null) {
  return draftBlock('quickbooks', {
    selectedTriggerId: QUICKBOOKS_TRIGGER,
    quickBooksWebhookAppKey: savedKey,
    eventTypes_quickbooks_bill_events: ['created'],
  })
}

function quickBooksRow(appKey: string): DeployedRow {
  return {
    provider: 'quickbooks',
    path: null,
    providerConfig: {
      triggerId: QUICKBOOKS_TRIGGER,
      credentialId: 'credential-1',
      quickBooksWebhookAppKey: appKey,
      eventTypes_quickbooks_bill_events: ['created'],
    },
  }
}
