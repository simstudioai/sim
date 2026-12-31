import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { type BackoffOptions, backoffWithJitter } from '@sim/utils/retry'
import { z } from 'zod'
import { createConcurrencyLimit } from '@/lib/core/utils/concurrency'
import {
  createGleanTransientError,
  GleanGoneError,
  GleanTokenFailure,
  GleanToolError,
  GleanUnreadableError,
} from '@/lib/glean/errors'
import { once } from '@/lib/glean/once'
import { gleanTokenFrom, type GleanTokens } from '@/lib/glean/token'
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
  | 'memory'

/**
 * What a tool that can also write is always called with, over whatever the caller asks: Glean's
 * memory tool adds, changes and deletes memories too, and has no read-only twin.
 */
const READ_ONLY_ARGUMENTS: { [T in GleanReadTool]?: Record<string, unknown> } = {
  memory: { action: 'read' },
}

/** Glean requires a stated purpose with every call, and shows it to its admins. */
const USER_GOAL = 'Import into Sim'
/** Longer than one request's budget, so the transport's own answer arrives first. */
const CALL_TIMEOUT_MS = GLEAN_REQUEST_BUDGET_MS + 30_000
const MAX_TOOL_PAGES = 50
/** Times a failed tool is called. The transport retries failed requests itself. */
const MAX_TOOL_ATTEMPTS = 3
const TOOL_RETRY_WAIT: BackoffOptions = { baseMs: 1_000, maxMs: 3_000 }

const LARGE_FILE_BYTES = 5 * 1024 * 1024
/** A file is in memory several times over while its reply is taken apart: one at a time, then. */
const readLargeFile = createConcurrencyLimit(1)

const RATE_LIMITED = /rate.?limit|too many requests|\b429\b/i
const GONE =
  /(?:\b|_)not[ _]found\b|\b(?:does(?: not|n't) exist|no longer exists|(?:was|been) deleted)\b/i
const BAD_ARGUMENTS = /parameter extraction failed|invalid (?:arguments|params)/i

const blocksSchema = z.array(
  z.looseObject({ type: z.string(), text: z.string().optional(), uri: z.string().optional() })
)

export interface GleanToolAnswer {
  text: string
  /** The links to files that came with the answer. */
  links: { uri: string; name?: string; size?: number }[]
}

interface GleanResource {
  bytes: Uint8Array
  mimeType: string
}

interface GleanCallOptions {
  /** The call looks one item up, so "not found" is about the item and nothing else. */
  looksUpItem?: boolean
}

export interface GleanMcp {
  /** The names of the tools the tenant's server lists for this person. */
  toolNames(): Promise<ReadonlySet<string>>
  call(
    tool: GleanReadTool,
    args: Record<string, unknown>,
    options?: GleanCallOptions
  ): Promise<GleanToolAnswer>
  readResource(link: {
    uri: string
    size?: number
    /** Whether a file without bytes is one, rather than a file whose bytes did not come. */
    mayBeEmpty?: boolean
  }): Promise<GleanResource>
  close(): Promise<void>
}

/** What a tool's failure text says. Glean has no codes for this, only wording. */
function toolFailure(tool: string, message: string, { looksUpItem }: GleanCallOptions = {}): Error {
  if (RATE_LIMITED.test(message)) return new GleanToolError(tool, 'rate_limit')
  if (BAD_ARGUMENTS.test(message)) {
    return new GleanUnreadableError('unexpected_shape', `${tool}: Glean refused the arguments`)
  }
  if (looksUpItem && GONE.test(message) && !/\btool\b/i.test(message)) {
    return new GleanGoneError()
  }
  return new GleanToolError(tool, 'provider_unavailable')
}

/** @throws {GleanUnreadableError} `unexpected_shape`, naming the field that was missing or wrong. */
export function checkGleanAnswer<T>(source: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload)
  if (parsed.success) return parsed.data
  const field = parsed.error.issues[0]?.path.join('.') || 'the answer'
  throw new GleanUnreadableError('unexpected_shape', `${source}: ${field}`)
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
  let payload: unknown
  try {
    payload = decodeToon(answer.text)
  } catch (error) {
    if (!(error instanceof ToonDecodeError)) throw error
    throw new GleanUnreadableError('unexpected_shape', `${tool}: the answer's format`)
  }
  return checkGleanAnswer(tool, schema, payload)
}

function notOffered(name: string): GleanUnreadableError {
  return new GleanUnreadableError('toolset_disabled', `Glean's MCP server does not offer ${name}`)
}

export function createGleanMcp(options: {
  tokens: GleanTokens
  userId: string
  signal: AbortSignal
}): GleanMcp {
  const { tokens, signal } = options
  const transport = createGleanTransport(options)
  let connection: Promise<Client> | undefined

  /**
   * Without the session's signal: the SDK never takes its listener off it again, and each one holds
   * on to a whole answer. The transport ends its requests when the signal does.
   */
  const callOptions = { timeout: CALL_TIMEOUT_MS }

  const connect = async (): Promise<Client> => {
    const { mcpServerUrl } = await gleanTokenFrom(tokens.getToken(signal))
    const client = new Client({ name: 'sim-platform', version: '1.0.0' }, { capabilities: {} })
    // No `authProvider`: the SDK would answer an outage during a refresh with "sign in again".
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpServerUrl), { fetch: transport.fetch }),
      callOptions
    )
    return client
  }

  const connected = (): Promise<Client> => {
    connection ??= connect().catch((error: unknown) => {
      connection = undefined
      throw error
    })
    return connection
  }

  /** Protocol errors carry the same wording as tool errors; timeouts and drops are outages. */
  const describeFailure = (name: string, error: unknown, options?: GleanCallOptions): unknown => {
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
        return notOffered(name)
      default:
        return toolFailure(name, error.message, options)
    }
  }

  /** A 404 from a connected server means it dropped the session, which a new one replaces. */
  const request = async <T>(
    name: string,
    run: (client: Client) => Promise<T>,
    options?: GleanCallOptions
  ): Promise<T> => {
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
        throw describeFailure(name, error, options)
      }
    }
  }

  const toolNames = once(() =>
    request('tools/list', async (client): Promise<ReadonlySet<string>> => {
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
  )

  const callOnce = async (
    tool: GleanReadTool,
    args: Record<string, unknown>,
    options?: GleanCallOptions
  ): Promise<GleanToolAnswer> => {
    if (!(await toolNames()).has(tool)) throw notOffered(tool)
    const result = await request(
      tool,
      (client) =>
        client.callTool(
          {
            name: tool,
            arguments: { ...args, ...READ_ONLY_ARGUMENTS[tool], _user_goal: USER_GOAL },
          },
          undefined,
          callOptions
        ),
      options
    )
    const blocks = blocksSchema.safeParse(result.content ?? [])
    if (!blocks.success) {
      throw new GleanUnreadableError('unexpected_shape', `${tool}: content`)
    }
    const text = blocks.data
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('\n')
    if (result.isError) throw toolFailure(tool, text, options)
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
    }
  }

  const fileTooLarge = () =>
    new GleanUnreadableError('too_large', 'The file is over the size limit')

  const readFile = async (uri: string, mayBeEmpty: boolean): Promise<GleanResource> => {
    const { contents } = await request('resources/read', (client) =>
      client.readResource({ uri }, callOptions)
    )
    const [content] = contents
    if (contents.length !== 1) {
      throw new GleanUnreadableError('unexpected_shape', 'resources/read: contents')
    }
    const bytes =
      'blob' in content ? Buffer.from(content.blob, 'base64') : Buffer.from(content.text, 'utf8')
    if (bytes.byteLength > GLEAN_MAX_FILE_BYTES) throw fileTooLarge()
    if (bytes.byteLength === 0 && !mayBeEmpty) {
      throw new GleanUnreadableError('unexpected_shape', 'resources/read: contents')
    }
    return { bytes, mimeType: content.mimeType ?? 'application/octet-stream' }
  }

  return {
    toolNames,
    async call(tool, args, options) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await callOnce(tool, args, options)
        } catch (error) {
          if (!(error instanceof GleanToolError) || attempt === MAX_TOOL_ATTEMPTS) throw error
          await interruptibleSleep(backoffWithJitter(attempt, null, TOOL_RETRY_WAIT), signal)
          signal.throwIfAborted()
        }
      }
    },
    async readResource({ uri, size, mayBeEmpty = false }) {
      if (size !== undefined && size > GLEAN_MAX_FILE_BYTES) throw fileTooLarge()
      // One whose size Glean leaves out may be as large as any.
      const isLarge = size === undefined || size > LARGE_FILE_BYTES
      const read = () => readFile(uri, mayBeEmpty)
      return isLarge ? readLargeFile(read) : read()
    },
    async close() {
      const open = connection
      connection = undefined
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
