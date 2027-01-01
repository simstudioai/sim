import { slackFileDownloadUrl } from '@/lib/internal/slack/file-download'
import { collaboratorNames, oldestInstant } from '@/lib/knowledge/live/activity-page'
import { dateSortDirection, nativeText } from '@/lib/knowledge/live/dates'
import {
  documentExtension,
  extractDocumentText,
  MAX_FILE_TEXT_BYTES,
} from '@/lib/knowledge/live/file-text'
import {
  array,
  NATIVE_RESPONSE_MAX_BYTES,
  NativeSearchError,
  object,
  string,
} from '@/lib/knowledge/live/http'
import { joinMessages } from '@/lib/knowledge/live/pages'
import { permitsResources } from '@/lib/knowledge/live/policy'
import {
  slackConversationName,
  slackConversationUrl,
  slackPlainText,
} from '@/lib/knowledge/live/slack-format'
import {
  liveContributor,
  type NativeActivityEvent,
  type NativeActivityInput,
  type NativeActivityPage,
  type NativeClient,
  type NativeDocument,
  type NativePage,
  type NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { providerText } from '@/lib/knowledge/provider-text'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'
import { recordSearchProviderSignal } from '@/lib/knowledge/search/diagnostics'
import { formatFileSize, GENERIC_MIME_TYPES } from '@/lib/uploads/utils/file'
import { normalizeMimeType } from '@/lib/uploads/utils/mime'
import { fileBrowserMimeType, fileBrowserTypeLabel } from '@/lib/workspace-files/browser'

/** Slack's own label for an account whose name is unavailable. */
const SLACK_MEMBER = 'Slack member'
/** Time a file download may take before the read settles for the preview it already has. */
const FILE_DOWNLOAD_TIMEOUT_MS = 5_000
/** Bytes downloaded per format: markup roughly doubles a canvas's text. */
const MAX_FILE_DOWNLOAD_BYTES = {
  html: 2 * MAX_FILE_TEXT_BYTES,
  plain: MAX_FILE_TEXT_BYTES,
  pdf: NATIVE_RESPONSE_MAX_BYTES,
  docx: NATIVE_RESPONSE_MAX_BYTES,
} as const
/** Directory lookups one read may make; a DM or typical thread has only a few authors. */
const MAX_AUTHOR_LOOKUPS = 10

function slackResult(value: unknown) {
  const data = object(value)
  if (data.ok !== true) {
    const code = string(data.error)
    const rateLimited = code === 'ratelimited' || code === 'rate_limited'
    throw new NativeSearchError(
      rateLimited
        ? 'rate_limited'
        : code === 'missing_scope' || code === 'invalid_auth' || code === 'token_revoked'
          ? 'reconnect'
          : 'unavailable',
      code === 'missing_scope'
        ? 'Reconnect Slack with RTS search scopes. The Slack app must be internal or directory-approved for RTS.'
        : `Slack search is unavailable (${code || 'invalid response'}).`,
      undefined,
      undefined,
      rateLimited ? 'provider_rate_limited' : undefined
    )
  }
  return data
}

/**
 * Slack's rate limit on a search, told in Slack's terms so the caller paces its next search. Any
 * other failure, Sim's own request admission included, passes through unchanged.
 */
function slackSearchRefusal(error: unknown): never {
  if (!(error instanceof NativeSearchError) || error.diagnosticCode !== 'provider_rate_limited')
    throw error
  throw new NativeSearchError(
    error.status,
    `Slack rate limit reached: Slack allows each member about 10 searches a minute, and each page of results counts as one. ${
      error.retryAfterSeconds
        ? `Search Slack again in ${error.retryAfterSeconds} seconds.`
        : 'Wait about a minute before searching Slack again.'
    }`,
    error.retryAfterSeconds,
    error.httpStatus,
    error.diagnosticCode,
    error.providerMessages,
    error.refusedQuery
  )
}

/** Channels a search names in its status, so the client can filter on one with `in:<#ID>`. */
const MAX_LISTED_CHANNELS = 5

interface SlackChannel {
  id: string
  name: string
  archived: boolean
}

/**
 * Channels from an RTS response that the account's source settings let it search. The ID comes
 * from the permalink, as RTS channel results carry no ID field.
 */
function searchableChannels(data: Record<string, unknown>, input: NativeSearchInput) {
  return array(object(data.results).channels).flatMap((channel): SlackChannel[] => {
    const id = string(channel.permalink).match(/\/archives\/([CG][A-Z0-9]+)$/)?.[1]
    const name = string(channel.name)
    const archived = channel.is_archived === true
    if (!id || !name) return []
    if (input.policy && !permitsResources(input.policy, [id])) return []
    if (archived && input.policy?.includeArchived === false) return []
    return [{ id, name, archived }]
  })
}

const channelLabel = ({ id, name, archived }: SlackChannel) =>
  `#${name} (in:<#${id}>${archived ? ', archived' : ''})`

const CHANNEL_ACCESS =
  'Slack search covers only what the person whose account is connected can open in the workspace they connected: public channels, and private channels they are a member of. Adding an app to a channel does not change that.'

type ChannelFilter = { id: string } | { name: string }

/**
 * The channel a query and its modifiers filter to, as an `in:<#ID>` ID or an `in:#name` name without
 * a trailing period, or `several` when they hold any other `in:` filter too. A source limited to
 * selected channels adds an ID to each search it runs per channel and drops the notes of the empty
 * ones, so it gets no lookup.
 */
function filteredChannel(input: NativeSearchInput): ChannelFilter | 'several' | undefined {
  if (input.policy?.mode === 'selected') return undefined
  const text = [nativeText(input), input.native?.modifiers].join(' ')
  const ids = Array.from(
    text.matchAll(/(?:^|\s)in:<#([CG][A-Z0-9]+)(?:\|[^>]*)?>/g),
    ([, id]) => id
  )
  const names = Array.from(
    text.matchAll(/(?:^|\s)in:#([\p{L}\p{M}\p{N}_.-]*[\p{L}\p{M}\p{N}_-])/giu),
    ([, name]) => name.toLowerCase()
  )
  const found = ids.length + names.length
  if (!found) return undefined
  const filters = text.match(/(?:^|[\s,])in:(?=\S)/gi)?.length ?? 0
  if (filters > found || new Set(ids).size + new Set(names).size > 1) return 'several'
  return ids.length ? { id: ids[0] } : { name: names[0] }
}

/**
 * Slack does not document whether several `in:` filters widen or narrow a search, so an empty page
 * says nothing about any one of them.
 */
const SEVERAL_FILTERS_NOTE =
  'This search has several in: filters, and finding nothing does not show that any one channel is empty, missing or closed to the connected account. Search one channel at a time to check each.'

/**
 * Whether the channel a query filtered to can be searched, said when the query found nothing, since
 * RTS returns the same empty page for a quiet channel and one the member cannot see. A lookup that
 * fails says nothing rather than failing the search.
 */
async function channelFilterNote(
  client: NativeClient,
  input: NativeSearchInput,
  channelTypes: string[]
): Promise<string | undefined> {
  const filter = filteredChannel(input)
  if (!filter) return undefined
  if (filter === 'several') return SEVERAL_FILTERS_NOTE
  try {
    return 'id' in filter
      ? await channelIdNote(client, input, filter.id, channelTypes)
      : await channelNameNote(client, input, filter.name, channelTypes)
  } catch (error) {
    if (input.signal?.aborted) throw error
    recordSearchProviderSignal('slack.channel_lookup_failed')
    return undefined
  }
}

const quietChannelNote = (channel: SlackChannel) => {
  recordSearchProviderSignal('slack.channel_filter_exists')
  return `${channelLabel(channel)} exists; none of its messages matched this query and date window.`
}

/** Names only a channel this search covered; one the source settings hide is never confirmed. */
async function channelIdNote(
  client: NativeClient,
  input: NativeSearchInput,
  id: string,
  channelTypes: string[]
): Promise<string | undefined> {
  if (input.policy && !permitsResources(input.policy, [id])) return undefined
  const response = await client.json('/api/conversations.info', { query: { channel: id } })
  if (object(response).error === 'channel_not_found') {
    recordSearchProviderSignal('slack.channel_filter_missing')
    return `The connected Slack account cannot see channel ${id}, so none of its messages were searched. ${CHANNEL_ACCESS}`
  }
  const channel = object(slackResult(response).channel)
  const name = string(channel.name)
  const archived = channel.is_archived === true
  const type =
    channel.is_mpim === true
      ? 'mpim'
      : channel.is_private === true
        ? 'private_channel'
        : 'public_channel'
  if (channel.id !== id || !name || !channelTypes.includes(type)) return undefined
  if (archived && input.policy?.includeArchived === false) return undefined
  return quietChannelNote({ id, name, archived })
}

/** The lookup ranks channels by relevance, so a name it does not return may still be searchable. */
async function channelNameNote(
  client: NativeClient,
  input: NativeSearchInput,
  name: string,
  channelTypes: string[]
): Promise<string | undefined> {
  const data = slackResult(
    await client.json('/api/assistant.search.context', {
      body: {
        query: name,
        channel_types: channelTypes,
        include_archived_channels: input.policy?.includeArchived ?? true,
        content_types: ['channels'],
        limit: SLACK_PAGE_SIZE,
      },
    })
  )
  const channels = searchableChannels(data, input)
  const named = channels.find((channel) => channel.name.toLowerCase() === name)
  if (named) return quietChannelNote(named)
  const complete = !string(object(data.response_metadata).next_cursor)
  recordSearchProviderSignal(
    complete ? 'slack.channel_filter_missing' : 'slack.channel_filter_unresolved'
  )
  const similar = channels.slice(0, MAX_LISTED_CHANNELS).map(channelLabel).join(', ')
  return joinMessages([
    complete
      ? `Slack’s channel lookup did not return #${name}. It can miss channels, so search without the channel filter or with in:<#CHANNEL_ID> before treating it as missing. ${CHANNEL_ACCESS}`
      : '',
    similar ? `Channels with similar names: ${similar}.` : '',
  ])
}

/** Results one Real-time Search call returns at most. */
const SLACK_PAGE_SIZE = 20
/**
 * Real-time Search pages a search aimed at Slack reads to fill its limit. Each page counts
 * against the member's RTS rate limit of about 10 calls a minute.
 */
const MAX_SLACK_SEARCH_PAGES = 3
/**
 * Slack's `after:`/`before:` day modifiers are exclusive and read in the member's own zone
 * (UTC-12 to UTC+14), so each is widened by two days; the exact `after`/`before` timestamps sent
 * alongside still bound the results.
 */
const DAY_MODIFIER_MARGIN_MS = 2 * 86_400_000

/** The UTC day, as `YYYY-MM-DD`, of an instant shifted by `offsetMs`. */
const utcDay = (iso: string, offsetMs: number) =>
  new Date(Date.parse(iso) + offsetMs).toISOString().slice(0, 10)

/**
 * A search across every source reads one page, so Slack shares the result list with the other
 * sources. A Slack-scoped or native Slack search follows the cursor until it fills its limit.
 * A later page that fails keeps the earlier pages and returns the cursor it could not read,
 * unless the caller cancelled the search.
 */
export async function searchSlack(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  if (!input.scopes.includes('search:read.public'))
    throw new NativeSearchError(
      'reconnect',
      'Reconnect your Slack account to grant permission to search.'
    )
  const pages = input.native || input.filters?.source === 'slack' ? MAX_SLACK_SEARCH_PAGES : 1
  const person = await slackPersonModifier(client, input)
  const first = await searchSlackPage(client, input, input.native?.cursor, input.limit, person)
  /**
   * The key results are deduped on here and in the org merge, so a later page's repeats never
   * count toward the limit.
   */
  const seen = new Set<string>()
  const documents: NativeDocument[] = []
  const addNew = (page: NativeDocument[]) => {
    for (const document of page) {
      const key = document.dedupeKey || document.url || `${document.container}:${document.id}`
      if (seen.has(key)) continue
      seen.add(key)
      documents.push(document)
    }
  }
  addNew(first.documents)
  let nextCursor = first.nextCursor
  for (let page = 1; page < pages && nextCursor && documents.length < input.limit; page++) {
    try {
      const more = await searchSlackPage(
        client,
        input,
        nextCursor,
        input.limit - documents.length,
        person
      )
      addNew(more.documents)
      nextCursor = more.nextCursor
    } catch (error) {
      if (input.signal?.aborted) throw error
      return {
        documents,
        nextCursor,
        partial: true,
        message: joinMessages([
          first.message,
          error instanceof NativeSearchError
            ? error.message
            : 'Slack could not return more results.',
          'Continue with nextCursor for more.',
        ]),
      }
    }
  }
  return { documents, nextCursor, message: first.message }
}

/**
 * The modifier limiting a search to a person's messages: Slack resolves `me` itself, and anyone
 * else is looked up by email, which needs users:read.email.
 */
async function slackPersonModifier(
  client: NativeClient,
  input: NativeSearchInput
): Promise<string | undefined> {
  if (!input.involving) return undefined
  if (input.involving === 'me') return 'from:me'
  if (!input.scopes.includes('users:read.email'))
    throw new NativeSearchError(
      'reconnect',
      'Reconnect Slack to grant users:read.email, which finding a member by email requires.'
    )
  const data = object(
    await client.json('/api/users.lookupByEmail', {
      query: { email: input.involving },
      memo: true,
    })
  )
  if (string(data.error) === 'users_not_found')
    throw new NativeSearchError('unavailable', 'No Slack member has this email.')
  const id = string(object(slackResult(data).user).id)
  if (!/^[UW][A-Z0-9]+$/.test(id))
    throw new NativeSearchError('unavailable', 'Slack returned no member for this email.')
  return `from:<@${id}>`
}

/**
 * Messages the connected member posted, newest first: one Real-time Search page of `from:me`,
 * sorted by timestamp. A message inside a thread it did not start is a reply. File hits come from
 * a separately ordered collection, so they are left out; a shared file also posts a message.
 */
export async function slackActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  if (!input.scopes.includes('search:read.public'))
    throw new NativeSearchError(
      'reconnect',
      'Reconnect your Slack account to grant permission to search.'
    )
  const request: NativeSearchInput = {
    query: '',
    filters: {
      startDate: input.start,
      /** Inclusive end: Real-time Search's exclusive whole-second bound covers only its second. */
      endDate: new Date(Date.parse(input.end) + 1).toISOString(),
      sortBy: 'newest',
    },
    policy: input.policy,
    limit: SLACK_PAGE_SIZE,
    /** File hits come from a separately ordered collection, so none are requested. */
    scopes: input.scopes.filter((scope) => scope !== 'search:read.files'),
    signal: input.signal,
  }
  /**
   * Follows Real-time Search's cursor for up to {@link MAX_SLACK_SEARCH_PAGES} pages, within the
   * member's rate of about ten searches a minute. A later page that fails keeps the earlier ones;
   * the listing resumes below them on the next call.
   */
  const documents: NativeDocument[] = []
  let cursor: string | undefined
  let message: string | undefined
  for (let page = 0; page < MAX_SLACK_SEARCH_PAGES; page++) {
    try {
      const read = await searchSlackPage(
        client,
        request,
        cursor,
        Math.min(input.limit - documents.length, SLACK_PAGE_SIZE),
        'from:me',
        false
      )
      documents.push(...read.documents)
      cursor = read.nextCursor
    } catch (error) {
      if (!page || input.signal?.aborted) throw error
      message =
        error instanceof NativeSearchError && error.status === 'rate_limited'
          ? 'Slack rate-limited further reads; the next page continues where this one stopped.'
          : 'Slack could not return more messages; the next page continues where this one stopped.'
      break
    }
    if (!cursor || documents.length >= input.limit) break
  }
  const messages = documents.filter((document) => document.kind !== 'file')
  const counterparts = await slackCounterparts(client, messages)
  return {
    streams: [
      {
        events: messages.flatMap((document): NativeActivityEvent[] => {
          if (!document.modifiedAt) return []
          const people = document.container ? counterparts.get(document.container) : undefined
          const title = people?.length
            ? `${document.container?.startsWith('D') ? 'DM' : 'Group DM'} · ${people.join(', ')}`
            : undefined
          return [
            {
              document: title ? { ...document, title, containerName: title } : document,
              at: document.modifiedAt,
              action: document.threadId && document.threadId !== document.id ? 'replied' : 'sent',
              collaborators: people ?? [],
            },
          ]
        }),
        more: Boolean(cursor),
        scannedTo: oldestInstant(messages.map((document) => document.modifiedAt)),
      },
    ],
    ...(message ? { partial: true, message } : {}),
  }
}

/** Direct and group conversations whose members one activity page names. */
const MAX_COUNTERPART_CONVERSATIONS = 10
/** People one activity page names across those conversations. */
const MAX_COUNTERPART_PEOPLE = 20

/**
 * The other people in each direct or group conversation the member wrote in, by name, so a DM
 * reads as who it was with. A lookup Slack refuses, such as one the grant lacks the scope for,
 * leaves that conversation unnamed rather than failing the listing.
 */
async function slackCounterparts(
  client: NativeClient,
  messages: readonly NativeDocument[]
): Promise<Map<string, string[]>> {
  const conversations = [
    ...new Set(
      messages
        .filter(
          ({ container, title }) =>
            container && (container.startsWith('D') || title.startsWith('Group DM'))
        )
        .map(({ container }) => container as string)
    ),
  ].slice(0, MAX_COUNTERPART_CONVERSATIONS)
  const result = new Map<string, string[]>()
  if (!conversations.length) return result
  const ignoreRefusal = (error: unknown) => {
    if (error instanceof NativeSearchError) return undefined
    throw error
  }
  const me = string(
    object(await client.json('/api/auth.test', { memo: true }).catch(ignoreRefusal)).user_id
  )
  /** Without the member's own ID they would be named among the people they wrote to. */
  if (!me) return result
  const members = new Map<string, string[]>()
  await Promise.all(
    conversations.map(async (channel) => {
      const data = object(
        await client
          .json('/api/conversations.members', { query: { channel, limit: '20' } })
          .catch(ignoreRefusal)
      )
      if (data.ok !== true) return
      const ids = (Array.isArray(data.members) ? data.members : [])
        .map(string)
        .filter((id) => id && id !== me)
      if (ids.length) members.set(channel, ids)
    })
  )
  const people = [...new Set([...members.values()].flat())].slice(0, MAX_COUNTERPART_PEOPLE)
  const names = new Map<string, string>()
  await Promise.all(
    people.map(async (user) => {
      const name = await slackUserName(client, user)
      if (name) names.set(user, name)
    })
  )
  for (const [channel, ids] of members) {
    const named = ids.flatMap((id) => {
      const name = names.get(id)
      return name ? [name] : []
    })
    if (named.length) result.set(channel, collaboratorNames(named))
  }
  return result
}

async function searchSlackPage(
  client: NativeClient,
  input: NativeSearchInput,
  cursor: string | undefined,
  limit: number,
  person: string | undefined,
  /** Surrounding messages in each result's text; activity wants only the member's own words. */
  context = true
): Promise<NativePage> {
  const channels = [
    ['public_channel', 'search:read.public'],
    ['private_channel', 'search:read.private'],
    ['mpim', 'search:read.mpim'],
    ['im', 'search:read.im'],
  ]
    .filter(
      ([type, scope]) =>
        input.scopes.includes(scope) &&
        (input.policy?.includeDirectMessages !== false || !['im', 'mpim'].includes(type))
    )
    .map(([type]) => type)
  const dates = nativeDateBounds(input)
  const dateModifiers = [
    dates.start ? `after:${utcDay(dates.start, -DAY_MODIFIER_MARGIN_MS)}` : '',
    dates.end ? `before:${utcDay(dates.end, DAY_MODIFIER_MARGIN_MS)}` : '',
  ]
    .filter(Boolean)
    .join(' ')
  const modifiers = [input.native?.modifiers, person, dateModifiers].filter(Boolean).join(' ')
  /**
   * Channels match on name, topic and purpose, so only a query with text lists them, once; a
   * person's messages are never a channel.
   */
  const listChannels = Boolean(nativeText(input)) && !cursor && !person
  const direction = dateSortDirection(input.filters)
  const data = await client
    .json('/api/assistant.search.context', {
      body: {
        query: [nativeText(input) || dateModifiers, input.native?.modifiers, person]
          .filter(Boolean)
          .join(' '),
        channel_types: channels,
        include_archived_channels: input.policy?.includeArchived ?? true,
        content_types: [
          'messages',
          ...(input.scopes.includes('search:read.files') ? ['files'] : []),
          ...(listChannels ? ['channels'] : []),
        ],
        include_context_messages: context,
        limit: Math.min(limit, SLACK_PAGE_SIZE),
        ...(dates.start ? { after: Math.floor(Date.parse(dates.start) / 1000) - 1 } : {}),
        ...(dates.end ? { before: Math.ceil(Date.parse(dates.end) / 1000) } : {}),
        ...(direction ? { sort: 'timestamp', sort_dir: direction } : {}),
        ...(cursor ? { cursor } : {}),
        ...(input.native?.termClauses ? { term_clauses: input.native.termClauses } : {}),
        ...(modifiers ? { modifiers } : {}),
        ...(input.native?.keywordOnly || !nativeText(input)
          ? { disable_semantic_search: true }
          : {}),
      },
    })
    .then(slackResult)
    .catch(slackSearchRefusal)
  const messages = array(object(data.results).messages)
  const users = new Map<string, string>()
  for (const message of messages) {
    const context = object(message.context_messages)
    for (const [id, name] of [
      [string(message.author_user_id), string(message.author_name)],
      ...[...array(context.before), ...array(context.after)].map((m) => [
        string(m.user_id),
        string(m.author_name),
      ]),
    ])
      if (id && name && !users.has(id)) users.set(id, name)
  }
  const documents = messages.map((message): NativeDocument => {
    const context = object(message.context_messages)
    const before = array(context.before)
    const after = array(context.after)
    /** Surrounding messages come from several people, so each line names its author. */
    const line = (author: string, text: string) =>
      before.length || after.length ? `${author || SLACK_MEMBER}: ${text}` : text
    const contextLine = (m: Record<string, unknown>) => {
      const contextText = slackPlainText(string(m.text) || string(m.content), users)
      return (
        contextText &&
        line(string(m.author_name) || users.get(string(m.user_id)) || '', contextText)
      )
    }
    const text = slackPlainText(string(message.content), users)
    const ts = string(message.message_ts)
    const timestamp = Number(ts) * 1000
    return {
      id: ts,
      ...(string(message.thread_ts) ? { threadId: string(message.thread_ts) } : {}),
      container: string(message.channel_id),
      title: slackConversationName(string(message.channel_name), string(message.channel_id)),
      containerName: slackConversationName(
        string(message.channel_name),
        string(message.channel_id)
      ),
      containerUrl: slackConversationUrl(string(message.permalink), string(message.channel_id)),
      url: string(message.permalink),
      content: [
        ...before.map(contextLine),
        text &&
          line(
            string(message.author_name) || users.get(string(message.author_user_id)) || '',
            text
          ),
        ...after.map(contextLine),
      ]
        .filter(Boolean)
        .join('\n'),
      author: string(message.author_name),
      contributors: liveContributor('author', {
        name: string(message.author_name),
        providerUserId: string(message.author_user_id),
      }),
      ...(Number.isFinite(timestamp) && timestamp > 0
        ? { modifiedAt: new Date(timestamp).toISOString() }
        : {}),
    }
  })
  for (const file of array(object(data.results).files)) {
    const updated = Number(file.date_updated ?? file.date_created) * 1000
    documents.push({
      id: string(file.file_id),
      kind: 'file',
      title: string(file.title),
      url: string(file.permalink),
      content: slackFileHitContent(file, users),
      author: string(file.author_name),
      // A canvas is written in Slack; any other file was posted there.
      contributors: liveContributor(
        slackHitType(file).mimetype === SLACK_CANVAS_MIME ? 'author' : 'sharer',
        { name: string(file.author_name), providerUserId: string(file.author_user_id) }
      ),
      ...(Number.isFinite(updated) && updated > 0
        ? { modifiedAt: new Date(updated).toISOString() }
        : {}),
    })
  }
  const listed = listChannels ? searchableChannels(data, input).slice(0, MAX_LISTED_CHANNELS) : []
  if (listed.length) recordSearchProviderSignal('slack.channels_listed', listed.length)
  const nextCursor = string(object(data.response_metadata).next_cursor) || undefined
  /** Only a search with no result on any page can say what its channel filter matched. */
  const empty = !documents.length && !cursor && !nextCursor
  return {
    documents,
    nextCursor,
    message: joinMessages([
      `Slack RTS searches ${channels.join(', ')} with your user token. Semantic matching depends on your Slack plan; date ordering uses keyword retrieval. Message timestamps are posting dates; edits may not be reflected in date filtering.`,
      listed.length ? `Channels matching the query: ${listed.map(channelLabel).join(', ')}.` : '',
      empty ? await channelFilterNote(client, input, channels) : '',
    ]),
  }
}

const SLACK_CANVAS_MIME = 'application/vnd.slack-docs'

type SlackFileFormat = 'html' | 'plain' | 'pdf' | 'docx'

/** How a file's full text can be read, or undefined when Slack offers only its preview. */
function slackFileFormat(file: Record<string, unknown>): SlackFileFormat | undefined {
  const mimetype = normalizeMimeType(string(file.mimetype))
  if (
    string(file.filetype) === 'quip' ||
    mimetype === SLACK_CANVAS_MIME ||
    mimetype === 'text/html'
  )
    return 'html'
  if (mimetype.startsWith('text/') || mimetype === 'application/json') return 'plain'
  return documentExtension(mimetype)
}

/** Whether a read downloads a file of this size; an unreported size is tried and capped while reading. */
function withinDownloadLimit(format: SlackFileFormat, size: unknown): boolean {
  return !(Number(size) > MAX_FILE_DOWNLOAD_BYTES[format])
}

const SLACK_FILE_LABELS: Readonly<Record<string, string>> = {
  [SLACK_CANVAS_MIME]: 'Canvas',
  'application/vnd.slack-list': 'List',
}

/**
 * Slack filetypes that are not the file extension of their MIME type. Slack may serve XML and YAML
 * as plain text, so their filetype alone does not settle whether a read returns them.
 */
const SLACK_FILETYPE_MIME: ReadonlyMap<string, string> = new Map([
  ['quip', SLACK_CANVAS_MIME],
  ['text', 'text/plain'],
  ['markdown', 'text/markdown'],
  ['xml', 'application/octet-stream'],
  ['yaml', 'application/octet-stream'],
])

/** Slack filetypes of binary formats Sim has no MIME type for, so they don't pass as unidentified. */
const SLACK_BINARY_FILETYPES: ReadonlySet<string> = new Set([
  'ai',
  'apk',
  'dotx',
  'eps',
  'epub',
  'fla',
  'flv',
  'gdoc',
  'gdraw',
  'gpres',
  'gsheet',
  'gzip',
  'indd',
  'keynote',
  'mpg',
  'numbers',
  'odg',
  'odi',
  'odp',
  'ods',
  'odt',
  'ogv',
  'pages',
  'psd',
  'qtz',
  'sketch',
  'swf',
  'tar',
  'wmv',
  'xlsb',
  'xlsm',
  'xltx',
])

/** Slack filetypes that say nothing about a file's type. */
const SLACK_UNTYPED: ReadonlySet<string> = new Set(['auto', 'binary'])

/**
 * A search hit's MIME type and label. Slack documents `file_type` only by example, so it is read
 * as either a MIME type or a filetype such as `pdf`. A title is not a filename, so it never
 * supplies a type.
 */
function slackHitType(file: Record<string, unknown>) {
  const given = normalizeMimeType(string(file.file_type))
  const declared = !given || SLACK_UNTYPED.has(given) ? 'application/octet-stream' : given
  const filename = declared.includes('/') ? '' : `file.${declared}`
  const mimetype = filename
    ? (SLACK_FILETYPE_MIME.get(declared) ?? fileBrowserMimeType('', filename))
    : declared
  const label = SLACK_FILE_LABELS[mimetype] ?? fileBrowserTypeLabel(mimetype, filename)
  return {
    mimetype,
    label: label && label !== mimetype ? label : 'File',
    named: Boolean(filename),
    binary: SLACK_BINARY_FILETYPES.has(declared),
  }
}

/** Whether reading a search hit can return its text, as far as its type and size tell. */
function slackReadingNote(
  { mimetype, named, binary }: ReturnType<typeof slackHitType>,
  size: unknown
) {
  const format = slackFileFormat({ mimetype })
  if (!format && (binary || !GENERIC_MIME_TYPES.has(mimetype)))
    return 'Its contents cannot be read here; open the source.'
  if (size === 0) return 'The file is empty.'
  /** A hit Slack names no type for may be a document; one it names, such as `yaml`, is not. */
  if (!withinDownloadLimit(format ?? (named ? 'plain' : 'pdf'), size))
    return 'Too large to read in full here; open the source.'
  if (format) return 'Reading it can return its full text.'
  return withinDownloadLimit('plain', size)
    ? 'Reading it may return its text.'
    : 'Reading it may return its text if it is a PDF or Word document.'
}

/**
 * Slack search returns only a file's title, repeated as its content. A hit says what the file is
 * and whether reading it can return its text, so a reader can tell which files to open.
 */
function slackFileHitContent(file: Record<string, unknown>, users: Map<string, string>): string {
  const type = slackHitType(file)
  const summary = [
    type.label,
    typeof file.size === 'number' && file.size >= 0
      ? formatFileSize(file.size, { includeBytes: true })
      : '',
  ]
    .filter(Boolean)
    .join(', ')
  const text = slackPlainText(string(file.content), users)
  return [
    `${summary}. ${slackReadingNote(type, file.size)}`,
    text === string(file.title) ? '' : text,
  ]
    .filter(Boolean)
    .join('\n')
}

const BYTE_ORDER_MARKS = [
  [[0xef, 0xbb, 0xbf], 'utf-8'],
  [[0xff, 0xfe], 'utf-16le'],
  [[0xfe, 0xff], 'utf-16be'],
] as const

/**
 * Decodes downloaded text strictly: a byte-order mark wins, then the declared charset, then UTF-8.
 * Bytes invalid in that charset, or text holding NULs (UTF-16 without a mark), are unreadable.
 */
function decodeFileText(bytes: Buffer, mimetype: string): string | undefined {
  const charset = /;\s*charset="?([\w.:-]+)"?/i.exec(mimetype)?.[1]
  const label =
    BYTE_ORDER_MARKS.find(([mark]) => mark.every((byte, index) => bytes[index] === byte))?.[1] ??
    charset ??
    'utf-8'
  let text: string
  try {
    text = new TextDecoder(label, { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
  return text.includes('\u0000') ? undefined : text
}

/**
 * The full text of a file Slack hosts: canvases as HTML, snippets and text files as text, PDF and
 * DOCX extracted, from Slack's download URL when it has one. The token only goes to Slack's file
 * host. Short of the caller aborting, any failure (denial, redirect, size limit, unreadable bytes,
 * slow download) leaves the read with its preview and a reason when one applies.
 */
async function slackFileText(
  client: NativeClient,
  file: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ text: string } | { unavailable?: string }> {
  const format = slackFileFormat(file)
  if (!format || !withinDownloadLimit(format, file.size)) return {}
  const source = slackFileDownloadUrl(file)
  if (!source) return {}
  const timeout = AbortSignal.timeout(FILE_DOWNLOAD_TIMEOUT_MS)
  const download = signal ? AbortSignal.any([signal, timeout]) : timeout
  const request = { service: 'slackFiles', signal: download } as const
  const query = Object.fromEntries(source.searchParams)
  try {
    const bytes = await client.bytes(source.pathname, query, request)
    if (format === 'pdf' || format === 'docx')
      return { text: await extractDocumentText(bytes, format, download) }
    const decoded = decodeFileText(bytes, string(file.mimetype))
    const text = decoded && providerText(decoded, format)
    return text && Buffer.byteLength(text, 'utf8') <= MAX_FILE_TEXT_BYTES ? { text } : {}
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof NativeSearchError)) return {}
    // files.info already accepted this token, so reconnecting would not change a refused file.
    return {
      unavailable:
        error.status === 'reconnect' && (error.httpStatus === 401 || error.httpStatus === 403)
          ? "Slack did not serve this file's contents to your account. Open the source."
          : error.message,
    }
  }
}

export async function readSlack(
  client: NativeClient,
  id: string,
  channel?: string,
  kind?: string,
  threadId?: string,
  signal?: AbortSignal
): Promise<NativeDocument> {
  if (kind === 'file') {
    if (!/^F[A-Z0-9]+$/.test(id))
      throw new NativeSearchError('unavailable', 'Invalid Slack file reference.')
    const data = slackResult(await client.json('/api/files.info', { query: { file: id } }))
    const file = object(data.file)
    const full = await slackFileText(client, file, signal)
    if (!('text' in full)) recordSearchProviderSignal('slack.file_preview')
    return {
      id,
      kind,
      title: string(file.title),
      url: string(file.permalink),
      content:
        'text' in full
          ? full.text
          : [
              full.unavailable && `Full text unavailable: ${full.unavailable}`,
              `File preview (open the source for full contents):\n${string(file.preview_plain_text) || string(file.preview) || string(file.title)}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
    }
  }
  if (
    !channel ||
    !/^\d+\.\d+$/.test(id) ||
    (threadId && !/^\d+\.\d+$/.test(threadId)) ||
    !/^[A-Z0-9]+$/.test(channel)
  )
    throw new NativeSearchError('unavailable', 'Invalid Slack message reference.')
  const thread = await readSlackThread(client, channel, id, threadId, signal)
  const [link, authors] = await Promise.all([
    client.json('/api/chat.getPermalink', { query: { channel, message_ts: id } }).then(slackResult),
    slackAuthorNames(client, thread.messages),
  ])
  const line = (m: Record<string, unknown>) =>
    `${authors.get(string(m.user)) || string(m.username) || SLACK_MEMBER}: ${slackPlainText(string(m.text), authors)}`
  const coverage = (omitted: string[]) =>
    omitted.length
      ? [`Coverage incomplete: ${omitted.join('; ')}. Open the source for the remaining messages.`]
      : []
  return {
    id,
    container: channel,
    threadId,
    title: 'Slack conversation',
    containerName: 'Slack conversation',
    containerUrl: slackConversationUrl(string(link.permalink), channel),
    url: string(link.permalink),
    modifiedAt: new Date(Number(id) * 1000).toISOString(),
    /**
     * A reply read with its thread is quoted first, so the first window holds it however long the
     * thread, and marked where it sits. Each window reads the thread again and slices the same
     * offsets, so what a read leaves out is said where it is left out, never ahead of text another
     * window's read would place differently.
     */
    content: [
      ...(thread.requested ? [`Requested message: ${line(thread.requested)}`, ''] : []),
      ...thread.messages.flatMap((m, index) => [
        ...(index === thread.gap?.at ? coverage([thread.gap.note]) : []),
        `${m === thread.requested ? '[Requested message] ' : ''}${line(m)}`,
      ]),
      ...coverage(thread.omitted),
    ].join('\n'),
  }
}

/**
 * Pages of a thread one read follows. Each window of a long read reads the thread again, so a few
 * pages keep paging through it well inside the Tier 3 rate (50+ calls a minute) that
 * `conversations.replies` has for the internal and Marketplace apps Real-time Search requires.
 */
const MAX_THREAD_PAGES = 3
/** Messages per `conversations.replies` page, as a read has always requested. */
const THREAD_PAGE_SIZE = '100'

interface SlackThreadPage {
  messages: Record<string, unknown>[]
  /** Slack has more messages after this page, whether or not it returned a cursor to them. */
  more: boolean
  cursor?: string
}

async function slackThreadPage(
  client: NativeClient,
  query: Record<string, string>
): Promise<SlackThreadPage> {
  const data = slackResult(
    await client.json('/api/conversations.replies', {
      query: { ...query, limit: THREAD_PAGE_SIZE },
    })
  )
  const cursor = string(object(data.response_metadata).next_cursor) || undefined
  return {
    messages: array(data.messages),
    more: data.has_more === true || Boolean(cursor),
    ...(cursor ? { cursor } : {}),
  }
}

/**
 * Says which part of a thread a failed page left out, and why.
 * @throws the error itself on cancellation or a grant Slack no longer accepts, which fail the read
 * as they would on its first request.
 */
function unreadPart(part: string, error: unknown, signal: AbortSignal | undefined): string {
  if (signal?.aborted || (error instanceof NativeSearchError && error.status === 'reconnect'))
    throw error
  const reason = !(error instanceof NativeSearchError)
    ? 'Slack did not respond'
    : error.status === 'rate_limited'
      ? 'Slack rate-limited the request'
      : error.message.replace(/\.$/, '')
  return `${part} could not be read: ${reason}`
}

/** A thread read, with what it left out. */
interface SlackThread {
  messages: Record<string, unknown>[]
  /** Messages left out after the thread's first pages, ahead of the requested reply at `at`. */
  gap?: { at: number; note: string }
  /** What the read left out after its last message. */
  omitted: string[]
  /** The requested message, when it is not the thread's first. */
  requested?: Record<string, unknown>
}

/**
 * The thread a message belongs to, from its first message. Slack can answer a reply's timestamp
 * with only that reply, or only part of its thread, so a reply read without its thread's timestamp
 * is always read again from the `thread_ts` Slack reports for it, in the same channel; a thread
 * Slack will not return from its first message fails the read rather than standing in for it. The
 * thread is read for up to {@link MAX_THREAD_PAGES} pages; a requested reply past them is added
 * with the replies after it. A cap or a later page Slack does not return keeps what was read and
 * says so.
 */
async function readSlackThread(
  client: NativeClient,
  channel: string,
  id: string,
  threadId: string | undefined,
  signal: AbortSignal | undefined
): Promise<SlackThread> {
  let ts = threadId ?? id
  const start = await slackThreadPage(client, { channel, ts })
  if (!start.messages.length)
    throw new NativeSearchError('unavailable', 'The message is no longer accessible.')
  const omitted: string[] = []
  let gap: SlackThread['gap']
  const anchor = start.messages.find((message) => string(message.ts) === id)
  const root = threadId ?? (string(anchor?.thread_ts) || id)
  let page = start
  if (root !== ts) {
    page = await slackThreadPage(client, { channel, ts: root })
    ts = root
  }
  /** Keyed by timestamp, which every Slack message has, so a message on two pages is kept once. */
  const messages = new Map<string, Record<string, unknown>>()
  const add = (rows: Record<string, unknown>[]) => {
    for (const row of rows) if (!messages.has(string(row.ts))) messages.set(string(row.ts), row)
  }
  add(page.messages)
  const cursors = new Set<string>()
  let capped = false
  let failure: unknown
  for (let pages = 1; page.more; pages++) {
    if (!page.cursor || cursors.has(page.cursor) || pages >= MAX_THREAD_PAGES) {
      capped = true
      break
    }
    cursors.add(page.cursor)
    try {
      page = await slackThreadPage(client, { channel, ts, cursor: page.cursor })
    } catch (error) {
      omitted.push(unreadPart("the thread's later messages", error, signal))
      failure = error
      break
    }
    add(page.messages)
  }
  const read = messages.size
  if (!messages.has(id)) {
    /** Past the cap the requested reply is read on its own; after a failed page it is not retried. */
    let later: SlackThreadPage | undefined
    if (capped)
      try {
        later = await slackThreadPage(client, { channel, ts, oldest: id, inclusive: 'true' })
      } catch (error) {
        const part = unreadPart('the replies after the requested reply', error, signal)
        failure = error
        if (anchor) omitted.push(part)
      }
    /** Said in the same place however the pages before the requested reply ran out. */
    const skipped = {
      at: read,
      note: `messages between the first ${read} and the requested reply are left out`,
    }
    if (later?.messages.some((message) => string(message.ts) === id)) {
      gap = skipped
      add(later.messages)
      if (later.more) omitted.push('the thread continues after the messages read here')
      capped = false
    } else if (anchor) {
      if (capped || failure !== undefined) gap = skipped
      add([anchor])
    } else {
      /** Without the message, a thread named by the reference alone is not shown in its place. */
      throw failure ?? new NativeSearchError('unavailable', 'The message is no longer accessible.')
    }
  }
  if (capped) omitted.push(`the thread has more than the ${read} messages read here`)
  const rows = [...messages.values()]
  const requested = messages.get(id)
  return {
    messages: rows,
    omitted,
    ...(gap ? { gap } : {}),
    ...(requested && rows[0] !== requested ? { requested } : {}),
  }
}

/**
 * A Slack member's display name, or undefined when Slack refuses the lookup. Each member is read
 * once per client.
 */
async function slackUserName(client: NativeClient, user: string): Promise<string | undefined> {
  const data = object(
    await client
      .json('/api/users.info', { query: { user }, memo: true })
      .catch((error: unknown) => {
        if (error instanceof NativeSearchError) return undefined
        throw error
      })
  )
  if (data.ok !== true) return undefined
  const profile = object(object(data.user).profile)
  return (
    string(profile.display_name) ||
    string(profile.real_name) ||
    string(object(data.user).real_name) ||
    undefined
  )
}

/**
 * Names the authors of read messages. conversations.replies identifies them only by user ID,
 * so names come from an embedded profile when present, else users.info (users:read). A name
 * that cannot be looked up keeps the generic label rather than failing the read.
 */
async function slackAuthorNames(
  client: NativeClient,
  messages: Record<string, unknown>[]
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  for (const message of messages) {
    const profile = object(message.user_profile)
    const name = string(profile.display_name) || string(profile.real_name)
    if (string(message.user) && name) names.set(string(message.user), name)
  }
  const unresolved = [
    ...new Set(messages.map((message) => string(message.user)).filter(Boolean)),
  ].filter((user) => !names.has(user))
  await Promise.all(
    unresolved.slice(0, MAX_AUTHOR_LOOKUPS).map(async (user) => {
      const name = await slackUserName(client, user)
      if (name) names.set(user, name)
    })
  )
  return names
}
