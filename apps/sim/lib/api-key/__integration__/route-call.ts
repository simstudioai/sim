import { generateId } from '@sim/utils/id'
import { NextRequest } from 'next/server'

const ORIGIN = 'http://localhost:3000'

export const MCP_HEADERS = { accept: 'application/json, text/event-stream' }

type RouteHandler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>

export interface RouteCall {
  method?: string
  key?: string
  bearer?: string
  body?: unknown
  params?: Record<string, string>
  headers?: Record<string, string>
}

/** Sends one request through a route handler, as its caller would. */
export async function call(handler: unknown, path: string, options: RouteCall = {}) {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', ...options.headers })
  if (options.key) headers.set('x-api-key', options.key)
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  const request = new NextRequest(`${ORIGIN}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  const response = await (handler as RouteHandler)(request, {
    params: Promise.resolve(options.params ?? {}) as Promise<never>,
  })
  const text = await response.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: response.status, body, text }
}

export function mcpToolCall(name: string, args: Record<string, unknown>) {
  return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
}

/** Table names must match `NAME_PATTERN`, so the generated id's hyphens become underscores. */
export function tableBody(workspaceId: string, label: string) {
  return {
    workspaceId,
    name: `${label}_${generateId().replaceAll('-', '_')}`,
    schema: { columns: [{ name: 'title', type: 'string' }] },
  }
}
