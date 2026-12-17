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
  /** Sent as written, instead of `body`. */
  rawBody?: string
  params?: Record<string, string>
  headers?: Record<string, string>
}

/** Sends one request through a route handler, as its caller would. */
export async function call(handler: unknown, path: string, options: RouteCall = {}) {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', ...options.headers })
  if (options.key) headers.set('x-api-key', options.key)
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
  const sent =
    options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
  if (sent !== undefined && !headers.has('content-type'))
    headers.set('content-type', 'application/json')
  const request = new NextRequest(`${ORIGIN}${path}`, {
    method: options.method ?? (sent === undefined ? 'GET' : 'POST'),
    headers,
    ...(sent === undefined ? {} : { body: sent }),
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

/** The JSON an encoder that keeps to ASCII writes: six bytes for each character outside it. */
export function asciiJson(body: unknown): string {
  return JSON.stringify(body).replace(
    /[^\x00-\x7f]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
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
