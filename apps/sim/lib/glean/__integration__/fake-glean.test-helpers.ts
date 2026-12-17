import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { generateId } from '@sim/utils/id'

/**
 * A stand-in for a tenant's Glean: its MCP server over real HTTP, answering in the formats Glean's
 * tools were seen to use. Everything in it is made up.
 */

export interface FakeArtifact {
  id: string
  title: string
  type: string
  owner: string
  /** Set to false for someone who only shares the caller's display name. */
  mine?: boolean
  created: string
  updated: string
  /** Absent for one that is only a file. */
  text?: string
  files?: { id: string; name: string; mimeType: string; bytes: Buffer; size?: number }[]
  threads?: string
  /** Its versions before the latest, oldest first. Its `created` is then the first one's. */
  earlier?: { updated: string; text: string; untouched?: boolean }[]
  /** Set when its latest version was saved once and never changed in place. */
  untouched?: boolean
  deleted?: boolean
  /** Set for one that opens but that no search finds. */
  unlisted?: boolean
  /** Set for one whose page is not found, though its history and text are there. */
  pageless?: boolean
  /** What its page says its type is, where that differs. */
  pageType?: string
  /** What search shows of its text, when that is not all of it. */
  snippet?: string
  /** Where its page is, when that is not the library. */
  path?: string
}

export interface FakeTranscript {
  id: string
  title: string
  created: string
  updated: string
  text: string
  attachments: string[]
  /** Why it does not open, as `read_document` says it. */
  problem?: string
  /** Set to false for one that was only shared with the caller. */
  mine?: boolean
}

export interface FakeChat {
  id: string
  updated: string
  /** Empty for one Glean gave no title. */
  title?: string
  /** Something else the assistant app holds, such as an agent's run. */
  type?: string
  /** What its page holds. Without it, the page is not found. */
  page?: string
  snippet?: string
  /** Set for one that opens but that no search finds. */
  unlisted?: boolean
}

/** A chat's page, as Glean writes one: JSON, with every step of every answer. */
export function chatPage(id: string, messages: object[], fields: object = {}): string {
  return JSON.stringify({
    session_id: id,
    status: 'SUCCESS',
    created_at: '2026-03-04T09:00:00Z',
    messages,
    ...fields,
  })
}

/** An entry of the memory tool, as it writes one. */
export interface FakeMemory {
  id: string
  category: string
  source: string
  content: string
  createdAt?: string
  updatedAt?: string
  metadata?: Record<string, string>
}

export interface ToolCall {
  name: string
  args: Record<string, unknown>
}

interface HttpReply {
  status: number
  headers?: Record<string, string>
  body?: string
}

/** A whole HTTP reply, or a stream that breaks off. */
export type FakeReply = HttpReply | 'drop'

/** Whose sign-in it answers for, unless a test says otherwise. */
const ME = { name: 'Robin Vale', email: 'Robin@acme.example' }

const FAKE_TOOLS = [
  'search',
  'read_document',
  'list_artifact_versions',
  'get_artifact_version',
  'read_artifact_comments',
  'meeting_lookup',
  'memory_schema',
  'memory',
  'update_artifact',
]

const quote = (value: string) => JSON.stringify(value)
export const toolText = (value: string, extra: object[] = []) => ({
  content: [{ type: 'text', text: value }, ...extra],
})
export const toolFailure = (message: string) => ({ ...toolText(message), isError: true })

function pageSize(title: string, text: string | undefined): number {
  if (text === undefined) return 0
  return title.length + 20 + (text === '' ? 0 : text.length + 2)
}

const WITHOUT_EMAIL = { createdBy: { name: 'Someone', metadata: {} } }

/** A go link as `listshortcuts` writes it: what is false or empty is left out. */
export function shortcut(
  id: number,
  alias: string,
  creator: string | null,
  values: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    inputAlias: alias,
    alias: alias.toLowerCase().replace(/[^a-z0-9]/g, ''),
    destinationUrl: `https://wiki.acme.example/${id}`,
    ...(creator
      ? { createdBy: { name: 'A person', metadata: { email: creator } } }
      : WITHOUT_EMAIL),
    createTime: '2025-04-01T08:00:00Z',
    updateTime: '2026-01-10T08:00:00.123Z',
    permissions: {},
    ...values,
  }
}

/** What Glean adds to a link everyone may edit. */
export const FOR_EVERYONE = {
  permissions: { write: { scopeType: 'OWN', create: true, update: true, delete: true } },
  roles: [{ group: { type: 'ALL', id: 'all' }, role: 'EDITOR', unlisted: false, listed: false }],
}

export class FakeGlean {
  artifacts: FakeArtifact[] = []
  transcripts: FakeTranscript[] = []
  chats: FakeChat[] = []
  memories: FakeMemory[] = []
  /** The most memories it gives at once, whatever it is asked for. */
  memoryCeiling = Number.POSITIVE_INFINITY
  events = 'events[0]:\nhas_more_results: false'
  /** What `listshortcuts` gives, as Glean's REST API writes a link. */
  shortcuts: Record<string, unknown>[] = []
  /** Replaces one page of `listshortcuts`, asked for with this cursor. */
  shortcutsPage?: (cursor: string | undefined) => object | undefined
  /** Answers `listshortcuts` with this status instead. */
  shortcutsStatus?: number
  /** What Glean's agents API lists, as it writes an agent. */
  agents: Record<string, unknown>[] = []
  /** Replaces what the listing says of an agent, by its ID. */
  listed = new Map<string, Record<string, unknown>>()
  /** The newer draft of an agent, by its ID. */
  drafts = new Map<string, Record<string, unknown>>()
  schemas = new Map<string, Record<string, unknown>>()
  /** What `getdocuments` says of the author and the owner of an artifact, by its ID. */
  people = new Map<string, { author?: string; owner?: string }>()
  /** What Glean's REST API holds as collections, each as `getcollection` writes it. */
  collections: Record<string, unknown>[] = []
  /** Answers a REST request with this status instead, going by its path. */
  restStatus: (path: string, id?: unknown) => number | undefined = () => undefined
  /** Every REST request that arrived, as `METHOD path`. */
  restCalls: string[] = []
  tools = [...FAKE_TOOLS]
  pageSize = 100
  token = 'token-1'
  calls: ToolCall[] = []
  /** Every HTTP request that arrived, in order, as `METHOD rpc-method`. */
  requests: { label: string; at: number; token?: string }[] = []
  /** Answers before the server looks at the request; consumed one at a time. */
  scripted: ((label: string) => FakeReply | undefined)[] = []
  /** Replaces one tool's answer. */
  overrides = new Map<string, (args: Record<string, unknown>) => object | undefined>()
  /** Waited for before a file is given. */
  beforeFile: (uri: string) => Promise<void> = async () => {}
  eventStream = true
  /** Sends a streamed reply as one event of several `data:` lines. */
  splitReplies = false
  private readonly sessions = new Set<string>()
  private readonly server = createServer((request, response) => {
    void this.handle(request, response)
  })

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
  }

  async stop() {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  endSessions() {
    this.sessions.clear()
  }

  get origin() {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  link(id: string) {
    return `${this.origin}/library/${id}`
  }

  callsTo(name: string) {
    return this.calls.filter((call) => call.name === name)
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const message = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    const label = `${request.method} ${message.method ?? ''}`.trim()
    const token = request.headers.authorization?.replace('Bearer ', '')
    this.requests.push({ label, at: performance.now(), token })

    const scripted = this.scripted[0]?.(label)
    if (scripted !== undefined) {
      this.scripted.shift()
      if (scripted === 'drop') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(': waiting\n\n')
        setImmediate(() => response.destroy())
        return
      }
      response.writeHead(scripted.status, scripted.headers).end(scripted.body)
      return
    }
    if (token !== this.token) {
      response.writeHead(401).end()
      return
    }
    if (request.url?.startsWith('/rest/') || request.url?.startsWith('/api/')) {
      this.restCalls.push(`${request.method} ${request.url}`)
      const status = this.shortcutsStatus ?? this.restStatus(request.url, message.id)
      if (status) {
        response.writeHead(status).end()
        return
      }
      const reply =
        request.method === 'GET'
          ? this.agent(request.url)
          : (this.agentsPage(request.url, message) ??
            this.documentPeople(request.url, message) ??
            this.collectionsAnswer(request.url, message) ??
            this.rest(request.url, message))
      if (reply) response.writeHead(200, { 'content-type': 'application/json' }).end(reply)
      else {
        const isLookup = request.url === '/rest/api/v1/getcollection'
        response
          .writeHead(404, { 'content-type': 'application/json' })
          .end(isLookup ? '{"error":{"errorCode":"NOT_FOUND"}}' : undefined)
      }
      return
    }
    const session = request.headers['mcp-session-id']
    if (message.method !== 'initialize' && !this.sessions.has(String(session))) {
      response.writeHead(404).end()
      return
    }
    if (message.id === undefined) {
      response.writeHead(202).end()
      return
    }
    const headers: Record<string, string> = {}
    if (message.method === 'initialize') {
      headers['mcp-session-id'] = generateId()
      this.sessions.add(headers['mcp-session-id'])
    }
    if (message.method === 'resources/read') await this.beforeFile(String(message.params.uri))
    const reply = JSON.stringify({ jsonrpc: '2.0', id: message.id, ...this.answer(message) })
    if (!this.eventStream) {
      response.writeHead(200, { ...headers, 'content-type': 'application/json' }).end(reply)
      return
    }
    // The stream stays open after the reply, as the protocol allows.
    response.writeHead(200, { ...headers, 'content-type': 'text/event-stream' })
    const lines = this.splitReplies ? JSON.stringify(JSON.parse(reply), null, 1) : reply
    response.write(`event: message\ndata: ${lines.replaceAll('\n', '\ndata: ')}\n\n`)
  }

  private agentsPage(url: string, message: { cursor?: string; page_size?: number }) {
    if (url !== '/api/agents/search') return undefined
    const start = Number(message.cursor ?? 0)
    const end = start + Math.min(message.page_size ?? 100, this.pageSize)
    const results = this.agents
      .slice(start, end)
      .map((agent) => this.listed.get(String(agent.agent_id)) ?? agent)
    const has_more = end < this.agents.length
    return JSON.stringify({
      results,
      agents: results,
      has_more,
      next_cursor: has_more ? String(end) : null,
      request_id: 'request',
    })
  }

  private agent(url: string): string | undefined {
    const { pathname, searchParams } = new URL(url, this.origin)
    const [, encodedId, part] = /^\/api\/agents\/([^/]+)(\/schemas)?$/.exec(pathname) ?? []
    const id = decodeURIComponent(encodedId ?? '')
    const agent = this.agents.find(({ agent_id }) => agent_id === id)
    if (!agent) return undefined
    if (part) {
      return JSON.stringify({
        agent_id: id,
        input_schema: {},
        output_schema: { messages: {} },
        ...this.schemas.get(id),
      })
    }
    const draft = searchParams.get('state') === 'DRAFT' ? this.drafts.get(id) : undefined
    return JSON.stringify({ agent: draft ?? agent, request_id: 'request' })
  }

  private documentPeople(url: string, message: { documentSpecs?: { url: string }[] }) {
    if (url !== '/rest/api/v1/getdocuments') return undefined
    const documents = (message.documentSpecs ?? []).map(({ url: link }) => {
      const people = this.people.get(link.split('/').at(-1) ?? '')
      const person = (id: string | undefined) => id && { name: 'A person', obfuscatedId: id }
      return [
        link,
        people
          ? { metadata: { author: person(people.author), owner: person(people.owner) } }
          : { error: 'Not found or not allowed' },
      ]
    })
    return JSON.stringify({ documents: Object.fromEntries(documents) })
  }

  private collectionsAnswer(url: string, message: { id?: number }) {
    if (url === '/rest/api/v1/listcollections') {
      return JSON.stringify({ collections: this.collections.map(({ items, ...listed }) => listed) })
    }
    if (url !== '/rest/api/v1/getcollection') return undefined
    const collection = this.collections.find(({ id }) => id === message.id)
    return collection && JSON.stringify({ collection })
  }

  private rest(url: string, { cursor, pageSize }: { cursor?: string; pageSize?: number }) {
    if (url !== '/rest/api/v1/listshortcuts') return undefined
    const replaced = this.shortcutsPage?.(cursor)
    if (replaced) return JSON.stringify(replaced)
    const start = Number(cursor ?? 0)
    const end = start + Math.min(pageSize ?? 10, this.pageSize)
    const more = end < this.shortcuts.length
    return JSON.stringify({
      shortcuts: this.shortcuts.slice(start, end),
      meta: {
        totalItemCount: this.shortcuts.length,
        ...(more && { hasNextPage: true, cursor: String(end) }),
      },
    })
  }

  private answer(message: { method: string; params?: Record<string, unknown> }): object {
    const params = message.params ?? {}
    switch (message.method) {
      case 'initialize':
        return {
          result: {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'fake-glean', version: '1' },
          },
        }
      case 'tools/list':
        return {
          result: { tools: this.tools.map((name) => ({ name, inputSchema: { type: 'object' } })) },
        }
      case 'resources/read':
        return this.resource(String(params.uri))
      case 'tools/call': {
        const name = String(params.name)
        const args = params.arguments as Record<string, unknown>
        this.calls.push({ name, args })
        return { result: this.overrides.get(name)?.(args) ?? this.tool(name, args) }
      }
      default:
        return { error: { code: -32601, message: 'Method not found' } }
    }
  }

  private resource(uri: string): object {
    for (const artifact of this.artifacts) {
      for (const file of artifact.files ?? []) {
        if (uri !== `glean://artifact/${artifact.id}/file/${file.id}`) continue
        const contents = [{ uri, mimeType: file.mimeType, blob: file.bytes.toString('base64') }]
        return { result: { contents } }
      }
    }
    return { error: { code: -32002, message: 'Resource not found' } }
  }

  private memory({ action, limit }: Record<string, unknown>): string {
    if (action !== 'read') throw new Error('The import may only read memories')
    /** Ten is what it gives when no limit is named. */
    const asked = typeof limit === 'number' ? limit : 10
    const memories = this.memories.slice(0, Math.min(asked, this.memoryCeiling))
    // Without any there is no list at all, not an empty one.
    if (memories.length === 0) return 'source: ALL'
    return [
      `memories[${memories.length}]:`,
      ...memories.flatMap(({ metadata, ...fields }) => {
        const [first, ...rest] = Object.entries(fields).map(
          ([key, value]) => `${key}: ${quote(value)}`
        )
        const extra = metadata
          ? [
              'metadata:',
              ...Object.entries(metadata).map(([key, value]) => `  ${quote(key)}: ${quote(value)}`),
            ]
          : []
        return [`  - ${first}`, ...[...rest, ...extra].map((line) => `    ${line}`)]
      }),
      'source: ALL',
    ].join('\n')
  }

  private tool(name: string, args: Record<string, unknown>): object {
    switch (name) {
      case 'search':
        return toolText(this.search(args))
      case 'read_document':
        return toolText(this.documents(args.urls as string[]))
      case 'meeting_lookup':
        return toolText(this.events)
      case 'memory':
        return toolText(this.memory(args))
      case 'memory_schema':
        return toolText(
          `authenticated_user: "(Name: ${ME.name}) (Email: ${ME.email}) (Country: Norway)"\ncaller_source: ""\nsources[0]:`
        )
      default:
        break
    }
    const artifact = this.artifacts.find(({ id, deleted }) => id === args.artifact_id && !deleted)
    if (!artifact) return toolFailure('Artifact not found')
    const { earlier = [], created, updated, text } = artifact
    const versions = [
      ...earlier.map((version, index) => ({
        ...version,
        created: index === 0 ? created : version.updated,
      })),
      {
        created: earlier.length === 0 ? created : updated,
        updated,
        text,
        untouched: artifact.untouched,
      },
    ]
    switch (name) {
      case 'list_artifact_versions':
        return toolText(
          [
            `artifactId: ${artifact.id}`,
            `versions[${versions.length}]:`,
            ...versions.flatMap(({ created, updated, text, untouched }, index) => [
              `  - contentSize: ${pageSize(artifact.title, text)}`,
              `    createdAt: ${quote(created)}`,
              `    updatedAt: ${quote(updated)}`,
              '    createdBy:',
              `      email: ${(artifact.mine ?? artifact.owner === ME.name) ? ME.email : 'kim@acme.example'}`,
              `      name: ${artifact.owner}`,
              `    hasInPlaceUpdates: ${!untouched}`,
              `    version: ${index + 1}`,
            ]),
          ].join('\n')
        )
      case 'get_artifact_version': {
        const files = artifact.files ?? []
        return toolText(
          [
            // The text as it is, then a rule, then the fields. An empty page has the fields alone.
            ...(!versions[Number(args.version) - 1].text
              ? []
              : [`${versions[Number(args.version) - 1].text}\n`, '---']),
            `artifactId: ${artifact.id}`,
            `createdAt: ${quote(created)}`,
            `files[${files.length}]:`,
            ...files.map(
              ({ id }) => `  - uri: ${quote(`glean://artifact/${artifact.id}/file/${id}`)}`
            ),
            `name: ${quote(artifact.title)}`,
            `revision: v${args.version}.0`,
            `type: ${artifact.type.toUpperCase()}`,
            `updatedAt: ${quote(updated)}`,
            `version: ${args.version}`,
          ].join('\n'),
          files.map((file) => ({
            type: 'resource_link',
            uri: `glean://artifact/${artifact.id}/file/${file.id}`,
            name: file.name,
            size: file.size ?? file.bytes.byteLength,
          }))
        )
      }
      case 'read_artifact_comments':
        return toolText(artifact.threads ?? 'revision: 00ff\nthreads[0]:')
      default:
        return toolFailure('Unexpected tool')
    }
  }

  private search(args: Record<string, unknown>): string {
    const filter = args.dynamic_search_result_filters
    const chats = this.chats
      .filter(({ unlisted }) => !unlisted)
      .map((chat) => ({
        ...chat,
        created: chat.updated,
        title: chat.title ?? 'A chat',
        owner: ME.name,
        type: chat.type ?? 'chat',
        text: chat.snippet,
        link: `${this.origin}/${chat.type ?? 'chat'}/${chat.id}`,
      }))
    const listed =
      args.app === 'assistant'
        ? chats
        : filter === 'app:meetingnotes'
          ? this.transcripts
              .filter(({ mine }) => args.owner !== 'me' || mine !== false)
              .map((item) => ({
                ...item,
                owner: ME.name,
                type: 'scribe',
                link: this.link(`transcript/${item.id}`),
              }))
          : this.artifacts
              .filter(({ deleted, unlisted }) => !deleted && !unlisted)
              .filter(({ type }) => filter === undefined || filter === `type:${type}`)
              .filter(({ owner, mine }) => args.owner !== 'me' || (mine ?? owner === ME.name))
              .map((item) => ({
                ...item,
                text: item.snippet ?? item.text,
                link: item.path ? `${this.origin}${item.path}` : this.link(item.id),
              }))
    const found = listed
      .filter(({ updated }) => !args.after || updated.slice(0, 10) > String(args.after))
      .sort((a, b) => (a.updated < b.updated ? 1 : -1))
    const start = args.cursor ? Number(String(args.cursor).slice(1)) : 0
    const page = found.slice(start, start + this.pageSize)
    const end = start + page.length
    if (page.length === 0) {
      return '## Search Notices\n\n- Nothing matched.\n\nNo results found. See notices above.\n\n\n---\ncursor: spare'
    }
    const more = end < found.length
    return [
      `# Search Results (${page.length} found${more ? ', more available' : ''})`,
      ...(more
        ? [`_More results available. Call again with cursor="c${end}" to fetch the next page._`]
        : []),
      ...page.map((item, index) =>
        [
          '---\n',
          `## ${index + 1}. ${item.title}`,
          `**Source:** artifacts • **Updated:** ${item.updated} • **Created:** ${item.created} • **Owner:** ${item.owner}`,
          '**Matching filters:**',
          `- type:${item.type}`,
          `**Link:** ${item.link}\n`,
          ...(item.text ?? '').split('\n').map((line) => `> ${line}`),
        ].join('\n')
      ),
      '\n---\ncursor: spare',
    ].join('\n\n')
  }

  private documents(urls: string[]): string {
    const documents = urls.map((url) => {
      const id = url.split('/').at(-1)
      const transcript = url.includes('/transcript/')
        ? this.transcripts.find((item) => item.id === id)
        : undefined
      if (transcript?.problem) {
        return [`  - problemType: ${transcript.problem}`, `    url: ${quote(url)}`]
      }
      if (transcript) {
        return [
          `  - attachments[${transcript.attachments.length}]{fileId}:`,
          ...transcript.attachments.map((fileId) => `    ${fileId}`),
          '    docType: scribe',
          `    snippets[1]: ${quote(transcript.text)}`,
          `    url: ${quote(url)}`,
        ]
      }
      const chat = url.includes('/chat/') ? this.chats.find((item) => item.id === id) : undefined
      if (chat?.page !== undefined) {
        return [
          '  - datasource: ASSISTANT',
          '    docType: chat',
          `    snippets[1]: ${quote(chat.page)}`,
          `    url: ${quote(url)}`,
        ]
      }
      const artifact = this.artifacts.find((item) => item.id === id && !item.deleted)
      if (chat || artifact?.pageless) {
        return [
          '  - problemMessage: "No such document."',
          '    problemType: DOC_ID_NOT_FOUND',
          `    url: ${quote(url)}`,
        ]
      }
      if (!artifact) {
        return [
          `  - problemMessage: "The page may be temporarily unavailable, or not exist."`,
          '    problemType: UNKNOWN_ERROR_LINK',
          `    url: ${quote(url)}`,
        ]
      }
      return [
        `  - artifactId: ${artifact.id}`,
        `    docType: ${(artifact.pageType ?? artifact.type).toUpperCase()}`,
        `    snippets[1]: ${quote(artifact.text ?? 'Extracted words')}`,
        `    url: ${quote(url)}`,
      ]
    })
    return [`documents[${urls.length}]:`, ...documents.flat()].join('\n')
  }
}
