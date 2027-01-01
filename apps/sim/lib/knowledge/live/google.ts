import { mapWithConcurrency } from '@sim/utils/concurrency'
import { toArray } from '@sim/utils/object'
import { compareStrings, truncate } from '@sim/utils/string'
import { zonedWallClockToUtc } from '@sim/utils/timezone'
import { LRUCache } from 'lru-cache'
import { collaboratorNames, oldestInstant } from '@/lib/knowledge/live/activity-page'
import {
  dateSortDirection,
  hasDateBounds,
  inSourceDateOrder,
  nativeText,
} from '@/lib/knowledge/live/dates'
import { readDiscussionSection } from '@/lib/knowledge/live/discussion'
import { driveDownloadExtension, readDriveFileContent } from '@/lib/knowledge/live/drive-content'
import {
  array,
  googleDownloadRefusal,
  NATIVE_DOCUMENT_BODY_TIMEOUT_MS,
  NativeSearchError,
  object,
  segment,
  string,
  withRequestSignal,
} from '@/lib/knowledge/live/http'
import { mailAddress, mailParticipants } from '@/lib/knowledge/live/mail-headers'
import { interleaveByRank } from '@/lib/knowledge/live/pages'
import { permitsResources } from '@/lib/knowledge/live/policy'
import {
  type LiveContributor,
  liveContributor,
  type NativeActivityEvent,
  type NativeActivityInput,
  type NativeActivityPage,
  type NativeClient,
  type NativeDocument,
  type NativePage,
  type NativeReadOptions,
  type NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { providerText } from '@/lib/knowledge/provider-text'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'
import { withoutStopwords } from '@/lib/knowledge/search/text-match'

const DRIVE_FIELDS =
  'id,name,mimeType,webViewLink,description,modifiedTime,owners(displayName,emailAddress,me),capabilities(canDownload)'
/** The last editor, which only an expert search asks for. */
const DRIVE_CONTRIBUTOR_FIELDS = ',lastModifyingUser(displayName,emailAddress)'
const GOOGLE_NATIVE_MIME = 'application/vnd.google-apps.'
/**
 * The names Google gives a meeting's generated files, which Meet files under its organizer: Gemini
 * notes (`… - Notes by Gemini`), and a transcript or recording named for the meeting's start
 * (`Weekly sync (2026-11-02 09:00 GMT-8) - Transcript`). They record a meeting someone held, not
 * a document anyone wrote; a document merely titled `Interview Transcript` is not one.
 */
const MEETING_ARTIFACT =
  /(?:\bNotes by Gemini|\d{1,2}:\d{2}\b[^)]*\)\s*[-–]\s*(?:Transcript|Recording))\s*$/i
/** Drive items that hold no work of their own. */
const HOLDS_NO_WORK = new Set(['folder', 'shortcut'].map((kind) => `${GOOGLE_NATIVE_MIME}${kind}`))
export const escapeDriveLiteral = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

/**
 * Who worked on a Drive file. A Google Doc, Sheet, Slide, Drawing or Form is written in Drive, so
 * its owner and last editor wrote it; a meeting's generated notes or transcript, and any uploaded
 * file, they only shared. A folder or shortcut holds no work of its own.
 */
function driveContributors(row: Record<string, unknown>): LiveContributor[] {
  const mimeType = string(row.mimeType)
  if (HOLDS_NO_WORK.has(mimeType)) return []
  const written =
    mimeType.startsWith(GOOGLE_NATIVE_MIME) && !MEETING_ARTIFACT.test(string(row.name))
  const person = (value: unknown) => ({
    name: string(object(value).displayName),
    email: string(object(value).emailAddress),
  })
  return [
    ...array(row.owners).flatMap((owner) =>
      liveContributor(written ? 'owner' : 'sharer', person(owner))
    ),
    ...liveContributor(written ? 'editor' : 'sharer', person(row.lastModifyingUser)),
  ]
}

function driveDocument(row: Record<string, unknown>): NativeDocument {
  return {
    id: string(row.id),
    kind: string(row.mimeType),
    title: string(row.name),
    url:
      string(row.webViewLink) || `https://drive.google.com/file/d/${segment(string(row.id))}/view`,
    content: string(row.description) || string(row.name),
    modifiedAt: string(row.modifiedTime),
    author: array(row.owners)
      .map((owner) => string(owner.displayName) || string(owner.emailAddress))
      .join(', '),
    contributors: driveContributors(row),
    ...(object(row.capabilities).canDownload === false ? { downloadBlocked: true as const } : {}),
  }
}

export async function searchDrive(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  const text = nativeText(input)
  const query =
    input.native?.query ||
    (text ? `fullText contains '${escapeDriveLiteral(text)}'` : 'trashed = false')
  const person = input.involving && `'${escapeDriveLiteral(input.involving)}'`
  const dates = nativeDateBounds(input)
  const direction = dateSortDirection(input.filters)
  const data = object(
    await client.json('/drive/v3/files', {
      query: {
        q: [
          `trashed = false and (${query})`,
          ...(person ? [`(${person} in owners or ${person} in writers)`] : []),
          ...(dates.start ? [`modifiedTime >= '${dates.start}'`] : []),
          ...(dates.end ? [`modifiedTime <= '${dates.end}'`] : []),
        ].join(' and '),
        ...(direction ? { orderBy: `modifiedTime${direction === 'asc' ? '' : ' desc'}` } : {}),
        fields: `nextPageToken,incompleteSearch,files(${DRIVE_FIELDS}${input.contributors ? DRIVE_CONTRIBUTOR_FIELDS : ''})`,
        pageSize: String(input.limit),
        spaces: 'drive',
        ...(input.native?.project?.startsWith('drive:')
          ? { corpora: 'drive', driveId: input.native.project.slice(6) }
          : {}),
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        ...(input.native?.cursor ? { pageToken: input.native.cursor } : {}),
      },
    })
  )
  const documents = array(data.files).map(driveDocument)
  return {
    documents,
    // Drive keeps relevance order for a fullText query, whatever orderBy asks.
    ...(direction &&
    !/\bfullText\s+contains\b/i.test(query) &&
    inSourceDateOrder(documents, 'google_drive', direction)
      ? { dateOrdered: true as const }
      : {}),
    nextCursor: string(data.nextPageToken) || undefined,
    partial: data.incompleteSearch === true,
    message:
      'Drive searches file names and full text, including Docs, Sheets and Slides. For a plain-text search the top Docs and Slides results preview their text; other previews are file metadata, so read a result for its content.',
  }
}

/** Drive pages holding in-window edits one activity call reads, in pages of a hundred. */
const DRIVE_ACTIVITY_PAGES = 3
/** Drive pages one call reads at most, including pages of edits made after the window. */
const DRIVE_ACTIVITY_MAX_REQUESTS = 8
const DRIVE_ACTIVITY_FIELDS = `nextPageToken,incompleteSearch,files(${DRIVE_FIELDS},createdTime,modifiedByMeTime)`

/**
 * Files the member edited in the window, at their own latest edit. Drive orders files by the
 * member's last modification, so the listing is read from the newest edit back to the window's
 * start; a file whose creation is the member's last edit is reported as created. Drive keeps only the
 * latest edit per person, so a file edited again after the window is not listed for it.
 */
export async function driveActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const start = Date.parse(input.start)
  const end = Date.parse(input.end)
  const files: Record<string, unknown>[] = []
  let pageToken: string | undefined
  let reachedStart = false
  let incomplete = false
  let pagesInWindow = 0
  /**
   * Pages of edits made after the window, as when reading an older week, are skipped without
   * counting toward the pages of in-window edits a call reads.
   */
  for (
    let requests = 0;
    requests < DRIVE_ACTIVITY_MAX_REQUESTS && pagesInWindow < DRIVE_ACTIVITY_PAGES && !reachedStart;
    requests++
  ) {
    const data = object(
      await client.json('/drive/v3/files', {
        query: {
          q: `trashed = false and modifiedTime >= '${new Date(start).toISOString()}'`,
          orderBy: 'modifiedByMeTime desc',
          fields: DRIVE_ACTIVITY_FIELDS,
          /** Drive's largest page, so edits after the window take as few requests as possible to pass. */
          pageSize: '1000',
          /** Edits in shared drives count too, so every drive the member can reach is listed. */
          corpora: 'allDrives',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
          ...(pageToken ? { pageToken } : {}),
        },
        signal: input.signal,
      })
    )
    const rows = array(data.files)
    files.push(...rows)
    incomplete ||= data.incompleteSearch === true
    if (rows.some((row) => Date.parse(string(row.modifiedByMeTime)) <= end)) pagesInWindow++
    pageToken = string(data.nextPageToken) || undefined
    /** The listing runs newest edit first, so the first edit before the window ends the read. */
    reachedStart =
      !pageToken || rows.some((row) => Date.parse(string(row.modifiedByMeTime)) < start)
  }
  const events = files.flatMap((row): NativeActivityEvent[] => {
    const edited = Date.parse(string(row.modifiedByMeTime))
    if (!Number.isFinite(edited) || edited < start || edited > end) return []
    const created = Date.parse(string(row.createdTime))
    const ownedByMe = array(row.owners).some((owner) => owner.me === true)
    return [
      {
        document: driveDocument(row),
        at: new Date(edited).toISOString(),
        action: ownedByMe && edited === created ? 'created' : 'edited',
        collaborators: collaboratorNames(
          array(row.owners)
            .filter((owner) => owner.me !== true)
            .map((owner) => string(owner.displayName) || string(owner.emailAddress))
        ),
      },
    ]
  })
  /** The listing runs newest edit first, so a read that stopped in the window continues from its oldest edit. */
  const capped = !reachedStart && pagesInWindow > 0
  return {
    streams: [
      {
        events,
        more: capped,
        ...(capped
          ? { scannedTo: oldestInstant(files.map((row) => string(row.modifiedByMeTime))) }
          : {}),
      },
    ],
    ...(incomplete || (!reachedStart && !pagesInWindow)
      ? {
          partial: true,
          message: incomplete
            ? 'Drive could not search every drive you can reach, so some files may be missing.'
            : 'You edited too many Drive files after this window for one call to reach it. Move the window’s end later or narrow the dates.',
        }
      : {}),
  }
}

/** Docs and Slides export as plain text in one request; other kinds need a download and parse. */
const PREVIEW_EXPORT_KINDS = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.presentation',
])

/** Plain text of a Doc or Slides file for a search preview; Drive search returns only metadata. */
export async function previewDrive(
  client: NativeClient,
  document: NativeDocument
): Promise<string | undefined> {
  if (!PREVIEW_EXPORT_KINDS.has(document.kind ?? '') || document.downloadBlocked) return undefined
  return client.text(`/drive/v3/files/${segment(document.id)}/export`, { mimeType: 'text/plain' })
}

export async function readDrive(
  client: NativeClient,
  id: string,
  signal?: AbortSignal
): Promise<NativeDocument> {
  const stopDiscussion = new AbortController()
  /**
   * Starts with the file's metadata rather than after it. Never rejects: a failed comment read
   * becomes a coverage warning, and a failed file read stops it and reports only its own error. A
   * folder or shortcut holds no discussion of its own, so its comment read is stopped and left out.
   */
  const discussionRead = readDriveDiscussion(
    withRequestSignal(
      client,
      signal ? AbortSignal.any([stopDiscussion.signal, signal]) : stopDiscussion.signal
    ),
    id
  )
  let document: NativeDocument
  try {
    const row = object(
      await client.json(`/drive/v3/files/${segment(id)}`, {
        query: { fields: `${DRIVE_FIELDS},size`, supportsAllDrives: 'true' },
      })
    )
    document = driveDocument(row)
    const download =
      document.kind === 'application/pdf' ||
      document.kind === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ? driveDownloadExtension(id, row, signal)
        : undefined
    document.content = await readDriveBody(client, id, document, download, signal)
  } catch (error) {
    stopDiscussion.abort()
    throw error
  }
  const discussion = HOLDS_NO_WORK.has(document.kind ?? '') ? undefined : await discussionRead
  stopDiscussion.abort()
  document.content = [
    discussion?.warning,
    document.content,
    `Source: ${document.url}`,
    discussion?.content,
  ]
    .filter(Boolean)
    .join('\n\n')
  return document
}

/** Sheets one spreadsheet read covers, and the rows and columns it reads of each. */
const SHEET_MAX_READ = 20
const SHEET_MAX_ROWS = 1000
const SHEET_MAX_COLUMNS = 52

/** A sheet's row or column count, at most `max`; `max` when Sheets reports none. */
function gridBound(count: unknown, max: number): number {
  return typeof count === 'number' && Number.isInteger(count) && count > 0
    ? Math.min(count, max)
    : max
}

/** A 1-based column number as its A1 letters (`1` is `A`, `27` is `AA`). */
function columnLetters(column: number): string {
  let letters = ''
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26))
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters
  return letters
}

/** The text a Drive read returns for the file's kind, without its comments. */
async function readDriveBody(
  client: NativeClient,
  id: string,
  document: NativeDocument,
  download: 'pdf' | 'docx' | undefined,
  signal?: AbortSignal
): Promise<string> {
  if (
    document.kind === 'application/vnd.google-apps.document' ||
    document.kind === 'application/vnd.google-apps.presentation'
  ) {
    if (document.downloadBlocked) throw googleDownloadRefusal()
    return client.text(
      `/drive/v3/files/${segment(id)}/export`,
      { mimeType: 'text/plain' },
      { timeoutMs: NATIVE_DOCUMENT_BODY_TIMEOUT_MS }
    )
  }
  if (document.kind === 'application/vnd.google-apps.spreadsheet') {
    const metadata = object(
      await client.json(`/v4/spreadsheets/${segment(id)}`, {
        service: 'sheets',
        query: {
          fields: 'sheets.properties(title,sheetType,gridProperties(rowCount,columnCount))',
        },
      })
    )
    // Chart and data source sheets hold no cells, and a range past a sheet's grid is refused.
    const ranges = array(metadata.sheets)
      .map((sheet) => object(sheet.properties))
      .filter((properties) => properties.sheetType === undefined || properties.sheetType === 'GRID')
      .slice(0, SHEET_MAX_READ)
      .map((properties) => {
        const grid = object(properties.gridProperties)
        const rows = gridBound(grid.rowCount, SHEET_MAX_ROWS)
        const columns = gridBound(grid.columnCount, SHEET_MAX_COLUMNS)
        return `'${string(properties.title).replace(/'/g, "''")}'!A1:${columnLetters(columns)}${rows}`
      })
    if (!ranges.length) return 'This spreadsheet has no sheets with cell values. Open the source.'
    const values = object(
      await client.json(`/v4/spreadsheets/${segment(id)}/values:batchGet`, {
        service: 'sheets',
        query: { ranges, valueRenderOption: 'FORMATTED_VALUE' },
      })
    )
    return `Spreadsheet values (up to 20 sheets, first 1,000 rows and 52 columns each; formulas are shown as formatted values):\n${array(
      values.valueRanges
    )
      .map((range) => `${string(range.range)}\n${JSON.stringify(range.values ?? [])}`)
      .join('\n\n')}`
  }
  if (download) {
    return readDriveFileContent(client, id, download, signal)
  }
  if (document.kind?.startsWith('text/') || document.kind === 'application/json') {
    if (document.downloadBlocked) throw googleDownloadRefusal()
    return client.text(`/drive/v3/files/${segment(id)}`, {
      alt: 'media',
      supportsAllDrives: 'true',
    })
  }
  return `File metadata only. Open the source to read this ${document.kind} file.\n${document.content}`
}

/** Drive returns the complete chronological reply list on each comment resource. */
const DRIVE_COMMENT_FIELDS =
  'id,content,createdTime,modifiedTime,resolved,deleted,author(displayName),quotedFileContent(value),replies(id,content,createdTime,modifiedTime,deleted,action,author(displayName))'

function* driveDiscussionEntries(comments: Record<string, unknown>[]): Generator<string> {
  for (const comment of comments) {
    if (comment.deleted === true) continue
    yield [
      `Comment ${string(comment.id)} · ${comment.resolved === true ? 'resolved' : 'unresolved'}`,
      `${string(object(comment.author).displayName) || 'Unknown author'} · ${string(comment.createdTime)}`,
      string(comment.modifiedTime) && comment.modifiedTime !== comment.createdTime
        ? `Updated: ${string(comment.modifiedTime)}`
        : '',
      string(object(comment.quotedFileContent).value)
        ? `Quoted file content: ${string(object(comment.quotedFileContent).value)}`
        : '',
      string(comment.content),
    ]
      .filter(Boolean)
      .join('\n')
    for (const reply of array(comment.replies)) {
      if (reply.deleted === true) continue
      yield [
        `Reply ${string(reply.id)} to comment ${string(comment.id)}`,
        `${string(object(reply.author).displayName) || 'Unknown author'} · ${string(reply.createdTime)}`,
        string(reply.modifiedTime) && reply.modifiedTime !== reply.createdTime
          ? `Updated: ${string(reply.modifiedTime)}`
          : '',
        string(reply.action) ? `Action: ${string(reply.action)}` : '',
        string(reply.content),
      ]
        .filter(Boolean)
        .join('\n')
    }
  }
}

/** The most comments Drive returns in one page; it coerces larger values to this. */
const DRIVE_COMMENTS_PAGE_SIZE = 100

function readDriveDiscussion(client: NativeClient, id: string) {
  return readDiscussionSection('Drive comments and replies', async (cursor) => {
    const data = object(
      await client.json(`/drive/v3/files/${segment(id)}/comments`, {
        query: {
          fields: `nextPageToken,comments(${DRIVE_COMMENT_FIELDS})`,
          pageSize: String(DRIVE_COMMENTS_PAGE_SIZE),
          includeDeleted: 'false',
          ...(cursor ? { pageToken: cursor } : {}),
        },
      })
    )
    return {
      entries: driveDiscussionEntries(array(data.comments)),
      nextCursor: string(data.nextPageToken) || undefined,
    }
  })
}

/** One metadata read per match, bounded so a page stays within Gmail's per-user rate. */
const GMAIL_METADATA_CONCURRENCY = 10
/** Only the fields a result uses; labels double as member-policy evidence. */
const GMAIL_METADATA_FIELDS = 'id,labelIds,snippet,internalDate,payload/headers'

/** A message header's value by its lowercase name, or empty when the message has none. */
function gmailHeader(row: Record<string, unknown>, name: string): string {
  return string(
    array(object(row.payload).headers).find((h) => string(h.name).toLowerCase() === name)?.value
  )
}

/**
 * Gmail `after:`/`before:` take whole seconds and compare exclusively, so each bound widens by a
 * second; results are checked against the exact instants.
 */
function gmailDateClauses(start?: string, end?: string): string[] {
  return [
    start ? `after:${Math.floor(Date.parse(start) / 1000) - 1}` : '',
    end ? `before:${Math.ceil(Date.parse(end) / 1000) + 1}` : '',
  ].filter(Boolean)
}

/**
 * Whether the `dmarc` result in an Authentication-Results header passed for this From domain: the
 * clause that begins with the `dmarc` method's own verdict, not text a sender put elsewhere.
 */
function dmarcPassedFor(authentication: string, domain: string | undefined): boolean {
  const clause = authentication
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([verdict]) => verdict?.startsWith('dmarc='))
  return Boolean(clause && clause[0] === 'dmarc=pass' && clause.includes(`header.from=${domain}`))
}

/**
 * The sender of a message, when the mailbox vouches for them: mail the account holder sent, which
 * Gmail sends only from the account or a verified alias, or mail whose From domain passed DMARC at
 * Gmail's own server. Any other From is free text the sender chose, so it names no one.
 */
function verifiedSender(row: Record<string, unknown>): LiveContributor[] {
  const from = gmailHeader(row, 'from')
  const address = mailAddress(from)
  const domain = address.split('@')[1]?.toLowerCase()
  const sent = Array.isArray(row.labelIds) && row.labelIds.includes('SENT')
  // Gmail's own receiving server writes the first Authentication-Results; a sender can add others below it.
  const authentication = gmailHeader(row, 'authentication-results').toLowerCase()
  const server = authentication.trim().split(/[\s;]/, 1)[0]
  const aligned =
    Boolean(domain) && server === 'mx.google.com' && dmarcPassedFor(authentication, domain)
  if (!sent && !aligned) return []
  const name = from.includes('<') ? from.slice(0, from.indexOf('<')).replace(/"/g, '').trim() : ''
  return liveContributor('author', { name, email: address })
}

function gmailDocument(row: Record<string, unknown>): NativeDocument {
  const header = (name: string) => gmailHeader(row, name)
  const timestamp = Number(row.internalDate)
  return {
    ...(Array.isArray(row.labelIds)
      ? { accessMetadata: { id: row.id, labelIds: row.labelIds } }
      : {}),
    id: string(row.id),
    title: header('subject') || '(No subject)',
    url: `https://mail.google.com/mail/u/0/#all/${segment(string(row.id))}`,
    content: providerText(string(row.snippet), 'escaped'),
    author: header('from'),
    contributors: verifiedSender(row),
    ...(Number.isFinite(timestamp) && timestamp > 0
      ? { modifiedAt: new Date(timestamp).toISOString() }
      : {}),
  }
}

/**
 * Mail a person took part in. Nearly every message in your own mailbox is addressed to you, so
 * `me` means mail you sent; anyone else's mail includes what was sent or copied to them.
 */
function gmailPersonClause(involving: string | undefined): string {
  if (!involving) return ''
  if (involving === 'me') return 'from:me'
  const address = `"${involving}"`
  return `{from:${address} to:${address} cc:${address}}`
}

export async function searchGmail(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  const dates = nativeDateBounds(input)
  const text = nativeText(input)
  const person = gmailPersonClause(input.involving)
  const query = [
    text ? (dates.start || dates.end || person ? `(${text})` : text) : '',
    person,
    ...gmailDateClauses(dates.start, dates.end),
  ]
    .filter(Boolean)
    .join(' ')
  const data = object(
    await client.json('/gmail/v1/users/me/messages', {
      query: {
        q: query,
        maxResults: String(Math.min(input.limit, 20)),
        ...(input.native?.cursor ? { pageToken: input.native.cursor } : {}),
      },
    })
  )
  const documents = await mapWithConcurrency(
    array(data.messages),
    GMAIL_METADATA_CONCURRENCY,
    async (message) =>
      gmailDocument(
        object(
          await client.json(`/gmail/v1/users/me/messages/${segment(string(message.id))}`, {
            query: {
              format: 'metadata',
              metadataHeaders: [
                'Subject',
                'From',
                ...(input.contributors ? ['Authentication-Results'] : []),
              ],
              fields: GMAIL_METADATA_FIELDS,
            },
          })
        )
      )
  )
  return {
    documents,
    nextCursor: string(data.nextPageToken) || undefined,
    message:
      'Gmail uses message search operators. The API does not perform the Gmail UI’s alias expansion or thread-wide matching.',
  }
}

/** Gmail lists at most this many sent messages per activity page; each costs a metadata read. */
const GMAIL_ACTIVITY_PAGE_SIZE = 20

/**
 * Mail the connected member sent, newest first. A message answering another (it carries
 * In-Reply-To) is a reply; its recipients are its collaborators.
 */
export async function gmailActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const data = object(
    await client.json('/gmail/v1/users/me/messages', {
      query: {
        /**
         * The inclusive end widens only to its own whole second, so a continuation rereads at most
         * that second's messages rather than a page of newer ones.
         */
        q: [
          'in:sent',
          ...gmailDateClauses(input.start),
          `before:${Math.floor(Date.parse(input.end) / 1000) + 1}`,
        ].join(' '),
        maxResults: String(Math.min(input.limit, GMAIL_ACTIVITY_PAGE_SIZE)),
      },
    })
  )
  const rows = await mapWithConcurrency(
    array(data.messages),
    GMAIL_METADATA_CONCURRENCY,
    async (message) =>
      object(
        await client.json(`/gmail/v1/users/me/messages/${segment(string(message.id))}`, {
          query: {
            format: 'metadata',
            metadataHeaders: ['Subject', 'From', 'To', 'Cc', 'In-Reply-To'],
            fields: GMAIL_METADATA_FIELDS,
          },
        })
      )
  )
  const documents = rows.map((row) => ({
    document: gmailDocument(row),
    replied: Boolean(gmailHeader(row, 'in-reply-to')),
    recipients: [
      ...mailParticipants(gmailHeader(row, 'to')),
      ...mailParticipants(gmailHeader(row, 'cc')),
    ],
  }))
  return {
    streams: [
      {
        events: documents.flatMap(({ document, replied, recipients }) =>
          document.modifiedAt
            ? [
                {
                  document,
                  at: document.modifiedAt,
                  action: replied ? ('replied' as const) : ('sent' as const),
                  collaborators: collaboratorNames(recipients),
                },
              ]
            : []
        ),
        more: Boolean(string(data.nextPageToken)),
        scannedTo: oldestInstant(documents.map(({ document }) => document.modifiedAt)),
      },
    ],
  }
}

/** The response byte cap does not bound recursive MIME depth or per-part processing work. */
const GMAIL_MIME_DEPTH_LIMIT = 32
const GMAIL_MIME_PART_LIMIT = 256

interface GmailBodyText {
  text: string
  incomplete: boolean
  plain: boolean
}

/** Selects one available alternative, preserves mixed body sections, and omits file attachments. */
function mailText(value: unknown): GmailBodyText {
  let remainingParts = GMAIL_MIME_PART_LIMIT
  const bounded = (text: string, incomplete: boolean, plain: boolean): GmailBodyText => ({
    text: truncate(text, GMAIL_MESSAGE_CHARACTER_LIMIT),
    incomplete: incomplete || text.length > GMAIL_MESSAGE_CHARACTER_LIMIT,
    plain,
  })
  const visit = (value: unknown, depth: number): GmailBodyText => {
    if (remainingParts === 0) return { text: '', incomplete: true, plain: false }
    remainingParts--
    if (depth >= GMAIL_MIME_DEPTH_LIMIT) return { text: '', incomplete: true, plain: false }
    const part = object(value)
    if (string(part.filename)) return { text: '', incomplete: false, plain: false }
    const mimeType = string(part.mimeType).toLowerCase()
    if (mimeType === 'text/plain' || mimeType === 'text/html') {
      const body = object(part.body)
      const encoded = string(body.data)
      return bounded(
        encoded
          ? providerText(
              Buffer.from(encoded, 'base64url').toString('utf8'),
              mimeType === 'text/plain' ? 'plain' : 'html'
            )
          : '',
        !encoded && (Boolean(body.attachmentId) || Number(body.size) > 0),
        mimeType === 'text/plain'
      )
    }
    const children: GmailBodyText[] = []
    let incomplete = false
    for (const child of toArray(part.parts)) {
      if (remainingParts === 0) {
        incomplete = true
        break
      }
      children.push(visit(child, depth + 1))
    }
    if (mimeType === 'multipart/alternative') {
      const selected =
        children.find((child) => child.text && child.plain) ?? children.find((child) => child.text)
      if (selected) return { ...selected, incomplete: selected.incomplete || incomplete }
    }
    return bounded(
      children
        .map((child) => child.text)
        .filter(Boolean)
        .join('\n'),
      incomplete || children.some((child) => child.incomplete),
      children.some((child) => child.text && child.plain)
    )
  }
  return visit(value, 0)
}

/** Eight messages leave room for fresh per-message scope checks in the member request budget. */
const GMAIL_CONVERSATION_MESSAGE_LIMIT = 8
const GMAIL_CONVERSATION_READ_CONCURRENCY = 4
/** Per-message bounds retain the anchor even when earlier messages contain large bodies. */
const GMAIL_MESSAGE_CHARACTER_LIMIT = 24_000

/**
 * The application has authorized the anchor. Thread discovery returns metadata only; each
 * sibling is authorized before its body is fetched and retained for the final fresh check.
 */
export async function readGmail(
  client: NativeClient,
  id: string,
  options: NativeReadOptions
): Promise<NativeDocument> {
  options.signal.throwIfAborted()
  const anchor = object(
    await client.json(`/gmail/v1/users/me/messages/${segment(id)}`, { query: { format: 'full' } })
  )
  const threadId = string(anchor.threadId)
  if (
    anchor.id !== id ||
    typeof anchor.threadId !== 'string' ||
    !threadId ||
    threadId.length > 1000
  )
    throw new NativeSearchError('unavailable', 'Gmail returned inconsistent message identity.')
  const thread = object(
    await client.json(`/gmail/v1/users/me/threads/${segment(threadId)}`, {
      query: {
        format: 'metadata',
        fields: 'id,messages(id,threadId,labelIds,internalDate)',
      },
    })
  )
  if (thread.id !== threadId || !Array.isArray(thread.messages))
    throw new NativeSearchError('unavailable', 'Gmail returned inconsistent conversation identity.')
  const members = new Map<string, Record<string, unknown>>()
  for (const value of thread.messages) {
    const row = object(value)
    if (typeof row.id !== 'string' || !row.id || row.id.length > 1000 || row.threadId !== threadId)
      throw new NativeSearchError(
        'unavailable',
        'Gmail returned inconsistent conversation membership.'
      )
    if (!members.has(row.id)) members.set(row.id, row)
  }
  if (!members.has(id))
    throw new NativeSearchError(
      'unavailable',
      'The requested message is missing from its conversation.'
    )
  const latest = [...members.values()]
    .filter((row) => row.id !== id)
    .sort(
      (left, right) =>
        (Number(right.internalDate) || 0) - (Number(left.internalDate) || 0) ||
        compareStrings(string(left.id), string(right.id))
    )
    .slice(0, GMAIL_CONVERSATION_MESSAGE_LIMIT - 1)
  const warnings = new Set<string>()
  if (members.size > GMAIL_CONVERSATION_MESSAGE_LIMIT)
    warnings.add('only the requested message and up to seven recent messages are included')
  const documents: NativeDocument[] = []
  const append = (row: Record<string, unknown>) => {
    const document = gmailDocument(row)
    const body = mailText(row.payload)
    if (body.incomplete) warnings.add('some message body content could not be read')
    if (!body.text && document.content) warnings.add('some messages contain previews only')
    const content = [
      `## Message ${document.id}`,
      `From: ${truncate(document.author || 'Unknown sender', 1000)}`,
      `Date: ${document.modifiedAt || 'Unknown date'}`,
      `Subject: ${truncate(document.title, 1000)}`,
      `Source: ${document.url}`,
      '',
      body.text ||
        (document.content
          ? `Preview only: ${document.content}`
          : 'No inline message body available.'),
    ].join('\n')
    if (content.length > GMAIL_MESSAGE_CHARACTER_LIMIT) warnings.add('message text was truncated')
    document.content = truncate(content, GMAIL_MESSAGE_CHARACTER_LIMIT)
    documents.push(document)
    return document
  }
  const document = append(anchor)
  const siblings = await mapWithConcurrency(
    latest,
    GMAIL_CONVERSATION_READ_CONCURRENCY,
    async (candidate): Promise<{ row: Record<string, unknown> } | { omitted: string }> => {
      options.signal.throwIfAborted()
      const candidateId = string(candidate.id)
      let row: Record<string, unknown>
      try {
        if (
          !(await options.verify({
            id: candidateId,
            accessMetadata: { id: candidateId, labelIds: candidate.labelIds },
          }))
        )
          return { omitted: 'messages outside the source search scope were omitted' }
        row = object(
          await client.json(`/gmail/v1/users/me/messages/${segment(candidateId)}`, {
            query: { format: 'full' },
          })
        )
      } catch (error) {
        options.signal.throwIfAborted()
        if (error instanceof NativeSearchError && error.httpStatus === 404)
          return { omitted: 'some messages are no longer available' }
        throw error
      }
      if (row.id !== candidateId || row.threadId !== threadId)
        throw new NativeSearchError(
          'unavailable',
          'Gmail returned inconsistent conversation membership.'
        )
      return { row }
    }
  )
  for (const sibling of siblings) {
    if ('row' in sibling) append(sibling.row)
    else warnings.add(sibling.omitted)
  }
  options.signal.throwIfAborted()
  documents.sort(
    (left, right) =>
      (Date.parse(left.modifiedAt ?? '') || 0) - (Date.parse(right.modifiedAt ?? '') || 0) ||
      compareStrings(left.id, right.id)
  )
  return {
    ...document,
    accessDependencies: documents
      .filter((entry) => entry.id !== id)
      .map((entry) => ({ id: entry.id })),
    content: [
      ...(warnings.size
        ? [
            `Coverage incomplete: ${[...warnings].join('; ')}. Open Gmail for the remaining context.`,
          ]
        : []),
      ...documents.map((entry) => entry.content),
    ].join('\n\n'),
  }
}

function eventDocument(
  row: Record<string, unknown>,
  calendarId: string,
  includeAttendees = true,
  calendarTimeZone?: string
): NativeDocument {
  const start = object(row.start)
  const zone = string(start.timeZone) || calendarTimeZone
  const eventStartAt =
    string(start.dateTime) ||
    (string(start.date) && zone
      ? zonedWallClockToUtc(`${string(start.date)}T00:00:00`, zone).toISOString()
      : undefined)
  return {
    id: string(row.id),
    container: calendarId,
    title: string(row.summary) || '(Untitled event)',
    url: string(row.htmlLink),
    content: [
      string(row.summary),
      providerText(string(row.description), 'auto'),
      string(row.location),
      `Start: ${string(object(row.start).dateTime) || string(object(row.start).date)}`,
      `End: ${string(object(row.end).dateTime) || string(object(row.end).date)}`,
      ...(includeAttendees
        ? array(row.attendees).map((a) => string(a.email))
        : [`Attendees: ${array(row.attendees).length}`]),
    ]
      .filter(Boolean)
      .join('\n'),
    eventStartAt,
    modifiedAt: string(row.updated),
    author: string(object(row.organizer).email),
    contributors: verifiedOrganizer(row),
  }
}

/**
 * The organizer of an event, when Google vouches for them: an organizer whose own account
 * created it. An invitation imported from mail names any organizer its sender wrote, and
 * `organizer.self` speaks for the calendar the copy sits on, not the member, so neither does.
 */
function verifiedOrganizer(row: Record<string, unknown>): LiveContributor[] {
  const organizer = object(row.organizer)
  const email = string(organizer.email).toLowerCase()
  const created = string(object(row.creator).email).toLowerCase()
  if (!email || created !== email) return []
  return liveContributor('organizer', { name: string(organizer.displayName), email })
}

/**
 * A shared meeting appears once in every attendee calendar the member can see. Its iCalendar
 * UID and start instant identify the occurrence across calendars, which may report the start in
 * their own time zones; a modified recurring instance stays distinct from its series.
 */
function calendarOccurrenceKey(row: Record<string, unknown>): string {
  const start = object(row.originalStartTime ?? row.start)
  const instant = Date.parse(string(start.dateTime))
  return JSON.stringify([
    string(row.iCalUID) || string(row.id),
    row.recurringEventId ? 'instance' : 'event',
    Number.isFinite(instant) ? instant : string(start.date),
  ])
}

/**
 * Whether the person with this email organizes or attends an event without having declined it.
 * Always true without a person.
 */
function attendedBy(event: Record<string, unknown>, email: string | undefined): boolean {
  if (!email) return true
  const isPerson = (party: Record<string, unknown>) => string(party.email).toLowerCase() === email
  return (
    isPerson(object(event.organizer)) ||
    array(event.attendees).some(
      (attendee) => isPerson(attendee) && attendee.responseStatus !== 'declined'
    )
  )
}

/** Events without a resolvable start sort after every scheduled one. */
function eventStartTime(document: NativeDocument): number {
  const time = Date.parse(document.eventStartAt ?? '')
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER
}

/**
 * Calendars an empty search looks through again, the member's own first. One search's request budget
 * also pays for the list, up to 20 first searches, and a policy check of each calendar with a result.
 */
const CALENDAR_RETRY_LIMIT = 4

/** The calendars an account's last calendar list named, and which of them is its primary. */
interface ListedCalendars {
  ids: string[]
  primaryId: string | undefined
}

/**
 * The calendars each connection listed in the last few minutes, by connection ID, so its next
 * search can start reading them while the current list loads. A hint only: results come only
 * from calendars the current list names.
 */
const RECENT_CALENDARS = new LRUCache<string, ListedCalendars>({ max: 10_000, ttl: 5 * 60_000 })

export async function searchCalendar(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  // Native project names a calendar ID. Without one, query the user's calendar list.
  /** Events you organize or attend are on your primary calendar, so `me` searches only it. */
  const onlyPrimary = input.involving === 'me' && !input.native?.project
  /** One calendar is searched, so its page token continues the search. */
  const oneCalendar = Boolean(input.native?.project) || onlyPrimary
  /**
   * For `me`, the connected account's address: its primary calendar ID, since a shared calendar's
   * `self` flag marks that calendar's owner rather than the caller. Read alongside the calendar
   * list and awaited after it, so a calendar list failure still wins.
   */
  const primaryAddress =
    input.involving === 'me'
      ? (async () =>
          string(
            object(await client.json('/calendar/v3/calendars/primary', { memo: true })).id
          ).toLowerCase())()
      : undefined
  primaryAddress?.catch(() => {})
  const select = <Row extends Record<string, unknown>>(items: Row[]) =>
    items
      .filter(
        (row) =>
          !input.policy ||
          permitsResources(input.policy, [
            string(row.id),
            ...(row.primary === true ? ['primary'] : []),
          ])
      )
      .filter((row) => !onlyPrimary || row.primary === true)
      .slice(0, 20)
      .sort((left, right) => Number(right.primary === true) - Number(left.primary === true))
  const chronological = hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters))
  const text = nativeText(input)
  /** Another person's email narrows the provider search to events they are invited to. */
  const personWords = input.involving === 'me' ? '' : input.involving
  const searchOne = async (calendarId: string, words: string, early?: AbortSignal) => {
    const q = [words, personWords].filter(Boolean).join(' ')
    try {
      return object(
        await client.json(`/calendar/v3/calendars/${segment(calendarId)}/events`, {
          query: {
            ...(q ? { q } : {}),
            ...(input.filters?.startDate
              ? {
                  timeMin: new Date(
                    Math.floor(Date.parse(input.filters.startDate) / 1000) * 1000 - 1000
                  ).toISOString(),
                }
              : {}),
            ...(input.filters?.endDate
              ? {
                  timeMax: new Date(
                    Math.ceil(Date.parse(input.filters.endDate) / 1000) * 1000
                  ).toISOString(),
                }
              : {}),
            ...(input.filters?.modifiedAfter ? { updatedMin: input.filters.modifiedAfter } : {}),
            ...(chronological ? { singleEvents: 'true', orderBy: 'startTime' } : {}),
            maxResults: String(input.limit),
            showDeleted: 'false',
            ...(input.native?.cursor && oneCalendar ? { pageToken: input.native.cursor } : {}),
          },
          ...(early ? { signal: early, uncharged: true } : {}),
        })
      )
    } catch (error) {
      if (input.native?.project) throw error
      return null
    }
  }
  /**
   * The first searches of the calendars the connection listed recently start before the current
   * list arrives, uncharged. Those the current list still names are charged in its order, as
   * today's requests would be, so the budget sees exactly the same spend; the rest are cancelled
   * without ever counting. At most 20 start, one per calendar the recent list allows, and only
   * while the budget could charge them all. A policy naming `primary` starts none, since the
   * recent list's primary may no longer be the account's.
   */
  const policyNamesPrimary = [
    ...(input.policy?.included ?? []),
    ...(input.policy?.excluded ?? []),
  ].includes('primary')
  const recent =
    client.charge &&
    client.remaining &&
    input.accountId &&
    !input.native?.project &&
    !policyNamesPrimary
      ? RECENT_CALENDARS.get(input.accountId)
      : undefined
  const unused = new AbortController()
  try {
    const listing = input.native?.project
      ? undefined
      : client.json('/calendar/v3/users/me/calendarList', {
          query: { maxResults: '20' },
          memo: true,
        })
    const recentRows = select(
      recent?.ids.map((id) => ({ id, primary: id === recent.primaryId })) ?? []
    )
    const affordable = recentRows.length <= (client.remaining?.() ?? 0)
    const started = new Map(
      (affordable ? recentRows : []).map(
        ({ id }) => [id, searchOne(id, text, unused.signal)] as const
      )
    )
    const calendars = listing ? object(await listing) : { items: [{ id: input.native?.project }] }
    const listed = array(calendars.items)
    if (input.accountId && listing)
      RECENT_CALENDARS.set(input.accountId, {
        ids: listed.map((row) => string(row.id)),
        primaryId: string(listed.find((row) => row.primary === true)?.id) || undefined,
      })
    const rows = select(listed)
    const person = primaryAddress ? await primaryAddress : input.involving
    if (input.involving && !person?.includes('@'))
      throw new NativeSearchError('unavailable', 'Calendar did not return your account address.')
    /** An early search now used as today's request: charged here, or refused as that request would be. */
    const used = (page: Promise<Record<string, unknown> | null>) => {
      try {
        client.charge?.()
        return page
      } catch {
        return null
      }
    }
    /**
     * Every listed calendar (at most 20) is searched at once. Calendar rate-limits requests per user
     * and per calendar over time, not concurrent ones, and each request reads a different calendar,
     * so this sends the same requests sooner.
     */
    const searchEach = async (
      calendars: typeof rows,
      words: string,
      early?: ReadonlyMap<string, Promise<Record<string, unknown> | null>>
    ) => {
      const pages = await mapWithConcurrency(calendars, 20, async (row) => {
        const calendarId = string(row.id)
        const started = early?.get(calendarId)
        const data = await (started ? used(started) : searchOne(calendarId, words))
        return data && { data, calendarId, timeZone: string(data.timeZone) || string(row.timeZone) }
      })
      return pages.filter((page) => page !== null)
    }
    let searched = await searchEach(rows, text, started)
    const eventsOf = ({ data }: (typeof searched)[number]) =>
      array(data.items).filter((event) => event.status !== 'cancelled' && attendedBy(event, person))
    /**
     * Calendar requires every word, `when` and `the` included, so a plain question that found nothing
     * is searched once more without them. Never sooner: `on call` without `on` finds every call.
     */
    const keywords = input.native ? text : withoutStopwords(text)
    const foundNothing = searched.every(
      (page) => !eventsOf(page).length && !page.data.nextPageToken
    )
    let reworded = false
    let retryCutShort = false
    if (keywords !== text && searched.length && foundNothing) {
      const retried = rows.slice(0, CALENDAR_RETRY_LIMIT)
      const again = await searchEach(retried, keywords)
      reworded = again.some((page) => eventsOf(page).length > 0)
      retryCutShort =
        again.length < retried.length || again.some(({ data }) => Boolean(data.nextPageToken))
      if (reworded) searched = again
    }
    if (rows.length > 0 && searched.length === 0)
      throw new NativeSearchError(
        'unavailable',
        'None of the calendars could be searched. Check calendar permissions.'
      )
    const perCalendar = searched.map((page) => {
      const { calendarId, timeZone } = page
      return eventsOf(page).map((event) => ({
        ...eventDocument(event, calendarId, input.policy?.includeAttendees, timeZone),
        dedupeKey: calendarOccurrenceKey(event),
      }))
    })
    const documents = chronological
      ? perCalendar.flat().sort((left, right) => eventStartTime(left) - eventStartTime(right))
      : interleaveByRank(perCalendar)
    /** A page token continues the words it was issued for, which a reworded search's caller lacks. */
    const single = oneCalendar && !reworded ? searched[0] : undefined
    return {
      documents,
      partial: Boolean(calendars.nextPageToken) || searched.length < rows.length || retryCutShort,
      hasMore: searched.some(({ data }) => Boolean(data.nextPageToken)),
      nextCursor: single ? string(single.data.nextPageToken) || undefined : undefined,
      message:
        'Calendar supports text and date-only searches across up to 20 calendars. startDate/endDate filter scheduled starts; recurring events expand within the window. sourceDate is scheduled start and sourceModifiedAt is last edit. Use project = calendar ID to paginate; reverse ordering is limited to the fetched page.',
    }
  } finally {
    unused.abort()
  }
}

/**
 * Calendar lists a range oldest first, so activity reads the window newest first in slices of
 * this length, each read whole before the next older one.
 */
const CALENDAR_ACTIVITY_SLICE_MS = 7 * 86_400_000
/** Calendar requests one activity call makes across its slices. */
const CALENDAR_ACTIVITY_REQUESTS = 6
/** Personal blocks Calendar records as events, which nobody attends. */
const NON_MEETING_EVENT_TYPES = new Set(['focusTime', 'outOfOffice', 'workingLocation', 'birthday'])

/**
 * Whether the connected member took part in a meeting: they organize it or accepted it, and
 * another person (not a room) was invited. Declined and unanswered invitations are not attendance.
 */
function attendedMeeting(event: Record<string, unknown>): boolean {
  if (event.status === 'cancelled' || NON_MEETING_EVENT_TYPES.has(string(event.eventType)))
    return false
  const attendees = array(event.attendees)
  if (!attendees.some((attendee) => attendee.self !== true && attendee.resource !== true))
    return false
  const self = attendees.find((attendee) => attendee.self === true)
  return (
    object(event.organizer).self === true ||
    (self !== undefined && ['accepted', 'tentative'].includes(string(self.responseStatus)))
  )
}

/**
 * Meetings on the member's primary calendar that started in the window, newest first. Slices
 * of the window are read from its end backwards, each in full, until enough meetings are found;
 * the start of the last slice read bounds what remains. A slice too full to read on the whole
 * budget reports partial coverage; one cut short by an earlier slice resumes on the next page.
 */
export async function calendarActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const start = Date.parse(input.start)
  /** Calendar ignores milliseconds, so the inclusive end rounds up to the next whole second. */
  let sliceEnd = (Math.floor(Date.parse(input.end) / 1000) + 1) * 1000
  const includeAttendees = input.policy?.includeAttendees !== false
  const events: NativeActivityEvent[] = []
  let requests = 0
  let overfull = false
  while (sliceEnd > start && requests < CALENDAR_ACTIVITY_REQUESTS && events.length < input.limit) {
    const sliceStart = Math.max(start, sliceEnd - CALENDAR_ACTIVITY_SLICE_MS)
    /** A slice begun with the whole budget that still cannot be read is too full to page. */
    const firstSlice = requests === 0
    const slice: Record<string, unknown>[] = []
    let timeZone = ''
    let pageToken: string | undefined
    do {
      const data = object(
        await client.json('/calendar/v3/calendars/primary/events', {
          query: {
            timeMin: new Date(sliceStart).toISOString(),
            timeMax: new Date(sliceEnd).toISOString(),
            singleEvents: 'true',
            orderBy: 'startTime',
            maxResults: '250',
            showDeleted: 'false',
            ...(pageToken ? { pageToken } : {}),
          },
          signal: input.signal,
        })
      )
      requests++
      timeZone ||= string(data.timeZone)
      slice.push(...array(data.items))
      pageToken = string(data.nextPageToken) || undefined
    } while (pageToken && requests < CALENDAR_ACTIVITY_REQUESTS)
    if (pageToken) {
      overfull = firstSlice
      break
    }
    for (const event of slice.filter(attendedMeeting)) {
      const document = {
        ...eventDocument(event, 'primary', includeAttendees, timeZone || undefined),
        dedupeKey: calendarOccurrenceKey(event),
      }
      const startedAt = Date.parse(document.eventStartAt ?? '')
      /** timeMin bounds an event's end, so a meeting already under way is left to its own slice. */
      if (!document.eventStartAt || startedAt < sliceStart || startedAt >= sliceEnd) continue
      events.push({
        document,
        at: new Date(startedAt).toISOString(),
        action: 'attended',
        collaborators: includeAttendees
          ? collaboratorNames(
              array(event.attendees)
                .filter((attendee) => attendee.self !== true && attendee.resource !== true)
                .map((attendee) => string(attendee.displayName) || string(attendee.email))
            )
          : [],
      })
    }
    sliceEnd = sliceStart
  }
  events.sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
  /**
   * Whole slices can hold more meetings than a page needs: keep the newest `limit`, plus any
   * sharing the last kept start, and resume below them. Meetings at the inclusive end may be ones
   * an earlier page returned, so they never count toward the limit.
   */
  const lastKept = events.filter((event) => Date.parse(event.at) < Date.parse(input.end))[
    input.limit - 1
  ]
  const kept = lastKept
    ? events.filter((event) => Date.parse(event.at) >= Date.parse(lastKept.at))
    : events
  const trimmed = kept.length < events.length
  const scannedTo = trimmed && lastKept ? lastKept.at : new Date(sliceEnd).toISOString()
  const more = trimmed || sliceEnd > start
  return {
    streams: [
      {
        events: kept,
        more,
        ...(more ? { scannedTo } : {}),
      },
    ],
    ...(overfull
      ? {
          partial: true,
          message:
            'A week in this window holds more meetings than one call reads. Narrow the dates.',
        }
      : {}),
  }
}

export async function readCalendar(
  client: NativeClient,
  id: string,
  calendarId?: string,
  includeAttendees = true,
  requireScheduledDate = false
): Promise<NativeDocument> {
  if (!calendarId) throw new NativeSearchError('unavailable', 'Missing calendar reference.')
  const row = object(
    await client.json(`/calendar/v3/calendars/${segment(calendarId)}/events/${segment(id)}`)
  )
  const timeZone =
    requireScheduledDate && string(object(row.start).date)
      ? string(object(await client.json(`/calendar/v3/calendars/${segment(calendarId)}`)).timeZone)
      : undefined
  return eventDocument(row, calendarId, includeAttendees, timeZone)
}
