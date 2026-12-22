import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { compareStrings } from '@sim/utils/string'
import { z } from 'zod'
import {
  documentProblemForLog,
  gleanArtifactIdOf,
  type GleanArtifactLocation,
  gleanDocumentsSchema,
  isGoneProblem,
  isLastingProblem,
  isUnindexedProblem,
  readGleanArtifact,
  readGleanArtifactHistory,
  readGleanArtifactVersionText,
} from '@/lib/glean/artifacts'
import {
  createGleanTransientError,
  gleanFailureFields,
  GleanGoneError,
  GleanToolError,
  GleanUnreadableError,
  unlessRefused,
  unlessWithheld,
} from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import { remember } from '@/lib/glean/once'
import type { GleanReader } from '@/lib/glean/readers/reader'
import {
  createChatTimes,
  separateRegenerated,
  type VersionedText,
} from '@/lib/glean/readers/regenerated'
import { searchAllOfGlean } from '@/lib/glean/search'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import type {
  GleanMeetingItem,
  GleanMeetingPart,
  GleanMeetingPartRef,
  GleanMeetingPartsOf,
  GleanMeetingRef,
} from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

const logger = createLogger('GleanMeetingReader')

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const TRANSCRIPTS_PER_READ = 10
/** Recordings and parts without one on a page. Each can take several requests. */
const PAGE_SIZE = 100
const LOOKUPS_AT_ONCE = 4

/**
 * Glean opens the notes as the recording starts and writes the summary as it ends, each within
 * seconds.
 */
const MADE_WITHIN_MS = 5_000
/** How long after a recording its summary may still be written. */
const MADE_AFTERWARDS_MS = 15 * MINUTE_MS
/** The longest meeting whose notes and summary are joined without its transcript. */
const LONGEST_MEETING_MS = 4 * 60 * MINUTE_MS
/** How long Glean may take to index a recording's transcript once it ends. */
const INDEXED_WITHIN_MS = DAY_MS
/** The longest text taken for a placeholder. */
const PLACEHOLDER_MAX_LENGTH = 500
/** The section Glean's own summaries have. */
const SUMMARY_SECTION = /^#{1,6}\s+meeting flow\s*$/im
const PART_ATTACHMENT = /^ARTIFACTS_scribe_([\w-]+)$/
const CHAT_ATTACHMENT = /^ASSISTANT_chat_([\w-]+)$/

/** A summary or a person's notes. Glean gives both the same type. */
interface Part {
  /** Whether search finds it. */
  listed: boolean
  /** Its history, where that had to be read. */
  versions?: GleanArtifactLocation['versions']
  id: string
  title: string
  link: string
  createdAt?: Date
  updatedAt: Date
}

type MeetingParts = GleanMeetingPartsOf<Part>

interface Recording {
  title: string
  link: string
  /** When the recording started. */
  createdAt?: Date
  /** When it ended, unless the transcript was changed later. */
  updatedAt: Date
}

interface Transcript extends Recording {
  /** Every part attached to it, listed or not. */
  partIds: string[]
  /** The chats attached to it, one of which writes its summary. */
  chatIds: string[]
}

/** A part in full, with whatever else its history tells. */
interface PartText extends VersionedText {
  part: GleanMeetingPart
  createdAt?: Date
  owner?: GleanMeetingItem['owner']
}

const eventsSchema = z.object({
  has_more_results: z.boolean().optional(),
  events: z.array(
    z.object({
      title: z.string().optional(),
      /** A date with no time for an all-day event. */
      startTime: z.string().optional(),
      endTime: z.string().optional(),
      attendeeDetails: z
        .array(z.object({ email: z.string().optional(), name: z.string().optional() }))
        .optional(),
    })
  ),
})

const placeSchema = z.object({ madeAt: z.number(), link: z.string() })
type Place = z.infer<typeof placeSchema>

const linksSchema = z.array(z.string())
/** All that a session needs to go on with a listing that another began. */
const cursorSchema = z.object({
  /** When the parts were first listed. */
  partsListedAt: z.number(),
  /** How many recordings were read, and the last of them. */
  read: z.number(),
  last: placeSchema.optional(),
  /** Every part a recording named, or that was looked at without one. */
  partIds: z.array(z.string()),
  /** Recordings that did not open. */
  gone: linksSchema,
  refused: linksSchema,
  failed: linksSchema,
})
type MeetingCursor = z.infer<typeof cursorSchema>

const titleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()
const isDefined = <T>(value: T | undefined): value is T => value !== undefined

/** Whether Glean holds no transcript for a recording that ended long enough ago to have one. */
const isNeverIndexed = ({ updatedAt }: Recording, problemType: string) =>
  isUnindexedProblem(problemType) && Date.now() - updatedAt.getTime() > INDEXED_WITHIN_MS

/** Only a tool failure after its own retries is local. Transport and sign-in failures still stop discovery. */
async function lookup<T>(
  operation: string,
  read: () => Promise<T>,
  affected = 1
): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof GleanToolError) || error.category !== 'provider_unavailable') throw error
    logger.warn('Glean meeting lookup failed', {
      operation,
      affected,
      ...gleanFailureFields(error),
    })
    return null
  }
}

function partOf(result: GleanSearchResult): Part {
  return {
    listed: true,
    id: gleanArtifactIdOf(result),
    title: result.title,
    link: result.link,
    createdAt: result.createdAt,
    updatedAt: result.updatedAt,
  }
}

/**
 * Whether a summary that search does not find is only what Glean puts in its place when a meeting
 * gave it too little to write from. No wording is compared, since Glean can change that: it is
 * short and has no heading, and search does find the summaries Glean wrote.
 */
function isPlaceholder(markdown: string): boolean {
  return markdown.length <= PLACEHOLDER_MAX_LENGTH && !/^#{1,6}\s/m.test(markdown)
}

const isBlank = (markdown: string) => markdown.trim() === ''

function openedWithRecording(
  part: { createdAt?: Date },
  transcript: Recording | undefined
): boolean {
  return madeTogether(part.createdAt, transcript?.createdAt)
}

function madeTogether(one: Date | undefined, other: Date | undefined): boolean {
  if (!one || !other) return false
  return Math.abs(one.getTime() - other.getTime()) <= MADE_WITHIN_MS
}

/**
 * The meetings in one transcript's parts: a single one when it is clear which part is which. People
 * a meeting is shared with see its summary and never its notes, so a part is the summary only when
 * its transcript proves it, whatever the part says: notes are opened as the recording starts, and
 * the summary is written once it has ended. Anything else is the notes.
 */
function joinByTranscript(parts: Part[], transcript: Transcript): MeetingParts[] {
  const hasNotes = parts.some((part) => openedWithRecording(part, transcript))
  const isSummary = (part: Part) => {
    if (!part.createdAt || openedWithRecording(part, transcript)) return false
    if (madeTogether(part.createdAt, transcript.updatedAt)) return true
    // It can take longer, and beside the notes there is nothing else that it could be.
    const delay = part.createdAt.getTime() - transcript.updatedAt.getTime()
    return hasNotes && parts.length === 2 && delay >= 0 && delay <= MADE_AFTERWARDS_MS
  }
  const [summary, ...others] = parts.filter(isSummary)
  const notes = parts.filter((part) => part !== summary)
  if (summary && others.length === 0 && notes.length === 1) return [{ summary, notes: notes[0] }]
  return parts.map((part) => (isSummary(part) ? { summary: part } : { notes: part }))
}

const placeOf = ({ createdAt, link }: { createdAt?: Date; link: string }): Place => ({
  madeAt: createdAt?.getTime() ?? 0,
  link,
})

/** Oldest first, so that what is made while a listing runs comes after what it has read. */
const comparePlaces = (one: Place, other: Place) =>
  one.madeAt - other.madeAt || compareStrings(one.link, other.link)

const inOrder = <T extends { createdAt?: Date; link: string }>(items: T[]): T[] =>
  [...items].sort((one, other) => comparePlaces(placeOf(one), placeOf(other)))

/**
 * The first of the parts that no transcript has, in order. They are cut only where more time passes
 * than a meeting lasts, so no part of a later page can belong with one of these, or could have been
 * taken for it.
 */
function firstApart(parts: Part[], count: number): Part[] {
  const isCloseToNext = (index: number) => {
    const [madeAt, nextMadeAt] = [parts[index].createdAt, parts[index + 1].createdAt]
    return !!madeAt && !!nextMadeAt && nextMadeAt.getTime() - madeAt.getTime() <= LONGEST_MEETING_MS
  }
  let end = Math.min(count, parts.length)
  while (end > 0 && end < parts.length && isCloseToNext(end - 1)) end++
  return parts.slice(0, end)
}

/** Whether a part may be of a meeting whose transcript could not be read. */
function mayBelongTo(part: Part, recording: Recording): boolean {
  if (!part.createdAt || !recording.createdAt) {
    return titleKey(part.title) === titleKey(recording.title)
  }
  const madeAt = part.createdAt.getTime()
  return (
    madeAt >= recording.createdAt.getTime() - MADE_WITHIN_MS &&
    madeAt <= recording.updatedAt.getTime() + MADE_AFTERWARDS_MS
  )
}

/** Joins parts into meetings by transcript. Those that no transcript has are left over. */
function joinByTranscripts(parts: Part[], transcripts: Transcript[]) {
  const unclaimed = new Map(parts.map((part) => [part.id, part]))
  const meetings: MeetingParts[] = []
  for (const transcript of transcripts) {
    const attached = transcript.partIds.map((id) => unclaimed.get(id)).filter(isDefined)
    for (const part of attached) unclaimed.delete(part.id)
    meetings.push(...joinByTranscript(attached, transcript))
  }
  return { meetings, unclaimed: [...unclaimed.values()] }
}

/**
 * Joins a summary to the notes of the same title that were opened before it, within a meeting's
 * length. Only where neither has another candidate: a daily meeting keeps one title for months.
 */
function joinByTitle(
  parts: Part[],
  summaries: ReadonlySet<Part>,
  unknown: ReadonlySet<Part>
): MeetingParts[] {
  const groups = new Map<string, Part[]>()
  for (const part of parts) {
    const key = titleKey(part.title)
    const group = groups.get(key)
    if (group) group.push(part)
    else groups.set(key, [part])
  }
  return [...groups.values()].flatMap((group) => {
    const fits = (notes: Part, summary: Part) => {
      if (!notes.createdAt || !summary.createdAt) return false
      const gap = summary.createdAt.getTime() - notes.createdAt.getTime()
      return gap > 0 && gap <= LONGEST_MEETING_MS
    }
    // An unclassified part could be notes or a summary. Hold its possible partners and
    // competing matches, so that skipping a candidate never makes a pairing look unique.
    const held = new Set(group.filter((part) => unknown.has(part)))
    const couldPair = (notes: Part, summary: Part) =>
      !summaries.has(notes) &&
      (summaries.has(summary) || unknown.has(summary)) &&
      fits(notes, summary)
    // Set iteration visits newly added partners too.
    for (const part of held) {
      for (const other of group) {
        if (couldPair(part, other) || couldPair(other, part)) held.add(other)
      }
    }
    const allNotes = group.filter((part) => !held.has(part) && !summaries.has(part))
    const allSummaries = group.filter((part) => !held.has(part) && summaries.has(part))
    const joined = new Map<Part, Part>()
    for (const summary of allSummaries) {
      const [notes, ...others] = allNotes.filter((candidate) => fits(candidate, summary))
      if (!notes || others.length > 0) continue
      if (allSummaries.filter((candidate) => fits(notes, candidate)).length > 1) continue
      joined.set(notes, summary)
    }
    const taken = new Set(joined.values())
    return [
      ...allNotes.map((notes) => ({ notes, summary: joined.get(notes) })),
      ...allSummaries.filter((summary) => !taken.has(summary)).map((summary) => ({ summary })),
    ]
  })
}

/**
 * A summary that search does not find may be a placeholder. Once search finds it, it is known to be
 * real, and it has to be read again though nothing in it changed.
 */
function versionKeyOf(part: Part, isSummary: boolean): string {
  const updated = part.updatedAt.toISOString()
  return isSummary && !part.listed ? `${updated} unlisted` : updated
}

function refOf({ summary, notes }: MeetingParts): GleanMeetingRef {
  const main = summary ?? notes
  if (!main) throw new Error('A meeting has at least one part')
  const updatedAt = new Date(
    Math.max(...[summary, notes].filter(isDefined).map((part) => part.updatedAt.getTime()))
  )
  return {
    kind: 'meeting',
    externalId: main.id,
    // In the order of their IDs, so that it stays the same whichever part turns out to be which.
    versionKey: [summary, notes]
      .filter(isDefined)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((part) => versionKeyOf(part, part === summary))
      .join('|'),
    title: main.title,
    sourceUrl: main.link,
    updatedAt,
    ownedByCaller: true,
    parts: partsOf(
      summary && { externalId: summary.id, versionKey: versionKeyOf(summary, true) },
      notes && { externalId: notes.id, versionKey: versionKeyOf(notes, false) }
    ),
  }
}

function partsOf<T>(summary: T | undefined, notes: T | undefined): GleanMeetingPartsOf<T> {
  if (summary !== undefined) return { summary, notes }
  if (notes !== undefined) return { notes }
  throw new GleanGoneError()
}

export function createMeetingReader(mcp: GleanMcp): GleanReader<'meeting'> {
  /** The person's transcripts as search lists them, without the text it shows. */
  const recordings = remember(async (): Promise<Recording[]> => {
    const results = await searchAllOfGlean(mcp, {
      owner: 'me',
      filter: 'app:meetingnotes',
      sources: ['scribe', 'meetingnotes'],
    })
    return inOrder(
      results.map(({ title, link, createdAt, updatedAt }) => ({
        title,
        link,
        createdAt,
        updatedAt,
      }))
    )
  })

  const chatTimes = createChatTimes(mcp)

  /** The person's summaries and notes that search finds. */
  const listedParts = remember(async (): Promise<Part[]> => {
    const results = await searchAllOfGlean(mcp, {
      app: 'artifacts',
      owner: 'me',
      filter: 'type:scribe',
    })
    return inOrder(results.map(partOf))
  })

  /**
   * Which parts each transcript has. One that could not be opened is `gone` when Glean no longer has
   * it, `empty` when Glean has had long enough to index it and holds no transcript, `refused` when
   * asking again would not help, and `failed` otherwise. An empty one counts as neither opened nor
   * unopened, though it still keeps a listing from passing for complete: what it would have named is
   * not known. The transcript's text goes no further than this function.
   */
  const readTranscripts = async (
    listed: Recording[],
    purpose: 'discovery' | 'read'
  ): Promise<{
    opened: Transcript[]
    gone: Recording[]
    empty: Recording[]
    refused: Recording[]
    failed: Recording[]
  }> => {
    const problems = new Map<string, number>()
    let missing = 0
    const readBatch = async (batch: Recording[]) => {
      const opened: Transcript[] = []
      const gone: Recording[] = []
      const empty: Recording[] = []
      const refused: Recording[] = []
      const failed: Recording[] = []
      const { documents } = parseGleanAnswer(
        'read_document',
        gleanDocumentsSchema,
        await mcp.call('read_document', { urls: batch.map(({ link }) => link) })
      )
      for (const recording of batch) {
        const document = documents.find(({ url }) => url === recording.link)
        if (!document) {
          if (purpose === 'read')
            throw new GleanUnreadableError('unexpected_shape', 'read_document: url')
          failed.push(recording)
          missing++
          continue
        }
        if (document.problemType) {
          const { problemType } = document
          const code = documentProblemForLog(problemType)
          problems.set(code, (problems.get(code) ?? 0) + 1)
          if (isGoneProblem(problemType)) gone.push(recording)
          else if (isNeverIndexed(recording, problemType)) empty.push(recording)
          else (isLastingProblem(problemType) ? refused : failed).push(recording)
          continue
        }
        const idsOf = (attachment: RegExp) =>
          (document.attachments ?? []).flatMap(
            ({ fileId }) => attachment.exec(fileId ?? '')?.[1] ?? []
          )
        opened.push({
          ...recording,
          partIds: idsOf(PART_ATTACHMENT),
          chatIds: idsOf(CHAT_ATTACHMENT),
        })
      }
      return { opened, gone, empty, refused, failed }
    }
    const batches = chunkArray(listed, TRANSCRIPTS_PER_READ)
    try {
      const read = await mapWithConcurrency(batches, LOOKUPS_AT_ONCE, async (batch) => {
        if (purpose === 'read') return readBatch(batch)
        const result = await lookup('read_document', () => readBatch(batch), batch.length)
        return result ?? { opened: [], gone: [], empty: [], refused: [], failed: batch }
      })
      // A reply missing every requested URL cannot establish even a partial listing.
      if (missing > 0 && missing === listed.length) {
        throw new GleanUnreadableError('unexpected_shape', 'read_document: url')
      }
      return {
        opened: read.flatMap(({ opened }) => opened),
        gone: read.flatMap(({ gone }) => gone),
        empty: read.flatMap(({ empty }) => empty),
        refused: read.flatMap(({ refused }) => refused),
        failed: read.flatMap(({ failed }) => failed),
      }
    } finally {
      if (missing) problems.set('missing_document', missing)
      if (problems.size > 0) {
        logger.warn('Glean could not open meeting transcripts', {
          recordings: listed.length,
          problemCounts: Object.fromEntries(problems),
        })
      }
    }
  }

  /**
   * A part that a transcript names and search does not find, such as short notes. Its history has
   * its dates and not its text; its title is the transcript's, as a listed part's is.
   * Where Glean will not give the history, the transcript's date stands in, so that reading the
   * part tells what is wrong with it.
   *
   * @returns Nothing for one that is deleted or empty.
   */
  const findPart = async (transcript: Transcript, id: string): Promise<Part | undefined> => {
    try {
      const { value } = await unlessRefused(() => readGleanArtifactHistory(mcp, id))
      const latest = value?.at(-1)
      if (value?.length === 1 && latest?.contentSize === 0) return undefined
      const updatedAt = latest?.updatedAt ?? latest?.createdAt ?? transcript.updatedAt
      const link = new URL(`/library/${id}`, transcript.link).href
      const { title } = transcript
      const createdAt = value?.[0].createdAt
      return {
        listed: false,
        versions: value,
        id,
        title,
        link,
        createdAt,
        updatedAt,
      }
    } catch (error) {
      if (error instanceof GleanGoneError) return undefined
      throw error
    }
  }

  /** The parts only their transcripts name, less those a listing has dealt with. */
  const findUnlisted = async (transcripts: Transcript[], dealtWith: ReadonlySet<string>) => {
    const naming = new Map<string, Transcript>()
    for (const transcript of transcripts) {
      for (const id of transcript.partIds) {
        if (!dealtWith.has(id) && !naming.has(id)) naming.set(id, transcript)
      }
    }
    for (const { id } of await listedParts.get()) naming.delete(id)
    const missing = new Set<string>()
    const parts = await mapWithConcurrency(
      [...naming],
      LOOKUPS_AT_ONCE,
      async ([id, transcript]) => {
        const part = await lookup('findUnlisted', () => findPart(transcript, id))
        if (part === null) missing.add(id)
        return part ?? undefined
      }
    )
    // Hold the whole pair. A listed sibling must not become an unrelated standalone meeting.
    const incomplete = transcripts.filter((t) => t.partIds.some((id) => missing.has(id)))
    const held = new Set(incomplete.flatMap((t) => t.partIds))
    return { parts: parts.filter(isDefined), held, unopened: incomplete.length }
  }

  const readPart = async (
    ref: GleanMeetingPartRef | undefined,
    sourceUrl: string | undefined
  ): Promise<PartText | undefined> => {
    if (!ref) return undefined
    try {
      const history = await unlessRefused(() => readGleanArtifactHistory(mcp, ref.externalId))
      const artifact = await readGleanArtifact(mcp, {
        artifactId: ref.externalId,
        sourceUrl,
        type: 'scribe',
        versions: history.value,
      })
      if (artifact.body === undefined) {
        throw new GleanUnreadableError('unexpected_shape', 'get_artifact_version: content')
      }
      const { createdAt, owner, body } = artifact
      const versions = history.value ?? []
      const texts = new Map([[versions.at(-1)?.version, body]])
      const textOf: PartText['textOf'] = async (version) => {
        const text =
          texts.get(version.version) ??
          (await readGleanArtifactVersionText(mcp, ref.externalId, version))
        texts.set(version.version, text)
        return text
      }
      return { part: { ...ref, markdown: body }, versions, textOf, createdAt, owner }
    } catch (error) {
      if (error instanceof GleanGoneError) return undefined
      throw error
    }
  }

  /**
   * Whether a part whose transcript is gone is the summary, going by how it was first saved. Glean
   * writes a summary at once, with a section of its own; what a person types or pastes changes the
   * page in place. One that was changed since, or whose history does not say, is not called it.
   */
  const isUntouchedSummary = async ({ id }: Part): Promise<boolean> => {
    try {
      const { value } = await unlessRefused(async () => {
        const readOnlyVersion = async () => {
          const [first, ...later] = await readGleanArtifactHistory(mcp, id)
          const isUntouched = first.version === 1 && first.hasInPlaceUpdates === false
          return isUntouched && later.length === 0 ? first : undefined
        }
        const version = await readOnlyVersion()
        if (!version) return false
        if (!SUMMARY_SECTION.test(await readGleanArtifactVersionText(mcp, id, version)))
          return false
        // It may have been typed on between the two answers.
        return (await readOnlyVersion()) !== undefined
      })
      return value ?? false
    } catch (error) {
      if (error instanceof GleanGoneError) return false
      throw error
    }
  }

  /**
   * The meetings in parts that no transcript has. One that may be of a transcript still to be read
   * is left out, with its other part, since whatever it is called now is what it stays. Nor is the
   * text asked about one whose transcript is there and may yet tell.
   */
  const joinWithoutTranscript = async (
    parts: Part[],
    { failed, present }: { failed: Recording[]; present: Recording[] }
  ) => {
    const mayBeOfAny = (part: Part, all: Recording[]) =>
      all.some((recording) => mayBelongTo(part, recording))
    const untold = parts.filter((part) => !mayBeOfAny(part, [...failed, ...present]))
    const answers = await mapWithConcurrency(untold, LOOKUPS_AT_ONCE, (part) =>
      lookup('joinWithoutTranscript', () => isUntouchedSummary(part))
    )
    const summaries = new Set(untold.filter((_part, index) => answers[index]))
    const unknown = new Set(untold.filter((_part, index) => answers[index] === null))
    const meetings = joinByTitle(parts, summaries, unknown).filter(
      ({ summary, notes }) =>
        ![summary, notes].filter(isDefined).some((part) => mayBeOfAny(part, failed))
    )
    return { meetings, unopened: unknown.size }
  }

  /**
   * Whether a meeting has anything to import. One that search finds a part of does. One that it
   * does not may be a placeholder and a page nobody wrote on, so those are read, notes first. A
   * part that cannot be read counts, so that importing it says what is wrong.
   */
  const hasContent = async ({ summary, notes }: MeetingParts): Promise<boolean> => {
    if (summary?.listed || notes?.listed) return true
    // Whatever the latest version holds, an earlier one may have what the person typed.
    if (notes?.versions && notes.versions.length > 1) return true
    for (const part of [notes, summary].filter(isDefined)) {
      try {
        const { value } = await unlessWithheld(() =>
          readGleanArtifact(mcp, {
            artifactId: part.id,
            sourceUrl: part.link,
            type: 'scribe',
            versions: part.versions,
          })
        )
        const text = value?.body
        if (text === undefined) return true
        if (!isBlank(text) && !(part === summary && isPlaceholder(text))) return true
      } catch (error) {
        if (error instanceof GleanUnreadableError) return true
        if (!(error instanceof GleanGoneError)) throw error
      }
    }
    return false
  }

  const isListed = async (partId: string) =>
    (await listedParts.get()).some(({ id }) => id === partId)

  /** Whether a part of a meeting has text worth keeping in Sim. */
  const isWritten = async ({ markdown, externalId }: GleanMeetingPart, isSummary: boolean) => {
    if (isBlank(markdown)) return false
    return !isSummary || !isPlaceholder(markdown) || isListed(externalId)
  }

  /**
   * The recording that some notes were opened with and are attached to.
   *
   * @throws {GleanToolError} If that could be one Glean has and did not open.
   */
  const findRecording = async ({ part, createdAt }: PartText): Promise<Transcript | undefined> => {
    const near = (await recordings.get()).filter((one) => madeTogether(createdAt, one.createdAt))
    const { opened, failed } = await readTranscripts(near, 'read')
    const own = opened.find(({ partIds }) => partIds.includes(part.externalId))
    if (!own && failed.length > 0) throw new GleanToolError('read_document', 'provider_unavailable')
    return own
  }

  /** The text of notes with several versions, apart from any summary saved over it. */
  const separate = async (notes: PartText) => {
    const recording = await findRecording(notes)
    const separated = await separateRegenerated(chatTimes, notes, recording, isPlaceholder, () =>
      isListed(notes.part.externalId)
    )
    if (!separated.hasGenerated) return separated
    // Text typed since the history was read would pass for Glean's.
    const now = await readGleanArtifactHistory(mcp, notes.part.externalId).then(
      (versions) => versions.at(-1),
      (error: unknown) => {
        // Only the notes are gone, and reading again finds whatever is left.
        if (error instanceof GleanGoneError) return undefined
        throw error
      }
    )
    const before = notes.versions.at(-1)
    const isSame =
      now?.version === before?.version &&
      now?.updatedAt?.getTime() === before?.updatedAt?.getTime() &&
      now?.hasInPlaceUpdates === before?.hasInPlaceUpdates
    if (!isSame) throw createGleanTransientError('provider_unavailable')
    return separated
  }

  /** Files the texts of a meeting's parts as its summary and its notes. */
  const fileTexts = async (
    ref: GleanMeetingRef,
    summary: PartText | undefined,
    notes: PartText | undefined
  ): Promise<{
    summary?: GleanMeetingPart
    notes?: GleanMeetingPart
    /** Set for a summary known to be real, whatever it looks like. */
    isRegenerated?: boolean
  }> => {
    if (!notes || notes.versions.length < 2) return { summary: summary?.part, notes: notes?.part }
    const separated = await separate(notes)
    return {
      // It takes the place of the summary Glean first wrote, which may be missing.
      summary: separated.summary
        ? {
            externalId: (ref.parts.summary ?? notes.part).externalId,
            versionKey: notes.part.versionKey,
            ...separated.summary,
          }
        : summary?.part,
      notes: { ...notes.part, markdown: separated.notes },
      isRegenerated: separated.summary !== undefined,
    }
  }

  /** The one calendar event with the meeting's title that was on when its first part was made. */
  const findEvent = async (title: string, madeAt: Date) => {
    const day = (offset: number) =>
      new Date(madeAt.getTime() + offset * DAY_MS).toISOString().slice(0, 10)
    const { value } = await unlessWithheld(async () =>
      parseGleanAnswer(
        'meeting_lookup',
        eventsSchema,
        await mcp.call('meeting_lookup', { query: title, after: day(-2), before: day(2) })
      )
    )
    const events = (value?.events ?? [])
      .map((event) => ({
        ...event,
        startedAt: new Date(event.startTime ?? Number.NaN),
        endedAt: new Date(event.endTime ?? Number.NaN),
      }))
      .filter(
        (event) =>
          event.startTime?.includes('T') &&
          event.startedAt <= event.endedAt &&
          titleKey(event.title ?? '') === titleKey(title) &&
          event.startedAt.getTime() - 15 * MINUTE_MS <= madeAt.getTime() &&
          event.endedAt.getTime() + 30 * MINUTE_MS >= madeAt.getTime()
      )
    // An event left out of the answer could match as well.
    return events.length === 1 && !value?.has_more_results ? events[0] : undefined
  }

  return {
    requiredTools: ['search', 'read_document'],

    /**
     * Lists a page of recordings with the parts of each, then what parts are left, and ignores
     * `since`. A meeting's two parts are separate results with their own dates, so a page or a
     * filter of Glean's could hold one without the other: both lists are taken whole first, and
     * again by a session that goes on with the listing.
     */
    async discover({ cursor }) {
      const at = cursor ? cursorSchema.parse(JSON.parse(cursor)) : undefined
      const step = async <T>(operation: string, work: () => Promise<T>): Promise<T> => {
        try {
          return await work()
        } catch (error) {
          logger.warn('Glean meeting discovery failed', {
            operation,
            recordingsRead: at?.read ?? 0,
            ...gleanFailureFields(error),
          })
          throw error
        }
      }
      // The parts before the recordings, or a new one could be found without its recording.
      const found = await step('listParts', () => (at ? listedParts.get() : listedParts.refresh()))
      const partsListedAt = at?.partsListedAt ?? Date.now()
      const all = await step('listRecordings', () => (at ? recordings.get() : recordings.refresh()))
      const last = at?.last
      const left = last ? all.filter((one) => comparePlaces(placeOf(one), last) > 0) : all
      const read = at?.read ?? 0
      if (all.length - left.length > read) {
        // One turned up among those already read, so its parts would pass for parts without any.
        throw new ConnectorSourceError('The recordings have changed', 409, 'request_rejected')
      }
      const batch = left.slice(0, PAGE_SIZE)
      const isEachRead = batch.length === left.length
      const { opened: transcripts, ...unread } = await step('read_document', () =>
        readTranscripts(batch, 'discovery')
      )
      const linksOf = (recordings: Recording[]) => recordings.map(({ link }) => link)
      const unreadSoFar = (why: 'gone' | 'refused' | 'failed') =>
        new Set([...(at?.[why] ?? []), ...linksOf(unread[why])])
      // One Glean never indexed will not tell its parts either, so they are told as a gone one's are.
      const gone = new Set([...unreadSoFar('gone'), ...linksOf(unread.empty)])
      const [refused, failed] = [unreadSoFar('refused'), unreadSoFar('failed')]

      const before = new Set(at?.partIds)
      const parts = found.filter(({ id }) => !before.has(id))
      const unlisted = await step('findUnlisted', () => findUnlisted(transcripts, before))
      const available = [...parts, ...unlisted.parts].filter((part) => !unlisted.held.has(part.id))
      const { meetings: told, unclaimed } = joinByTranscripts(available, transcripts)
      // One made since may be of a recording read before it was, which the next listing can tell.
      const apart = isEachRead
        ? unclaimed.filter(({ createdAt }) => !createdAt || createdAt.getTime() <= partsListedAt)
        : []
      const untold = firstApart(apart, PAGE_SIZE - batch.length)
      const joined = await step('joinWithoutTranscript', () =>
        joinWithoutTranscript(untold, {
          failed: all.filter(({ link }) => failed.has(link)),
          present: all.filter(({ link }) => !failed.has(link) && !gone.has(link)),
        })
      )
      const unopened = unlisted.unopened + joined.unopened
      const meetings = [...told, ...joined.meetings]
      const worthReading = await step('hasContent', () =>
        mapWithConcurrency(meetings, LOOKUPS_AT_ONCE, hasContent)
      )
      const kept = meetings.filter((_meeting, index) => worthReading[index])
      const keptIds = new Set(kept.flatMap(({ summary, notes }) => [summary?.id, notes?.id]))
      // A refused recording's parts are listed without it, so only one with none may be missing,
      // which shows once the parts that the others have are known.
      const mayHaveMore = isEachRead
        ? all.filter(
            (recording) =>
              refused.has(recording.link) && !unclaimed.some((part) => mayBelongTo(part, recording))
          )
        : []

      const hasMore = !isEachRead || untold.length < apart.length
      const next: MeetingCursor = {
        partsListedAt,
        read: read + batch.length,
        last: batch.length > 0 ? placeOf(batch[batch.length - 1]) : last,
        partIds: [
          ...new Set([
            ...before,
            ...transcripts.flatMap(({ partIds }) => partIds),
            ...untold.map(({ id }) => id),
          ]),
        ],
        gone: [...gone],
        refused: isEachRead ? [] : [...refused],
        failed: [...failed],
      }
      return {
        refs: kept.map(refOf),
        hasMore,
        nextCursor: hasMore ? JSON.stringify(next) : undefined,
        // What an unread transcript would have named must not be taken for gone from Glean.
        coverage:
          unopened === 0 && Object.values(unread).every(({ length }) => length === 0)
            ? 'full'
            : 'since',
        notImportable: transcripts.filter(
          ({ partIds }) =>
            !partIds.some((id) => keptIds.has(id) || before.has(id) || unlisted.held.has(id))
        ).length,
        unopened: unopened + unread.failed.length + mayHaveMore.length,
      }
    },

    async read(ref) {
      const [summary, notes] = await Promise.all([
        readPart(ref.parts.summary, ref.sourceUrl),
        readPart(ref.parts.notes, ref.sourceUrl),
      ])
      const filed = await fileTexts(ref, summary, notes)
      const { summary: asSummary, notes: asNotes, isRegenerated } = filed
      const keptSummary =
        asSummary && (isRegenerated || (await isWritten(asSummary, true))) ? asSummary : undefined
      const keptNotes = asNotes && (await isWritten(asNotes, false)) ? asNotes : undefined
      const isEmpty = !keptSummary && !keptNotes
      const parts = isEmpty
        ? partsOf(
            asSummary && { ...asSummary, markdown: '' },
            asNotes && { ...asNotes, markdown: '' }
          )
        : partsOf(keptSummary, keptNotes)
      const madeAt = [summary?.createdAt, notes?.createdAt]
        .filter(isDefined)
        .sort((a, b) => a.getTime() - b.getTime())[0]
      const event = madeAt && (await findEvent(ref.title, madeAt))
      return {
        ...ref,
        parts,
        createdAt: madeAt,
        owner: summary?.owner ?? notes?.owner,
        startedAt: event?.startedAt,
        endedAt: event?.endedAt,
        attendees: (event?.attendeeDetails ?? []).map(({ email, name }) => ({
          email,
          // Glean repeats the email where it has no name.
          name: name === email ? undefined : name,
        })),
      }
    },
  }
}
