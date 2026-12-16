import type { GleanArtifactVersion } from '@/lib/glean/artifacts'
import { unlessRefused } from '@/lib/glean/errors'
import type { GleanMcp } from '@/lib/glean/mcp'
import {
  GLEAN_CLOCK_SLACK_MS,
  type GleanListingPosition,
  searchGleanStep,
} from '@/lib/glean/search'

const DAY_MS = 24 * 60 * 60 * 1000
/** How far apart Glean writes a version and updates the chat that wrote it. */
const WRITTEN_WITHIN_MS = 5_000

export interface VersionedText {
  /** Oldest first. */
  versions: GleanArtifactVersion[]
  textOf: (version: GleanArtifactVersion) => Promise<string>
}

/** The recording some notes belong to. */
interface NotesRecording {
  updatedAt: Date
  /** The chats attached to it, one of which writes its summary. */
  chatIds: string[]
}

interface SeparatedNotes {
  /** What the person typed, and whatever may hold some of it. */
  notes: string
  /** The newest summary Glean saved over the notes. */
  summary?: { markdown: string; updatedAt: Date }
  /** Whether any version was taken for a regenerated one. */
  hasGenerated: boolean
}

/** A text's words, with a space at either end, so that one found in another is there as whole words. */
const wordsOf = (text: string) => ` ${text.replace(/\s+/g, ' ').trim()} `

/** Joins texts, leaving out one that another holds in full. */
function joinDistinct(texts: string[]): string {
  let kept: string[] = []
  for (const text of texts) {
    if (text.trim() === '') continue
    if (kept.some((other) => wordsOf(other).includes(wordsOf(text)))) continue
    kept = [...kept.filter((other) => !wordsOf(text).includes(wordsOf(other))), text]
  }
  return kept.join('\n\n')
}

/** When a chat was last updated, if that was not long before the earliest of `around`. */
type ChatTimes = (chatIds: string[], around: Date[]) => Promise<Date | undefined>

/**
 * Looks chats up in one listing of the person's, newest first, read only as far as is needed and
 * shared by every meeting. Chats are asked for one at a time, so that no page is read twice.
 */
export function createChatTimes(mcp: GleanMcp): ChatTimes {
  const start = () => ({
    startedAt: Date.now(),
    times: new Map<string, Date>(),
    readTo: Number.POSITIVE_INFINITY,
    next: undefined as GleanListingPosition | undefined,
  })
  let listing = start()
  let lastLookup: Promise<unknown> = Promise.resolve()

  const lookUp: ChatTimes = async (chatIds, around) => {
    const times = around.map((date) => date.getTime())
    // What happened since the listing began may not be in it.
    if (Math.max(...times) > listing.startedAt - GLEAN_CLOCK_SLACK_MS) listing = start()
    const current = listing
    // Whatever is still to be read is older than what was.
    const find = () =>
      chatIds
        .flatMap((id) => current.times.get(`/chat/${id}`) ?? [])
        .sort((a, b) => b.getTime() - a.getTime())
        .at(0)
    try {
      while (!find() && current.readTo >= Math.min(...times) - DAY_MS) {
        const step = await searchGleanStep(mcp, { app: 'assistant', owner: 'me' }, current.next)
        for (const { link, updatedAt } of step.results) {
          if (URL.canParse(link)) current.times.set(new URL(link).pathname, updatedAt)
        }
        current.next = step.next
        current.readTo = step.next
          ? Math.min(...step.results.map(({ updatedAt }) => updatedAt.getTime()))
          : Number.NEGATIVE_INFINITY
      }
      return find()
    } catch (error) {
      listing = start()
      throw error
    }
  }
  return (chatIds, around) => {
    const result = lastLookup.then(() => lookUp(chatIds, around))
    lastLookup = result.catch(() => undefined)
    return result
  }
}

/**
 * Glean saves a regenerated summary as a new version of the notes, under the person's name. A
 * version counts as one only when everything agrees: it was made after the recording ended, was
 * never changed in place, and the meeting's chat was at work then or later. Any other version may
 * hold what the person typed, so the last one before each regenerated version is kept, and the
 * first and the latest of all.
 */
export async function separateRegenerated(
  chatTimes: ChatTimes,
  { versions, textOf }: VersionedText,
  recording: NotesRecording | undefined,
  isPlaceholder: (markdown: string) => boolean,
  /** Whether search finds the notes, which it does not while they hold a placeholder. */
  isListed: () => Promise<boolean>
): Promise<SeparatedNotes> {
  const candidates = versions.slice(1).flatMap((version) => {
    const { createdAt, hasInPlaceUpdates } = version
    const isAfter = createdAt && recording && createdAt > recording.updatedAt
    return isAfter && hasInPlaceUpdates === false ? [{ version, createdAt }] : []
  })
  const chatIds = recording?.chatIds ?? []
  const chatUpdatedAt =
    candidates.length > 0 && chatIds.length > 0
      ? (
          await unlessRefused(() =>
            chatTimes(
              chatIds,
              candidates.map(({ createdAt }) => createdAt)
            )
          )
        ).value
      : undefined

  const generated = new Set<GleanArtifactVersion>()
  let summary: SeparatedNotes['summary']
  for (const { version, createdAt } of [...candidates].reverse()) {
    if (!chatUpdatedAt) break
    const chatLead = chatUpdatedAt.getTime() - createdAt.getTime()
    if (chatLead < -WRITTEN_WITHIN_MS) continue
    const markdown = await textOf(version)
    if (markdown.trim() !== '' && !isPlaceholder(markdown)) {
      generated.add(version)
      summary ??= { markdown, updatedAt: createdAt }
    } else if (chatLead <= WRITTEN_WITHIN_MS) {
      // Without the look of a summary, only the very moment tells it from a person's short note.
      generated.add(version)
      if (markdown.trim() !== '' && version === versions.at(-1) && (await isListed())) {
        summary = { markdown, updatedAt: createdAt }
      }
    }
  }

  const typed = versions.filter((version) => !generated.has(version))
  let first = 0
  while (first < typed.length - 1 && (await textOf(typed[first])).trim() === '') first++
  const kept = versions.filter((version, index) => {
    const next = versions[index + 1]
    const isLast = !next || generated.has(next)
    return !generated.has(version) && (version === typed[first] || isLast)
  })
  const texts: string[] = []
  for (const version of kept) texts.push(await textOf(version))
  return { notes: joinDistinct(texts), summary, hasGenerated: generated.size > 0 }
}
