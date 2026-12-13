import { describe, expect, it } from 'vitest'
import {
  notionAddDatabaseRowTool,
  notionAddDatabaseRowV2Tool,
} from '@/tools/notion/add_database_row'
import { notionQueryDatabaseTool, notionQueryDatabaseV2Tool } from '@/tools/notion/query_database'
import { notionReadDatabaseTool, notionReadDatabaseV2Tool } from '@/tools/notion/read_database'
import { notionSearchV2Tool } from '@/tools/notion/search'
import type { ToolConfig, ToolResponse } from '@/tools/types'

const DATABASE_ID = '248104cd-477e-80fd-b757-e945d38000bd'
const TASKS_SOURCE = '248104cd-477e-80af-bc30-000bd28de8f9'
const ARCHIVE_SOURCE = '248104cd-477e-8099-a1c2-000bd28de001'
const PAGE_PARENT = { type: 'page_id', page_id: '255104cd-477e-808c-b279-d39ab803a7d2' }

/** Shapes from Notion's 2025-09-03 upgrade guide and data source reference. */
function database(dataSources: Array<{ id: string; name: string }>) {
  return {
    object: 'database',
    id: DATABASE_ID,
    title: [{ plain_text: 'My Task Tracker' }],
    parent: PAGE_PARENT,
    url: `https://www.notion.so/${DATABASE_ID.replaceAll('-', '')}`,
    created_time: '2025-08-01T00:00:00.000Z',
    last_edited_time: '2025-08-02T00:00:00.000Z',
    data_sources: dataSources,
  }
}

const TASKS_SCHEMA = {
  Name: { id: 'title', name: 'Name', type: 'title', title: {} },
  Status: { id: 'abc', name: 'Status', type: 'status', status: {} },
}

function dataSource(id: string) {
  return {
    object: 'data_source',
    id,
    title: [{ plain_text: 'Tasks' }],
    parent: { type: 'database_id', database_id: DATABASE_ID },
    database_parent: PAGE_PARENT,
    url: `https://www.notion.so/${id.replaceAll('-', '')}`,
    created_time: '2025-08-03T00:00:00.000Z',
    last_edited_time: '2025-08-04T00:00:00.000Z',
    properties: TASKS_SCHEMA,
  }
}

function row(dataSourceId: string) {
  return {
    object: 'page',
    id: 'row-1',
    url: 'https://www.notion.so/row-1',
    created_time: '2025-08-05T00:00:00.000Z',
    last_edited_time: '2025-08-05T00:00:00.000Z',
    archived: false,
    parent: { type: 'data_source_id', data_source_id: dataSourceId, database_id: DATABASE_ID },
    properties: { Name: { type: 'title', title: [{ plain_text: 'Ship it' }] } },
  }
}

function notFound(): Response {
  return Response.json({ object: 'error', status: 404, code: 'object_not_found' }, { status: 404 })
}

interface Sent {
  method: string
  path: string
  version: string | undefined
  body: unknown
}

/**
 * Runs a tool the way the executor does (request, transformResponse, then postProcess, whose
 * nested calls run the same way) against a Notion workspace holding one database whose data
 * sources are `sources`.
 */
async function run(
  tool: ToolConfig,
  params: Record<string, unknown>,
  sources: string[],
  unavailablePaths: string[] = []
) {
  const sent: Sent[] = []

  function answer(method: string, path: string, body: unknown): Response {
    if (unavailablePaths.includes(path)) return notFound()
    if (method === 'GET' && path === `/v1/databases/${DATABASE_ID}`) {
      return Response.json(database(sources.map((id, i) => ({ id, name: `Source ${i + 1}` }))))
    }
    const source = sources.find((id) => path.startsWith(`/v1/data_sources/${id}`))
    if (source && method === 'GET') return Response.json(dataSource(source))
    if (source && method === 'POST' && path.endsWith('/query')) {
      return Response.json({ object: 'list', results: [row(source)], has_more: false })
    }
    const parent = (body as { parent?: { data_source_id?: string } } | undefined)?.parent
    if (
      method === 'POST' &&
      path === '/v1/pages' &&
      sources.includes(String(parent?.data_source_id))
    ) {
      return Response.json(row(String(parent?.data_source_id)))
    }
    return notFound()
  }

  async function execute(
    current: ToolConfig,
    input: Record<string, unknown>
  ): Promise<ToolResponse> {
    const { url, method, headers, body } = current.request
    const verb = typeof method === 'function' ? method(input) : method
    const target = new URL(typeof url === 'function' ? url(input) : url)
    const payload = verb === 'GET' ? undefined : body?.(input)
    sent.push({
      method: verb,
      path: target.pathname,
      version: headers(input)['Notion-Version'],
      body: payload,
    })
    const response = answer(verb, target.pathname, payload)
    if (!response.ok) return { success: false, output: {}, error: `Notion ${response.status}` }
    if (!current.transformResponse) throw new Error(`${current.id} has no transformResponse`)
    const result = await current.transformResponse(response, input)
    if (!current.postProcess) return result
    return current.postProcess(result, input, (toolId, nested) => execute(registry[toolId], nested))
  }

  const result = await execute(tool, { accessToken: 'token', ...params })
  return { result, sent }
}

const registry = Object.fromEntries(
  [
    notionQueryDatabaseTool,
    notionQueryDatabaseV2Tool,
    notionReadDatabaseTool,
    notionReadDatabaseV2Tool,
    notionAddDatabaseRowTool,
    notionAddDatabaseRowV2Tool,
  ].map((tool): [string, ToolConfig] => [tool.id, tool])
)

describe('Notion tools on databases with data sources', () => {
  it('queries the single data source of a saved database id, with the same output', async () => {
    const { result, sent } = await run(
      notionQueryDatabaseV2Tool,
      { databaseId: DATABASE_ID, filter: '{"property":"Status","status":{"equals":"Done"}}' },
      [TASKS_SOURCE]
    )

    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET /v1/databases/${DATABASE_ID}`,
      `POST /v1/data_sources/${TASKS_SOURCE}/query`,
    ])
    expect(sent.every(({ version }) => version === '2025-09-03')).toBe(true)
    expect(sent[1].body).toEqual({ filter: { property: 'Status', status: { equals: 'Done' } } })
    expect(result).toMatchObject({
      success: true,
      output: { total_results: 1, has_more: false, results: [{ id: 'row-1', archived: false }] },
    })
  })

  it('refuses to add a row to a database with two data sources until one is chosen', async () => {
    const { result, sent } = await run(
      notionAddDatabaseRowV2Tool,
      { databaseId: DATABASE_ID, properties: {} },
      [TASKS_SOURCE, ARCHIVE_SOURCE]
    )

    expect(sent.map(({ method }) => method)).toEqual(['GET'])
    expect(result.success).toBe(false)
    expect(result.error).toContain(TASKS_SOURCE)
    expect(result.error).toContain(ARCHIVE_SOURCE)
  })

  it('adds the row to the chosen data source of a database with two', async () => {
    const { result, sent } = await run(
      notionAddDatabaseRowTool,
      { databaseId: DATABASE_ID, dataSourceId: ARCHIVE_SOURCE, properties: { Name: {} } },
      [TASKS_SOURCE, ARCHIVE_SOURCE]
    )

    expect(sent[1]).toEqual({
      method: 'POST',
      path: '/v1/pages',
      version: '2025-09-03',
      body: {
        parent: { type: 'data_source_id', data_source_id: ARCHIVE_SOURCE },
        properties: { Name: {} },
      },
    })
    expect(result).toMatchObject({ success: true, output: { id: 'row-1', title: 'Ship it' } })
  })

  it('refuses a data source that belongs to another database, before writing', async () => {
    const { result, sent } = await run(
      notionAddDatabaseRowTool,
      { databaseId: DATABASE_ID, dataSourceId: ARCHIVE_SOURCE, properties: {} },
      [TASKS_SOURCE]
    )

    expect(sent.map(({ method }) => method)).toEqual(['GET'])
    expect(result).toMatchObject({ success: false })
    expect(result.error).toContain(TASKS_SOURCE)
  })

  it("reads the data source's schema under the database's own id, title and url", async () => {
    const v1 = await run(notionReadDatabaseTool, { databaseId: DATABASE_ID }, [TASKS_SOURCE])
    const v2 = await run(notionReadDatabaseV2Tool, { databaseId: DATABASE_ID }, [TASKS_SOURCE])
    const chosen = await run(
      notionReadDatabaseV2Tool,
      { databaseId: DATABASE_ID, dataSourceId: ARCHIVE_SOURCE },
      [TASKS_SOURCE, ARCHIVE_SOURCE]
    )

    const described = {
      id: DATABASE_ID,
      title: 'My Task Tracker',
      url: database([]).url,
      created_time: '2025-08-01T00:00:00.000Z',
      last_edited_time: '2025-08-02T00:00:00.000Z',
      properties: TASKS_SCHEMA,
    }
    expect(v2.result).toEqual({ success: true, output: described })
    expect(chosen.result).toEqual({ success: true, output: described })
    expect(v1.result.output.metadata).toEqual({
      id: described.id,
      title: described.title,
      url: described.url,
      createdTime: described.created_time,
      lastEditedTime: described.last_edited_time,
      properties: TASKS_SCHEMA,
    })
  })

  it('fails when the data source read fails, instead of describing the database', async () => {
    const { result } = await run(
      notionReadDatabaseV2Tool,
      { databaseId: DATABASE_ID },
      [TASKS_SOURCE],
      [`/v1/data_sources/${TASKS_SOURCE}`]
    )

    expect(result).toMatchObject({ success: false, error: 'Notion 404' })
    expect(JSON.stringify(result.output)).not.toContain(DATABASE_ID)
  })
})

describe('Notion search with data sources', () => {
  it('lists a data source as its database, keeping the data source id', async () => {
    const { request, transformResponse } = notionSearchV2Tool
    const body = request.body?.({ accessToken: 'token', filterType: 'database' })
    const response = Response.json({
      object: 'list',
      results: [dataSource(TASKS_SOURCE), dataSource(ARCHIVE_SOURCE)],
      has_more: false,
      next_cursor: null,
    })
    if (!transformResponse) throw new Error('search has no transformResponse')
    const result = await transformResponse(response)

    expect(body).toEqual({ filter: { value: 'data_source', property: 'object' } })
    expect(result.output.results).toMatchObject([
      { object: 'database', id: DATABASE_ID, data_source_id: TASKS_SOURCE, parent: PAGE_PARENT },
      { object: 'database', id: DATABASE_ID, data_source_id: ARCHIVE_SOURCE, parent: PAGE_PARENT },
    ])
  })
})
