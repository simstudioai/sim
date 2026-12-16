import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { z } from 'zod'
import {
  gleanArtifactIdOf,
  gleanDocumentsSchema,
  readGleanArtifact,
  readGleanArtifactHistory,
} from '@/lib/glean/artifacts'
import {
  GleanGoneError,
  GleanUnreadableError,
  unlessRefused,
  unlessWithheld,
} from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import type { GleanReader } from '@/lib/glean/readers/reader'
import { searchAllOfGlean } from '@/lib/glean/search'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import type {
  GleanMeetingItem,
  GleanMeetingPart,
  GleanMeetingPartRef,
  GleanMeetingPartsOf,
  GleanMeetingRef,
} from '@/lib/glean/types'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const TRANSCRIPTS_PER_READ = 10
const LOOKUPS_AT_ONCE = 4

/**
 * Glean opens the notes as the recording starts and writes the summary as it ends, each within
 * seconds.
 */
const MADE_WITHIN_MS = 5_000
/** The longest meeting whose notes and summary are joined by their title alone. */
const LONGEST_MEETING_MS = 4 * 60 * MINUTE_MS
/** The section every summary Glean writes has. */
const SUMMARY_SECTION = /^#{1,6}\s+meeting flow\s*$/im
const PART_ATTACHMENT = /^ARTIFACTS_scribe_([\w-]+)$/

/** A summary or a person's notes. Glean gives both the same type. */
interface Part {
  id: string
  title: string
  link: string
  createdAt?: Date
  updatedAt: Date
  /** As far as the search result shows. A part that does not may still turn out to be one. */
  readsAsSummary: boolean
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

const timeOf = (part: Part) => (part.createdAt ?? part.updatedAt).getTime()
const titleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()
const isDefined = <T>(value: T | undefined): value is T => value !== undefined

function partOf(result: GleanSearchResult): Part {
  return {
    id: gleanArtifactIdOf(result),
    title: result.title,
    link: result.link,
    createdAt: result.createdAt,
    updatedAt: result.updatedAt,
    readsAsSummary: SUMMARY_SECTION.test(result.snippet),
  }
}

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
 * Says what a part with no partner is. People a meeting is shared with see its summary and never
 * its notes, so a part is the summary only when there is evidence for it, and the notes otherwise.
 * One opened with the recording is the notes whatever it says. Without a transcript to tell the
 * time by, reading the part in full can still show that such notes are the summary.
 */
function loneMeeting(part: Part, transcript?: Transcript): MeetingParts {
  const isSummary = part.readsAsSummary || madeTogether(part.createdAt, transcript?.updatedAt)
  return isSummary && !openedWithRecording(part, transcript) ? { summary: part } : { notes: part }
}

/** The meetings in one transcript's parts: a single one when it is clear which part is which. */
function joinByTranscript(parts: Part[], transcript: Transcript): MeetingParts[] {
  if (parts.length === 2) {
    const [first, second] = [...parts].sort((a, b) => timeOf(a) - timeOf(b))
    // The notes are opened as the meeting starts, and the summary is written once it has ended.
    const writtenAfter =
      (second.createdAt && second.createdAt >= transcript.updatedAt) ||
      (madeTogether(second.createdAt, transcript.updatedAt) &&
        !openedWithRecording(second, transcript))
    if (openedWithRecording(first, transcript) && writtenAfter) {
      return [{ notes: first, summary: second }]
    }
    const [summary, notes] = first.readsAsSummary ? [first, second] : [second, first]
    const isClear = summary.readsAsSummary && !notes.readsAsSummary
    if (isClear && !openedWithRecording(summary, transcript)) return [{ summary, notes }]
  }
  return parts.map((part) => loneMeeting(part, transcript))
}

/**
 * Pairs notes with the summary that has the same title and was written within a meeting's length
 * after them. Only when neither has another candidate: a daily meeting keeps one title for months.
 */
function joinByTitle(parts: Part[]): MeetingParts[] {
  const byTitle = new Map<string, Part[]>()
  for (const part of parts) {
    const group = byTitle.get(titleKey(part.title)) ?? []
    byTitle.set(titleKey(part.title), [...group, part])
  }
  return [...byTitle.values()].flatMap((group) => {
    const summaries = group.filter(({ readsAsSummary }) => readsAsSummary)
    const notes = group.filter(({ readsAsSummary }) => !readsAsSummary)
    const fits = (note: Part, summary: Part) => {
      const gap = timeOf(summary) - timeOf(note)
      return gap >= 0 && gap <= LONGEST_MEETING_MS
    }
    const joined = new Set<Part>()
    const meetings = summaries.flatMap((summary): MeetingParts[] => {
      const [note, ...others] = notes.filter((candidate) => fits(candidate, summary))
      if (!note || others.length > 0) return []
      if (summaries.filter((candidate) => fits(note, candidate)).length > 1) return []
      joined.add(summary).add(note)
      return [{ summary, notes: note }]
    })
    return [
      ...meetings,
      ...group.filter((part) => !joined.has(part)).map((part) => loneMeeting(part)),
    ]
  })
}

/** Joins listed parts into meetings: by transcript where one is left, otherwise by title. */
function groupIntoMeetings(parts: Part[], transcripts: Transcript[]): MeetingParts[] {
  const unclaimed = new Map(parts.map((part) => [part.id, part]))
  const meetings: MeetingParts[] = []
  for (const transcript of transcripts) {
    const attached = transcript.partIds.map((id) => unclaimed.get(id)).filter(isDefined)
    for (const part of attached) unclaimed.delete(part.id)
    meetings.push(...joinByTranscript(attached, transcript))
  }
  return [...meetings, ...joinByTitle([...unclaimed.values()])]
}

function partRefOf(part: Part): GleanMeetingPartRef {
  return { externalId: part.id, versionKey: part.updatedAt.toISOString() }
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
      .map((part) => part.updatedAt.toISOString())
      .join('|'),
    title: main.title,
    sourceUrl: main.link,
    updatedAt,
    ownedByCaller: true,
    parts: partsOf(summary && partRefOf(summary), notes && partRefOf(notes)),
  }
}

function partsOf<T>(summary: T | undefined, notes: T | undefined): GleanMeetingPartsOf<T> {
  if (summary !== undefined) return { summary, notes }
  if (notes !== undefined) return { notes }
  throw new GleanGoneError()
}

export function createMeetingReader(mcp: GleanMcp): GleanReader<'meeting'> {
  let recordings: Promise<Recording[]> | undefined

  /** The person's transcripts as search lists them, without the text it shows. */
  const listRecordings = (): Promise<Recording[]> => {
    recordings = searchAllOfGlean(mcp, {
      owner: 'me',
      filter: 'app:meetingnotes',
      sources: ['scribe', 'meetingnotes'],
    })
      .then((results) =>
        results.map(({ title, link, createdAt, updatedAt }) => ({
          title,
          link,
          createdAt,
          updatedAt,
        }))
      )
      .catch((error: unknown) => {
        recordings = undefined
        throw error
      })
    return recordings
  }

  /**
   * Which parts each transcript has, and nothing in place of one that could not be read. The
   * transcript's text goes no further than this function.
   */
  const readTranscripts = async (): Promise<(Transcript | undefined)[]> => {
    const listed = await listRecordings()
    const readBatch = async (batch: Recording[]) => {
      const { documents } = parseGleanAnswer(
        'read_document',
        gleanDocumentsSchema,
        await mcp.call('read_document', { urls: batch.map(({ link }) => link) })
      )
      return batch.map((recording): Transcript | undefined => {
        const document = documents.find(({ url }) => url === recording.link)
        if (!document) throw new GleanUnreadableError('unexpected_shape', 'read_document: url')
        if (document.problemType) return undefined
        const partIds = (document.attachments ?? []).flatMap(
          ({ fileId }) => PART_ATTACHMENT.exec(fileId ?? '')?.[1] ?? []
        )
        return { ...recording, partIds }
      })
    }
    const batches = chunkArray(listed, TRANSCRIPTS_PER_READ)
    return (await mapWithConcurrency(batches, LOOKUPS_AT_ONCE, readBatch)).flat()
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
      if (latest?.contentSize === 0) return undefined
      const updatedAt = latest?.updatedAt ?? latest?.createdAt ?? transcript.updatedAt
      const link = new URL(`/library/${id}`, transcript.link).href
      const { title } = transcript
      const createdAt = value?.[0].createdAt
      return { id, title, link, createdAt, updatedAt, readsAsSummary: false }
    } catch (error) {
      if (error instanceof GleanGoneError) return undefined
      throw error
    }
  }

  const readPart = async (
    ref: GleanMeetingPartRef | undefined,
    sourceUrl: string | undefined
  ): Promise<
    { part: GleanMeetingPart; createdAt?: Date; owner?: GleanMeetingItem['owner'] } | undefined
  > => {
    if (!ref) return undefined
    try {
      const artifact = await readGleanArtifact(mcp, {
        artifactId: ref.externalId,
        sourceUrl,
        type: 'scribe',
      })
      if (artifact.body === undefined) {
        throw new GleanUnreadableError('unexpected_shape', 'get_artifact_version: content')
      }
      const { createdAt, owner } = artifact
      return { part: { ...ref, markdown: artifact.body }, createdAt, owner }
    } catch (error) {
      if (error instanceof GleanGoneError) return undefined
      throw error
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
     * Lists every meeting at once and ignores `since`. A meeting's two parts are separate results
     * with their own dates, so a page or a filter could hold one without the other.
     */
    async discover() {
      const listed = await searchAllOfGlean(mcp, {
        app: 'artifacts',
        owner: 'me',
        filter: 'type:scribe',
      })
      const found = listed.map(partOf)
      const foundIds = new Set(found.map(({ id }) => id))
      const read = await readTranscripts()
      const transcripts = read.filter(isDefined)
      const unlisted = transcripts.flatMap((transcript) =>
        transcript.partIds.filter((id) => !foundIds.has(id)).map((id) => [transcript, id] as const)
      )
      const lookedUp = await mapWithConcurrency(unlisted, LOOKUPS_AT_ONCE, ([transcript, id]) =>
        findPart(transcript, id)
      )
      const parts = [...found, ...lookedUp.filter(isDefined)]
      const ids = new Set(parts.map(({ id }) => id))
      return {
        refs: groupIntoMeetings(parts, transcripts).map(refOf),
        hasMore: false,
        // What an unread transcript would have named must not be taken for gone from Glean.
        coverage: read.every(isDefined) ? 'full' : 'since',
        notImportable: transcripts.filter(({ partIds }) => !partIds.some((id) => ids.has(id)))
          .length,
      }
    },

    async read(ref) {
      const [summary, notes] = await Promise.all([
        readPart(ref.parts.summary, ref.sourceUrl),
        readPart(ref.parts.notes, ref.sourceUrl),
      ])
      // A part listed alone was called the notes for want of evidence. Its full text has that,
      // unless it was opened with the meeting's own recording, as notes are, or may have been.
      const isSummary =
        !ref.parts.summary &&
        notes !== undefined &&
        SUMMARY_SECTION.test(notes.part.markdown) &&
        !(await (recordings ?? listRecordings())).some(
          (one) =>
            titleKey(one.title) === titleKey(ref.title) &&
            (!notes.createdAt || openedWithRecording(notes, one))
        )
      // Glean keeps a notes page for every recording, written on or not.
      const isBlank = summary !== undefined && notes?.part.markdown.trim() === ''
      const parts = isSummary
        ? partsOf(notes?.part, undefined)
        : partsOf(summary?.part, isBlank ? undefined : notes?.part)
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
