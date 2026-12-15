import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import {
  createGleanTransientError,
  GleanGoneError,
  GleanTokenFailure,
  GleanToolError,
  GleanUnreadableError,
} from '@/lib/glean/errors'
import type { GleanTokens } from '@/lib/glean/token'
import { decodeToon, ToonDecodeError } from '@/lib/glean/toon'
import {
  createGleanTransport,
  GLEAN_MAX_FILE_BYTES,
  GLEAN_REQUEST_BUDGET_MS,
} from '@/lib/glean/transport'
import { ConnectorSourceError } from '@/connectors/source-error'

const logger = createLogger('GleanMcp')

/**
 * Every Glean tool a session may call. Glean's server can also list tools that write, share and
 * delete; a name that is not here cannot be called.
 */
export type GleanReadTool =
  | 'search'
  | 'read_document'
  | 'list_artifact_versions'
  | 'get_artifact_version'
  | 'read_artifact_comments'
  | 'meeting_lookup'
  | 'memory_schema'

/** Glean requires a stated purpose with every call, and shows it to its admins. */
const USER_GOAL = 'Import into Sim'
/** Longer than one request's budget, so the transport's own answer arrives first. */
const CALL_TIMEOUT_MS = GLEAN_REQUEST_BUDGET_MS + 30_000
const MAX_TOOL_PAGES = 50
/** The waits before a tool that failed without a reason is tried again. */
const TOOL_RETRY_DELAYS_MS = [1_000, 3_000]

const RATE_LIMITED = /rate.?limit|too many requests|\b429\b/i
const GONE = /\b(?:not found|does(?: not|n't) exist|no longer exists|(?:was|been) deleted)\b/i
const BAD_ARGUMENTS = /parameter extraction failed|invalid (?:arguments|params)/i

const blocksSchema = z.array(
  z.looseObject({ type: z.string(), text: z.string().optional(), uri: z.string().optional() })
)

export interface GleanToolAnswer {
  text: string
  /** The links to files that came with the answer. */
  links: { uri: string; name?: string; size?: number }[]
  structured?: Record<string, unknown>
}

interface GleanResource {
  bytes: Uint8Array
  mimeType: string
}

export interface GleanMcp {
  /** The names of the tools the tenant's server lists for this person. */
  toolNames(): Promise<ReadonlySet<string>>
  call(tool: GleanReadTool, args: Record<string, unknown>): Promise<GleanToolAnswer>
  readResource(uri: string): Promise<GleanResource>
  close(): Promise<void>
}

/**
 * What a tool's failure text says. Glean has no codes for this, only wording, so "not found" counts
 * as the item being gone only from the tool that looks the item itself up.
 */
function toolFailure(tool: string, message: string): Error {
  if (RATE_LIMITED.test(message)) return createGleanTransientError('rate_limit')
  if (BAD_ARGUMENTS.test(message)) {
    return new GleanUnreadableError('unexpected_shape', `${tool}: Glean refused the arguments`)
  }
  if (tool === 'list_artifact_versions' && GONE.test(message)) return new GleanGoneError()
  return new GleanToolError(tool)
}

/**
 * Reads an answer's fields. `detail` names the tool and the field that was missing or wrong.
 *
 * @throws {GleanUnreadableError} `unexpected_shape` if the answer is not what the schema needs.
 */
export function parseGleanAnswer<T>(
  tool: GleanReadTool,
  schema: z.ZodType<T>,
  answer: GleanToolAnswer
): T {
  let payload: unknown = answer.structured
  if (!payload) {
    try {
      payload = /^\s*\{/.test(answer.text) ? JSON.parse(answer.text) : decodeToon(answer.text)
    } catch (error) {
      if (!(error instanceof ToonDecodeError || error instanceof SyntaxError)) throw error
      throw new GleanUnreadableError('unexpected_shape', `${tool}: the answer's format`)
    }
  }
  const parsed = schema.safeParse(payload)
  if (parsed.success) return parsed.data
  const field = parsed.error.issues[0]?.path.join('.') || 'the answer'
  throw new GleanUnreadableError('unexpected_shape', `${tool}: ${field}`)
}

export function createGleanMcp(options: {
  tokens: GleanTokens
  userId: string
  signal: AbortSignal
}): GleanMcp {
  const { tokens, signal } = options
  const transport = createGleanTransport(options)
  let connection: Promise<Client> | undefined
  let tools: Promise<ReadonlySet<string>> | undefined

  const connect = async (): Promise<Client> => {
    const { mcpServerUrl } = await tokens.getToken('mcp', signal).catch((error: unknown) => {
      throw new GleanTokenFailure(error)
    })
    const client = new Client({ name: 'sim-platform', version: '1.0.0' }, { capabilities: {} })
    // No `authProvider`: the SDK would answer an outage during a refresh with "sign in again".
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpServerUrl), { fetch: transport.fetch }),
      { timeout: CALL_TIMEOUT_MS, signal }
    )
    return client
  }

  const connected = (): Promise<Client> => {
    if (!connection) {
      const opening = connect()
      connection = opening
      opening.catch(() => {
        if (connection === opening) connection = undefined
      })
    }
    return connection
  }

  /** Protocol errors carry the same wording as tool errors; timeouts and drops are outages. */
  const describeFailure = (name: string, error: unknown): unknown => {
    if (error instanceof GleanTokenFailure) return error.failure
    if (error instanceof StreamableHTTPError) {
      return new ConnectorSourceError(
        "Glean's MCP server is not where it was registered",
        error.code && error.code > 0 ? error.code : 502,
        'source_unavailable'
      )
    }
    // The SDK checks envelopes with Zod's core, whose errors are not `z.ZodError`.
    if (error instanceof z.core.$ZodError || error instanceof SyntaxError) {
      return new GleanUnreadableError('unexpected_shape', `${name}: the reply's envelope`)
    }
    if (!(error instanceof McpError)) return error
    switch (error.code) {
      case ErrorCode.RequestTimeout:
      case ErrorCode.ConnectionClosed:
        return createGleanTransientError('provider_unavailable')
      case ErrorCode.MethodNotFound:
        return new GleanUnreadableError(
          'toolset_disabled',
          `Glean's MCP server does not offer ${name}`
        )
      default:
        return toolFailure(name, error.message)
    }
  }

  /** A 404 from a connected server means it dropped the session, which a new one replaces. */
  const request = async <T>(name: string, run: (client: Client) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const opening = connected()
      try {
        return await run(await opening)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof StreamableHTTPError && error.code === 404 && attempt === 0) {
          if (connection === opening) connection = undefined
          logger.info('Glean ended the MCP session; opening another')
          continue
        }
        throw describeFailure(name, error)
      }
    }
  }

  const callOptions = { timeout: CALL_TIMEOUT_MS, signal }

  const listTools = (): Promise<ReadonlySet<string>> =>
    request('tools/list', async (client) => {
      const names = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const listed = await client.listTools(cursor ? { cursor } : undefined, callOptions)
        for (const tool of listed.tools) names.add(tool.name)
        cursor = listed.nextCursor
        if (!cursor) return names
      }
      throw new GleanUnreadableError('unexpected_shape', 'tools/list: more pages than expected')
    })

  const toolNames = (): Promise<ReadonlySet<string>> => {
    if (!tools) {
      const listing = listTools()
      tools = listing
      listing.catch(() => {
        if (tools === listing) tools = undefined
      })
    }
    return tools
  }

  const callOnce = async (
    tool: GleanReadTool,
    args: Record<string, unknown>
  ): Promise<GleanToolAnswer> => {
    if (!(await toolNames()).has(tool)) {
      throw new GleanUnreadableError(
        'toolset_disabled',
        `Glean's MCP server does not offer ${tool}`
      )
    }
    const result = await request(tool, (client) =>
      client.callTool(
        { name: tool, arguments: { ...args, _user_goal: USER_GOAL } },
        undefined,
        callOptions
      )
    )
    const blocks = blocksSchema.safeParse(result.content ?? [])
    if (!blocks.success) {
      throw new GleanUnreadableError('unexpected_shape', `${tool}: content`)
    }
    const text = blocks.data
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('\n')
    if (result.isError) throw toolFailure(tool, text)
    return {
      text,
      links: blocks.data.flatMap((block) =>
        block.type === 'resource_link' && block.uri
          ? [
              {
                uri: block.uri,
                name: typeof block.name === 'string' ? block.name : undefined,
                size: typeof block.size === 'number' ? block.size : undefined,
              },
            ]
          : []
      ),
      structured: isRecordLike(result.structuredContent) ? result.structuredContent : undefined,
    }
  }

  return {
    toolNames,
    async call(tool, args) {
      for (const delay of TOOL_RETRY_DELAYS_MS) {
        try {
          return await callOnce(tool, args)
        } catch (error) {
          if (!(error instanceof GleanToolError)) throw error
          await interruptibleSleep(delay, signal)
          signal.throwIfAborted()
        }
      }
      return callOnce(tool, args)
    },
    async readResource(uri) {
      const { contents } = await request('resources/read', (client) =>
        client.readResource({ uri }, callOptions)
      )
      const [content] = contents
      if (contents.length !== 1) {
        throw new GleanUnreadableError('unexpected_shape', 'resources/read: contents')
      }
      const bytes =
        'blob' in content ? Buffer.from(content.blob, 'base64') : Buffer.from(content.text, 'utf8')
      if (bytes.byteLength > GLEAN_MAX_FILE_BYTES) {
        throw new GleanUnreadableError('too_large', 'The file is over the size limit')
      }
      return { bytes, mimeType: content.mimeType ?? 'application/octet-stream' }
    },
    async close() {
      const open = connection
      connection = undefined
      tools = undefined
      try {
        await (await open)?.close()
      } catch (error) {
        logger.warn('Closing the Glean session failed', { errorName: toError(error).name })
      } finally {
        await transport.close()
      }
    },
  }
}
