import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { z } from 'zod'
import {
  type GleanArtifactLocation,
  gleanArtifactIdOf,
  gleanDocumentsSchema,
  isGoneProblem,
  readGleanArtifact,
  readGleanArtifactHistory,
  readGleanArtifactVersionText,
} from '@/lib/glean/artifacts'
import {
  createGleanTransientError,
  GleanGoneError,
  GleanToolError,
  GleanUnreadableError,
  unlessRefused,
  unlessWithheld,
} from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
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
/** The longest text taken for a placeholder. */
const PLACEHOLDER_MAX_LENGTH = 500
/** The section every summary Glean writes has. */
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

const timeOf = (part: Part) => (part.createdAt ?? part.updatedAt).getTime()
const titleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()
const isDefined = <T>(value: T | undefined): value is T => value !== undefined

function partOf(result: GleanSearchResult): Part {
  return {
    listed: true,
    id: gleanArtifactIdOf(result),
    title: result.title,
    link: result.link,
    createdAt: result.createdAt,
    updatedAt: result.updatedAt,
    readsAsSummary: SUMMARY_SECTION.test(result.snippet),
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

/** Keeps one answer until asked for a new one. A failure is not kept. */
function remember<T>(load: () => Promise<T>) {
  let kept: Promise<T> | undefined
  const refresh = (): Promise<T> => {
    const loading = load().catch((error: unknown) => {
      if (kept === loading) kept = undefined
      throw error
    })
    kept = loading
    return loading
  }
  return { refresh, get: () => kept ?? refresh() }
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
    return results.map(({ title, link, createdAt, updatedAt }) => ({
      title,
      link,
      createdAt,
      updatedAt,
    }))
  })

  const chatTimes = createChatTimes(mcp)

  /** The person's summaries and notes that search finds. */
  const listedParts = remember(async (): Promise<Part[]> => {
    const results = await searchAllOfGlean(mcp, {
      app: 'artifacts',
      owner: 'me',
      filter: 'type:scribe',
    })
    return results.map(partOf)
  })

  /**
   * Which parts each transcript has, and nothing in place of one that could not be read. The
   * transcript's text goes no further than this function.
   *
   * @throws {GleanToolError} With `mustOpen`, if Glean has one and could not open it.
   */
  const readTranscripts = async (
    listed: Recording[],
    { mustOpen = false } = {}
  ): Promise<(Transcript | undefined)[]> => {
    const readBatch = async (batch: Recording[]) => {
      const { documents } = parseGleanAnswer(
        'read_document',
        gleanDocumentsSchema,
        await mcp.call('read_document', { urls: batch.map(({ link }) => link) })
      )
      return batch.map((recording): Transcript | undefined => {
        const document = documents.find(({ url }) => url === recording.link)
        if (!document) throw new GleanUnreadableError('unexpected_shape', 'read_document: url')
        if (document.problemType) {
          if (mustOpen && !isGoneProblem(document.problemType)) {
            throw new GleanToolError('read_document', 'provider_unavailable')
          }
          return undefined
        }
        const idsOf = (attachment: RegExp) =>
          (document.attachments ?? []).flatMap(
            ({ fileId }) => attachment.exec(fileId ?? '')?.[1] ?? []
          )
        return { ...recording, partIds: idsOf(PART_ATTACHMENT), chatIds: idsOf(CHAT_ATTACHMENT) }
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
        readsAsSummary: false,
      }
    } catch (error) {
      if (error instanceof GleanGoneError) return undefined
      throw error
    }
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

  /** A part's text as it was first saved. */
  const firstTextOf = async ({ part, versions, textOf }: PartText) =>
    versions.length > 1 ? textOf(versions[0]) : part.markdown

  /** The recording a part is attached to, out of those that started up to `before` ms earlier. */
  const findRecording = async (
    { part, createdAt }: PartText,
    before = MADE_WITHIN_MS
  ): Promise<Transcript | undefined> => {
    const near = (await recordings.get()).filter((one) => {
      if (!createdAt || !one.createdAt) return false
      const gap = createdAt.getTime() - one.createdAt.getTime()
      return gap >= -MADE_WITHIN_MS && gap <= before
    })
    const transcripts = await readTranscripts(near, { mustOpen: true })
    return transcripts.find((transcript) => transcript?.partIds.includes(part.externalId))
  }

  /** Whether a part was opened with its meeting's recording, going by its title or attachments. */
  const openedWithOwnRecording = async (ref: GleanMeetingRef, part: PartText) =>
    (await recordings.get()).some(
      (one) => titleKey(one.title) === titleKey(ref.title) && openedWithRecording(part, one)
    ) || (await findRecording(part)) !== undefined

  /**
   * Whether a part listed alone as the notes, for want of evidence, is the summary. Its full text
   * has that evidence, unless it was opened with the meeting's own recording, as notes are, or may
   * have been. The text it began with counts, since a summary can be saved over notes.
   */
  const isLoneSummary = async (ref: GleanMeetingRef, notes: PartText): Promise<boolean> => {
    if (ref.parts.summary || !SUMMARY_SECTION.test(await firstTextOf(notes))) return false
    const mayBeOwn = (await recordings.get()).some(
      (one) => titleKey(one.title) === titleKey(ref.title) && !notes.createdAt
    )
    return !mayBeOwn && !(await openedWithOwnRecording(ref, notes))
  }

  /**
   * Whether a part listed alone as the summary is the person's notes after all. Those opened with
   * the meeting's recording are. Where no transcript has the part, its first version tells, and a
   * later one may hold a summary, the person's text or both.
   */
  const beganAsNotes = async (ref: GleanMeetingRef, summary: PartText): Promise<boolean> => {
    if (ref.parts.notes) return false
    if (await openedWithOwnRecording(ref, summary)) return true
    if (summary.versions.length < 2) return false
    if (SUMMARY_SECTION.test(await firstTextOf(summary))) return false
    return (await findRecording(summary, LONGEST_MEETING_MS)) === undefined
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
    listedSummary: PartText | undefined,
    listedNotes: PartText | undefined
  ): Promise<{
    summary?: GleanMeetingPart
    notes?: GleanMeetingPart
    /** Set for a summary known to be real, whatever it looks like. */
    isRegenerated?: boolean
  }> => {
    if (listedNotes && (await isLoneSummary(ref, listedNotes))) return { summary: listedNotes.part }
    const isNotes = listedSummary !== undefined && (await beganAsNotes(ref, listedSummary))
    const notes = isNotes ? listedSummary : listedNotes
    const summary = isNotes ? undefined : listedSummary?.part
    if (!notes || notes.versions.length < 2) return { summary, notes: notes?.part }
    const separated = await separate(notes)
    return {
      // It takes the place of the summary Glean first wrote, which may be missing.
      summary: separated.summary
        ? { ...(ref.parts.summary ?? notes.part), ...separated.summary }
        : summary,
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
     * Lists every meeting at once and ignores `since`. A meeting's two parts are separate results
     * with their own dates, so a page or a filter could hold one without the other.
     */
    async discover() {
      const found = await listedParts.refresh()
      const foundIds = new Set(found.map(({ id }) => id))
      const read = await readTranscripts(await recordings.refresh())
      const transcripts = read.filter(isDefined)
      const unlisted = transcripts.flatMap((transcript) =>
        transcript.partIds.filter((id) => !foundIds.has(id)).map((id) => [transcript, id] as const)
      )
      const lookedUp = await mapWithConcurrency(unlisted, LOOKUPS_AT_ONCE, ([transcript, id]) =>
        findPart(transcript, id)
      )
      const parts = [...found, ...lookedUp.filter(isDefined)]
      const meetings = groupIntoMeetings(parts, transcripts)
      const worthReading = await mapWithConcurrency(meetings, LOOKUPS_AT_ONCE, hasContent)
      const kept = meetings.filter((_meeting, index) => worthReading[index])
      const ids = new Set(kept.flatMap(({ summary, notes }) => [summary?.id, notes?.id]))
      return {
        refs: kept.map(refOf),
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
