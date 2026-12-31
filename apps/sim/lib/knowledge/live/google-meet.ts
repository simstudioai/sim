import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { isRecordLike } from '@sim/utils/object'
import { nativeText } from '@/lib/knowledge/live/dates'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type {
  NativeClient,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'

const PART = '[A-Za-z0-9_-]{1,200}'
const CONFERENCE = new RegExp(`^conferenceRecords/${PART}$`)
const ARTIFACT = new RegExp(`^(conferenceRecords/${PART})/(transcripts|smartNotes)/${PART}$`)
const SPACE = new RegExp(`^spaces/${PART}$`)
const DOCUMENT = new RegExp(`^${PART}$`)
const MAX_CONTENT_BYTES = 512 * 1024
const MAX_SEARCH_CONFERENCES = 3
const MAX_SEARCH_ARTIFACTS = 5
const MAX_WORK = 24

const MALFORMED_ENTRY =
  'Google Meet returned malformed, duplicated, or misattributed transcript entries.'

const AMBIGUOUS_PARTICIPANT = 'Google Meet returned an ambiguous participant identity.'

const logger = createLogger('GoogleMeetSearch')

interface Work {
  remaining: number
}
interface Conference {
  name: string
  space: string
  start: string
  end: string
}
interface Artifact {
  name: string
  kind: 'transcript' | 'smart_notes'
  start: string
  end: string
  document: string
  url: string
}

class MeetLimitError extends NativeSearchError {
  constructor(message: string) {
    super('unavailable', message)
  }
}
/** Google returned data that fails a check: a search skips the item, a read refuses it. */
class MeetValidationError extends NativeSearchError {
  constructor(message: string) {
    super('unavailable', message)
  }
}
function invalid(message: string): never {
  throw new NativeSearchError('unavailable', message)
}
/** `reason` names the failed check, so logs show which one Google's data fails. */
function rejected(reason: string, message: string): never {
  logger.info('Google Meet data failed validation', { reason })
  throw new MeetValidationError(message)
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecordLike(value) || 'error' in value)
    rejected('unsupported_response', 'Google Meet returned an unsupported response.')
  return value
}
function list(value: Record<string, unknown>, key: string): unknown[] {
  if (!(key in value)) return []
  if (!Array.isArray(value[key]))
    rejected('unsupported_list', 'Google Meet returned an unsupported result list.')
  return value[key]
}
function continuation(value: Record<string, unknown>): string | undefined {
  if (value.nextPageToken === undefined || value.nextPageToken === '') return undefined
  if (typeof value.nextPageToken !== 'string' || value.nextPageToken.length > 2000)
    rejected('invalid_continuation', 'Google Meet returned an invalid continuation.')
  return value.nextPageToken
}
async function get(client: NativeClient, work: Work, path: string, query?: Record<string, string>) {
  if (work.remaining-- <= 0)
    throw new MeetLimitError(
      'Google Meet read work limit reached. Narrow the meeting dates or space.'
    )
  return record(await client.json(`/v2/${path}`, { query }))
}
function conference(value: unknown, expected?: string): Conference {
  const row = record(value)
  if (
    typeof row.name !== 'string' ||
    !CONFERENCE.test(row.name) ||
    (expected && row.name !== expected) ||
    typeof row.space !== 'string' ||
    !SPACE.test(row.space) ||
    !instant(row.startTime) ||
    !instant(row.endTime) ||
    Date.parse(row.endTime) < Date.parse(row.startTime)
  )
    rejected(
      'conference_incomplete',
      'Google Meet conference identity or dates are incomplete. Only ended conferences can be read.'
    )
  return { name: row.name, space: row.space, start: row.startTime, end: row.endTime }
}
function artifact(value: unknown, expected: string): Artifact {
  const row = record(value)
  const match = ARTIFACT.exec(expected)
  if (
    !match ||
    row.name !== expected ||
    row.state !== 'FILE_GENERATED' ||
    !instant(row.startTime) ||
    !instant(row.endTime) ||
    Date.parse(row.endTime) < Date.parse(row.startTime)
  )
    rejected(
      'artifact_incomplete',
      'Google Meet artifact is incomplete, changed, or not yet generated.'
    )
  const destination = record(row.docsDestination)
  if (typeof destination.document !== 'string' || !DOCUMENT.test(destination.document))
    rejected('artifact_document', 'Google Meet omitted a valid source document citation.')
  const url = `https://docs.google.com/document/d/${destination.document}/view`
  if (destination.exportUri !== undefined) {
    let source: URL
    try {
      source = new URL(String(destination.exportUri))
    } catch {
      rejected('artifact_export_uri', 'Google Meet returned an invalid source citation.')
    }
    if (
      source.origin !== 'https://docs.google.com' ||
      source.username ||
      source.password ||
      ![
        `/document/d/${destination.document}/edit`,
        `/document/d/${destination.document}/view`,
      ].includes(source.pathname.replace(/\/$/, ''))
    )
      rejected(
        'artifact_export_path',
        'Google Meet source citation does not match the transcript document.'
      )
  }
  return {
    name: expected,
    kind: match[2] === 'transcripts' ? 'transcript' : 'smart_notes',
    start: row.startTime,
    end: row.endTime,
    document: destination.document,
    url,
  }
}
async function pages(
  client: NativeClient,
  work: Work,
  path: string,
  key: string,
  pageSize: number,
  maxPages: number,
  consume: (row: unknown) => void
) {
  let token: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < maxPages; page++) {
    const result = await get(client, work, path, {
      pageSize: String(pageSize),
      ...(token ? { pageToken: token } : {}),
    })
    const rows = list(result, key)
    if (rows.length > pageSize)
      throw new MeetLimitError('Google Meet response exceeded the complete-read row limit.')
    for (const row of rows) consume(row)
    token = continuation(result)
    if (!token) return
    if (seen.has(token))
      rejected(
        'repeated_continuation',
        'Google Meet repeated a continuation; complete coverage could not be verified.'
      )
    seen.add(token)
  }
  throw new MeetLimitError(
    'Google Meet transcript or participant pagination exceeds the complete-read limit. Open the source document.'
  )
}
async function readArtifact(
  client: NativeClient,
  reference: Pick<NativeDocument, 'id' | 'kind' | 'revision'>,
  work: Work,
  existingConference?: Conference,
  existingArtifact?: Artifact
): Promise<{ document: NativeDocument; searchable: string }> {
  const match = ARTIFACT.exec(reference.id)
  if (!match) invalid('Invalid Google Meet artifact reference.')
  const parent = match[1]!
  const beforeConference = existingConference ?? conference(await get(client, work, parent), parent)
  if (beforeConference.name !== parent)
    rejected('artifact_conference', 'Google Meet conference does not match its artifact.')
  const before = existingArtifact ?? artifact(await get(client, work, reference.id), reference.id)
  const participantName = new RegExp(`^${parent}/participants/${PART}$`)
  const entryName = new RegExp(`^${before.name}/entries/${PART}$`)
  if (reference.kind && reference.kind !== before.kind)
    invalid('Google Meet artifact type changed.')
  const title = `Google Meet ${before.kind === 'transcript' ? 'transcript' : 'smart notes'} — ${beforeConference.start}`
  const sections = [
    `${title}\nConference: ${parent}\nSpace: ${beforeConference.space}\nMeeting started: ${beforeConference.start}\nMeeting ended: ${beforeConference.end}\nArtifact: ${before.name}\nSource: ${before.url}`,
    before.kind === 'transcript'
      ? 'Google Meet API transcription. It can differ from the Google Docs file after that file is edited. API entries are retained for 30 days after the meeting ends.'
      : 'Smart notes metadata only. The note body was not retrieved. Use authorized Google Drive search or read to inspect the cited document.',
  ]
  let bytes = Buffer.byteLength(sections.join('\n\n'), 'utf8')
  const searchTerms: string[] = []
  if (before.kind === 'transcript') {
    const speakers = new Map<string, string>()
    await pages(client, work, `${parent}/participants`, 'participants', 250, 2, (value) => {
      const row = record(value)
      if (typeof row.name !== 'string' || !participantName.test(row.name))
        rejected('participant_name', AMBIGUOUS_PARTICIPANT)
      if (speakers.has(row.name)) rejected('participant_duplicate', AMBIGUOUS_PARTICIPANT)
      const identities = [row.signedinUser, row.anonymousUser, row.phoneUser].filter(
        (value) => value !== undefined
      )
      if (identities.length > 1)
        rejected('participant_identities', 'Google Meet returned conflicting speaker identities.')
      const identity = identities.length ? record(identities[0]) : undefined
      const name = identity?.displayName
      if (name !== undefined && typeof name !== 'string')
        rejected('participant_display_name', 'Google Meet returned an invalid speaker name.')
      speakers.set(
        row.name,
        typeof name === 'string' && name.trim() ? name : `Unresolved participant ${row.name}`
      )
    })
    const names = new Set<string>()
    let previousStart = Number.NEGATIVE_INFINITY
    await pages(client, work, `${before.name}/entries`, 'transcriptEntries', 100, 10, (value) => {
      const row = record(value)
      if (typeof row.name !== 'string' || !entryName.test(row.name))
        rejected('entry_name', MALFORMED_ENTRY)
      if (names.has(row.name)) rejected('entry_duplicate', MALFORMED_ENTRY)
      if (typeof row.participant !== 'string' || !participantName.test(row.participant))
        rejected('entry_participant', MALFORMED_ENTRY)
      if (typeof row.text !== 'string') rejected('entry_text', MALFORMED_ENTRY)
      if (
        !instant(row.startTime) ||
        !instant(row.endTime) ||
        Date.parse(row.endTime) < Date.parse(row.startTime)
      )
        rejected('entry_times', MALFORMED_ENTRY)
      if (Date.parse(row.startTime) < previousStart) rejected('entry_order', MALFORMED_ENTRY)
      if (row.languageCode !== undefined && typeof row.languageCode !== 'string')
        rejected('entry_language', MALFORMED_ENTRY)
      names.add(row.name)
      previousStart = Date.parse(row.startTime)
      const speaker = speakers.get(row.participant) ?? `Unresolved participant ${row.participant}`
      const section = `[${row.startTime} – ${row.endTime}] ${speaker}\nParticipant: ${row.participant}\nEntry: ${row.name}${row.languageCode ? `\nLanguage: ${row.languageCode}` : ''}\n${row.text}`
      bytes += 2 + Buffer.byteLength(section, 'utf8')
      if (bytes > MAX_CONTENT_BYTES)
        throw new MeetLimitError(
          'Google Meet transcript exceeds the 512 KiB complete-read limit. Open the source document.'
        )
      sections.push(section)
      searchTerms.push(speaker, row.text)
    })
    if (!names.size)
      rejected(
        'no_entries',
        'Google Meet returned no transcript entries. They may have expired; open the Google Docs source.'
      )
  }
  const afterConference = conference(await get(client, work, parent), parent)
  const after = artifact(await get(client, work, reference.id), reference.id)
  if (
    JSON.stringify(afterConference) !== JSON.stringify(beforeConference) ||
    JSON.stringify(after) !== JSON.stringify(before)
  )
    rejected(
      'changed_while_reading',
      'Google Meet source changed while reading. Search again before reading.'
    )
  const content = sections.join('\n\n')
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES)
    throw new MeetLimitError('Google Meet content exceeds the 512 KiB complete-read limit.')
  const revision = sha256Hex(content)
  if (reference.revision && reference.revision !== revision)
    invalid('Google Meet transcript changed since this result. Search again before reading.')
  return {
    document: {
      id: before.name,
      kind: before.kind,
      title,
      url: before.url,
      container: parent,
      containerName: beforeConference.space,
      eventStartAt: beforeConference.start,
      revision,
      content,
    },
    searchable:
      before.kind === 'transcript'
        ? searchTerms.join('\n')
        : `${title}\n${before.name}\n${beforeConference.space}`,
  }
}

export async function readGoogleMeet(
  client: NativeClient,
  reference: Pick<NativeDocument, 'id' | 'kind' | 'revision'>
): Promise<NativeDocument> {
  return (await readArtifact(client, reference, { remaining: MAX_WORK })).document
}

export async function searchGoogleMeet(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  const query = nativeText(input)
  if (input.filters?.modifiedAfter || input.filters?.modifiedBefore)
    invalid('Google Meet has no modification timestamp. Use meeting startDate and endDate filters.')
  if (
    [...query].length > 400 ||
    input.native?.cursor ||
    input.native?.modifiers ||
    input.native?.termClauses?.length ||
    input.native?.keywordOnly
  )
    invalid(
      'Google Meet accepts a literal phrase of at most 400 characters, without operators or continuation cursors.'
    )
  const kind = input.native?.kind
  if (kind && !['transcript', 'smart_notes'].includes(kind))
    invalid('Google Meet supports transcript and smart_notes kinds.')
  const filters: string[] = []
  const bounds = nativeDateBounds(input)
  if (bounds.start) filters.push(`start_time >= "${bounds.start}"`)
  if (bounds.end) filters.push(`start_time < "${bounds.end}"`)
  const project = input.native?.project
  if (project) {
    if (SPACE.test(project)) filters.push(`space.name = "${project}"`)
    else if (/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(project))
      filters.push(`space.meeting_code = "${project}"`)
    else
      invalid('Google Meet project must be a spaces/ID resource or an abc-defg-hij meeting code.')
  }
  const work = { remaining: MAX_WORK }
  const result = await get(client, work, 'conferenceRecords', {
    pageSize: String(MAX_SEARCH_CONFERENCES),
    ...(filters.length ? { filter: filters.join(' AND ') } : {}),
  })
  const meetings = list(result, 'conferenceRecords')
  let partial = Boolean(continuation(result)) || meetings.length > MAX_SEARCH_CONFERENCES
  let hydrated = 0
  /** The first item search skipped for failing a check, and whether any artifact was read at all. */
  let skipped: MeetValidationError | undefined
  let loaded = false
  const documents: NativeDocument[] = []
  const seen = new Set<string>()
  outer: for (const value of meetings.slice(0, MAX_SEARCH_CONFERENCES)) {
    if (isRecordLike(value) && !value.endTime) {
      partial = true
      continue
    }
    let meeting: Conference
    try {
      meeting = conference(value)
    } catch (error) {
      if (!(error instanceof MeetValidationError)) throw error
      skipped ??= error
      partial = true
      continue
    }
    for (const collection of kind === 'transcript'
      ? ['transcripts']
      : kind === 'smart_notes'
        ? ['smartNotes']
        : ['transcripts', 'smartNotes']) {
      try {
        const page = await get(client, work, `${meeting.name}/${collection}`, { pageSize: '10' })
        const artifacts = list(page, collection)
        if (continuation(page) || artifacts.length > 10) partial = true
        for (const row of artifacts.slice(0, 10)) {
          try {
            if (
              !isRecordLike(row) ||
              typeof row.name !== 'string' ||
              !row.name.startsWith(`${meeting.name}/${collection}/`)
            )
              rejected(
                'artifact_foreign',
                'Google Meet returned an artifact from another conference.'
              )
            if (row.state !== 'FILE_GENERATED') {
              partial = true
              continue
            }
            if (seen.has(row.name)) {
              partial = true
              continue
            }
            seen.add(row.name)
            if (hydrated >= MAX_SEARCH_ARTIFACTS) {
              partial = true
              break outer
            }
            hydrated++
            const source = artifact(row, row.name)
            const read = await readArtifact(client, { id: source.name }, work, meeting, source)
            loaded = true
            if (!query || read.searchable.toLowerCase().includes(query.toLowerCase()))
              documents.push(read.document)
          } catch (error) {
            if (!(error instanceof MeetValidationError)) throw error
            skipped ??= error
            partial = true
          }
        }
      } catch (error) {
        if (!(error instanceof MeetLimitError) && !(error instanceof MeetValidationError))
          throw error
        if (error instanceof MeetValidationError) skipped ??= error
        partial = true
        if (work.remaining <= 0) break outer
      }
    }
  }
  // With nothing read, the failed check is the answer, not an empty page.
  if (skipped && !loaded) throw skipped
  const limit = Math.max(1, Math.min(input.limit, MAX_SEARCH_ARTIFACTS))
  if (documents.length > limit) partial = true
  return {
    documents: documents.slice(0, limit),
    partial,
    hasMore: documents.length > limit,
    message: `Google Meet searches literal phrases locally in complete transcript entries and speaker names from at most 3 recent conferences and 5 generated artifacts. Conference records and API transcript entries expire 30 days after a meeting ends. Dates use meeting start time. Smart notes are metadata and Google Docs links only; search or read their bodies through Google Drive. No meeting titles, account-wide full-text search, or continuation are available.${
      partial
        ? ' Coverage is incomplete; narrow dates or a meeting space. Date ordering covers only examined meetings.'
        : ''
    }${
      skipped
        ? ' Some meetings were skipped because Google Meet returned data that failed validation.'
        : ''
    }`,
  }
}
