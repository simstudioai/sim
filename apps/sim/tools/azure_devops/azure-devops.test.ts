import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAzureDevOpsEventMatch } from '@/triggers/azure_devops/utils'
import type { ToolConfig } from '../types'
import { createWorkItemTool } from './create_work_item'
import { getBuildTimelineTool } from './get_build_timeline'
import { getWorkItemTool } from './get_work_item'
import { getWorkItemsBatchTool } from './get_work_items_batch'
import { queryWorkItemsTool } from './query_work_items'
import type {
  CreateWorkItemParams,
  GetWorkItemsBatchParams,
  QueryWorkItemsParams,
  UpdateWorkItemParams,
} from './types'
import { updateWorkItemTool } from './update_work_item'

const baseParams = {
  organization: 'contoso',
  project: 'Fabrikam',
  accessToken: 'pat-token',
}

function buildUrl<P, R>(tool: ToolConfig<P, R>, params: P): string {
  return typeof tool.request.url === 'function' ? tool.request.url(params) : tool.request.url
}

function buildBody<P, R>(tool: ToolConfig<P, R>, params: P): unknown {
  return tool.request.body?.(params)
}

function responseJson(body: unknown): Response {
  return new Response(JSON.stringify(body))
}

const rawWorkItem = {
  id: 101,
  url: 'https://dev.azure.com/contoso/Fabrikam/_apis/wit/workItems/101',
  fields: {
    'System.Title': 'SimIntegrationTest Issue',
    'System.State': 'Doing',
    'System.WorkItemType': 'Issue',
    'System.AssignedTo': { displayName: 'Ada Lovelace' },
    'System.AreaPath': 'Fabrikam\\Platform',
  },
}

describe('Azure DevOps request builders', () => {
  it('emits Epic-only scheduling patch ops on create', () => {
    const epicParams = {
      ...baseParams,
      workItemType: 'Epic',
      title: 'Q3 platform epic',
      startDate: '2026-06-01T00:00:00Z',
      targetDate: '2026-09-30T00:00:00Z',
    } satisfies CreateWorkItemParams

    const body = buildBody(createWorkItemTool, epicParams)
    expect(body).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Scheduling.StartDate',
      value: '2026-06-01T00:00:00Z',
    })
    expect(body).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Scheduling.TargetDate',
      value: '2026-09-30T00:00:00Z',
    })
  })

  it('emits Task-only activity/work patch ops on create', () => {
    const taskParams = {
      ...baseParams,
      workItemType: 'Task',
      title: 'Wire up retries',
      activity: 'Development',
      remainingWork: 4,
      completedWork: 1,
    } satisfies CreateWorkItemParams

    const body = buildBody(createWorkItemTool, taskParams)
    expect(body).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Activity',
      value: 'Development',
    })
    expect(body).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Scheduling.RemainingWork',
      value: 4,
    })
    expect(body).toContainEqual({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Scheduling.CompletedWork',
      value: 1,
    })
  })

  it('emits per-type replace ops on update when fields are provided', () => {
    const updateAll = {
      ...baseParams,
      workItemId: 101,
      startDate: '2026-06-01T00:00:00Z',
      activity: 'Testing',
      remainingWork: 2,
    } satisfies UpdateWorkItemParams

    const body = buildBody(updateWorkItemTool, updateAll)
    expect(body).toContainEqual({
      op: 'replace',
      path: '/fields/Microsoft.VSTS.Scheduling.StartDate',
      value: '2026-06-01T00:00:00Z',
    })
    expect(body).toContainEqual({
      op: 'replace',
      path: '/fields/Microsoft.VSTS.Common.Activity',
      value: 'Testing',
    })
    expect(body).toContainEqual({
      op: 'replace',
      path: '/fields/Microsoft.VSTS.Scheduling.RemainingWork',
      value: 2,
    })
  })
})

describe('Azure DevOps response transforms', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('hydrates WIQL query results in chunks of 200 IDs', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(responseJson({ value: [rawWorkItem] })))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const workItems = Array.from({ length: 201 }, (_, index) => ({
      id: index + 1,
      url: `https://example/workitems/${index + 1}`,
    }))

    const result = await queryWorkItemsTool.transformResponse!(responseJson({ workItems }), {
      ...baseParams,
      wiqlQuery: 'SELECT [System.Id] FROM workitems',
    } satisfies QueryWorkItemsParams)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstChunk = new URL(String(fetchMock.mock.calls[0][0]))
    const secondChunk = new URL(String(fetchMock.mock.calls[1][0]))
    expect(firstChunk.searchParams.get('ids')?.split(',')).toHaveLength(200)
    expect(secondChunk.searchParams.get('ids')?.split(',')).toHaveLength(1)
    expect(result.output.metadata.totalMatched).toBe(201)
    expect(result.output.metadata.workItems).toHaveLength(2)
  })

  it('throws when Get Work Items Batch is invoked with no valid IDs', () => {
    expect(() =>
      buildUrl(getWorkItemsBatchTool, {
        ...baseParams,
        ids: ' , , ',
      } satisfies GetWorkItemsBatchParams)
    ).toThrow(/requires at least one work item ID/)
  })

  it('chunks Get Work Items Batch requests larger than 200 IDs', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(responseJson({ value: [rawWorkItem] })))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const ids = Array.from({ length: 350 }, (_, i) => String(i + 1)).join(',')

    const result = await getWorkItemsBatchTool.transformResponse!(
      responseJson({ value: [rawWorkItem] }),
      { ...baseParams, ids } satisfies GetWorkItemsBatchParams
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const followupChunk = new URL(String(fetchMock.mock.calls[0][0]))
    expect(followupChunk.searchParams.get('ids')?.split(',')).toHaveLength(150)
    expect(result.output.metadata.totalRequested).toBe(350)
    expect(result.output.metadata.workItems).toHaveLength(2)
  })

  it('throws when WIQL hydration fetch returns a non-OK status', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('forbidden', { status: 403, statusText: 'Forbidden' }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await expect(
      queryWorkItemsTool.transformResponse!(responseJson({ workItems: [{ id: 1, url: 'x' }] }), {
        ...baseParams,
        wiqlQuery: 'SELECT [System.Id] FROM workitems',
      } satisfies QueryWorkItemsParams)
    ).rejects.toThrow(/Failed to hydrate work item details/)
  })

  it('hydrates the work items of a WIQL link query', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(responseJson({ value: [rawWorkItem] })))
    vi.stubGlobal('fetch', fetchMock)

    const transform = queryWorkItemsTool.transformResponse as NonNullable<
      typeof queryWorkItemsTool.transformResponse
    >
    const result = await transform(
      responseJson({
        queryResultType: 'workItemLink',
        workItemRelations: [
          { rel: null, source: null, target: { id: 101 } },
          { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 101 }, target: { id: 102 } },
        ],
      }),
      {
        ...baseParams,
        wiqlQuery: 'SELECT [System.Id] FROM WorkItemLinks',
      } satisfies QueryWorkItemsParams
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const chunk = new URL(String(fetchMock.mock.calls[0][0]))
    expect(chunk.searchParams.get('ids')).toBe('101,102')
    expect(result.output.metadata.totalMatched).toBe(2)
    expect(result.output.metadata.workItemRelations).toEqual([
      { rel: null, sourceId: null, targetId: 101 },
      { rel: 'System.LinkTypes.Hierarchy-Forward', sourceId: 101, targetId: 102 },
    ])
  })

  it('does not hydrate WIQL empty results', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await queryWorkItemsTool.transformResponse!(responseJson({ workItems: [] }), {
      ...baseParams,
      wiqlQuery: 'SELECT [System.Id] FROM workitems WHERE [System.Id] = 0',
    } satisfies QueryWorkItemsParams)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.output.metadata).toEqual({ count: 0, workItems: [] })
  })
})

describe('Azure DevOps trigger event matching', () => {
  const baseBuild = { eventType: 'build.complete' }
  const baseWorkItem = { eventType: 'workitem.created' }

  it('matches build.complete results case-insensitively including stopped/Failed/Canceled', () => {
    for (const result of [
      'failed',
      'Failed',
      'FAILED',
      'canceled',
      'Canceled',
      'cancelled',
      'Cancelled',
      'stopped',
      'Stopped',
      'partiallySucceeded',
      'PartiallySucceeded',
    ]) {
      expect(
        isAzureDevOpsEventMatch('azure_devops_build_failed', {
          ...baseBuild,
          resource: { result },
        })
      ).toBe(true)
    }
  })

  it('does not match successful build.complete payloads', () => {
    for (const result of ['succeeded', 'Succeeded', 'inProgress']) {
      expect(
        isAzureDevOpsEventMatch('azure_devops_build_failed', {
          ...baseBuild,
          resource: { result },
        })
      ).toBe(false)
    }
  })

  it('ignores non-build event types when expecting build.complete', () => {
    expect(
      isAzureDevOpsEventMatch('azure_devops_build_failed', {
        eventType: 'workitem.created',
        resource: { result: 'failed' },
      })
    ).toBe(false)
  })

  it('build timeline includes partiallySucceeded and succeededWithIssues in failedRecords', async () => {
    const records = [
      { id: 'a', name: 'Step A', type: 'Task', result: 'succeeded', log: { id: 1 } },
      { id: 'b', name: 'Step B', type: 'Task', result: 'failed', log: { id: 2 } },
      { id: 'c', name: 'Step C', type: 'Task', result: 'partiallySucceeded', log: { id: 3 } },
      { id: 'd', name: 'Step D', type: 'Task', result: 'succeededWithIssues', log: { id: 4 } },
      { id: 'e', name: 'Step E', type: 'Task', result: 'skipped', log: null },
    ]
    const result = await getBuildTimelineTool.transformResponse!(
      new Response(JSON.stringify({ records }))
    )
    const failedIds = result.output.metadata.failedRecords.map((r) => r.id)
    expect(failedIds).toEqual(['b', 'c', 'd'])
    expect(result.output.metadata.failedCount).toBe(3)
  })

  it('matches workitem.created and passes through generic webhook', () => {
    expect(isAzureDevOpsEventMatch('azure_devops_work_item_created', baseWorkItem)).toBe(true)
    expect(isAzureDevOpsEventMatch('azure_devops_work_item_created', baseBuild)).toBe(false)
    expect(isAzureDevOpsEventMatch('azure_devops_webhook', { eventType: 'anything' })).toBe(true)
  })

  it('extractIdempotencyId returns null when subscriptionId or notificationId is missing', async () => {
    const { azureDevOpsHandler } = await import('@/lib/webhooks/providers/azure-devops')
    expect(azureDevOpsHandler.extractIdempotencyId!({})).toBeNull()
    expect(azureDevOpsHandler.extractIdempotencyId!({ subscriptionId: 'sub-1' })).toBeNull()
    expect(azureDevOpsHandler.extractIdempotencyId!({ notificationId: 42 })).toBeNull()
    expect(
      azureDevOpsHandler.extractIdempotencyId!({ subscriptionId: 'sub-1', notificationId: 42 })
    ).toBe('azure_devops:sub-1:42')
    expect(azureDevOpsHandler.extractIdempotencyId!(null)).toBeNull()
  })
})

describe('Azure DevOps project-scoped URLs', () => {
  const base = { accessToken: 'pat', organization: 'contoso', workItemId: 7 }

  it('keeps a project name with spaces in its own path segment, as before', () => {
    const url = new URL(buildUrl(getWorkItemTool, { ...base, project: 'My Project' } as never))

    expect(url.pathname).toBe('/contoso/My%20Project/_apis/wit/workitems/7')
  })

  it('sends a project name pasted already encoded from the address bar unchanged', () => {
    const url = new URL(buildUrl(getWorkItemTool, { ...base, project: 'My%20Project' } as never))

    expect(url.pathname).toBe('/contoso/My%20Project/_apis/wit/workitems/7')
  })

  it.each(['../../other-org/proj', '..', 'proj/../../other-org', '%2e%2e'])(
    'refuses a project that would climb into another organization (%s)',
    (project) => {
      expect(() => buildUrl(getWorkItemTool, { ...base, project } as never)).toThrow(/project/)
    }
  )
})
