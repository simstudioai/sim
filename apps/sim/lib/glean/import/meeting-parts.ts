import { z } from 'zod'
import type { GleanMeetingPartRef, GleanMeetingPartsOf, GleanMeetingRef } from '@/lib/glean/types'

/**
 * A meeting is two Glean items, its summary and its notes, which may be listed together, apart, or
 * one long before the other. Its record knows it by both IDs, and its version is both versions.
 */

/** The columns of an item's record that say which meeting it is. */
export interface MeetingIdentity {
  externalId: string
  summaryExternalId: string | null
  notesExternalId: string | null
  versionKey: string
}

const versionsSchema = z.object({ summary: z.string().optional(), notes: z.string().optional() })
type PartVersions = z.output<typeof versionsSchema>

const PARTS = ['summary', 'notes'] as const
type PartName = (typeof PARTS)[number]

const columnOf = { summary: 'summaryExternalId', notes: 'notesExternalId' } as const

function readVersions(versionKey: string): PartVersions {
  return versionsSchema.parse(JSON.parse(versionKey))
}

function writeVersions({ summary, notes }: PartVersions): string {
  return JSON.stringify({ summary, notes })
}

function partIds(identity: MeetingIdentity): (string | null)[] {
  return [identity.externalId, identity.summaryExternalId, identity.notesExternalId]
}

export function refPartIds(ref: GleanMeetingRef): string[] {
  return PARTS.flatMap((name) => ref.parts[name]?.externalId ?? [])
}

/**
 * Finds whose each part of a listed meeting is among the records that already hold one of them.
 * A part goes to the record that knows it; failing that, to the one its other part belongs to, if
 * that one has none; failing that, the parts nobody knows make a new meeting. So two parts that
 * came over apart stay two meetings, each given only what is its own.
 *
 * @returns The records to change, changed, and the new one, if any.
 */
export function matchMeeting<Row extends MeetingIdentity>(
  ref: GleanMeetingRef,
  known: readonly Row[]
): { changed: Row[]; added: MeetingIdentity | null } {
  const changed = new Map<Row, Row>()
  const current = (row: Row) => changed.get(row) ?? row
  const holderOf = (id: string) => known.find((row) => partIds(row).includes(id))

  const heldAs = (row: Row, id: string) => PARTS.find((name) => row[columnOf[name]] === id)

  const give = (row: Row, name: PartName, part: GleanMeetingPartRef) => {
    const before = current(row)
    changed.set(row, {
      ...before,
      [columnOf[name]]: before[columnOf[name]] ?? part.externalId,
      versionKey: writeVersions({ ...readVersions(before.versionKey), [name]: part.versionKey }),
    })
  }

  const orphans: [PartName, GleanMeetingPartRef][] = []
  const listed = PARTS.flatMap((name): [PartName, GleanMeetingPartRef][] => {
    const part = ref.parts[name]
    return part ? [[name, part]] : []
  })
  for (const [name, part] of listed) {
    const holder = holderOf(part.externalId)
    /** Glean may call a part by its other name one day; the record knows it by the first. */
    if (holder) give(holder, heldAs(holder, part.externalId) ?? name, part)
    else orphans.push([name, part])
  }
  const unplaced = orphans.filter(([name, part]) => {
    const companion = [...changed.keys()].find((row) => current(row)[columnOf[name]] === null)
    if (!companion) return true
    give(companion, name, part)
    return false
  })
  if (unplaced.length === 0) return { changed: [...changed.values()], added: null }

  const parts = Object.fromEntries(unplaced) as Partial<Record<PartName, GleanMeetingPartRef>>
  const ids = unplaced.map(([, part]) => part.externalId)
  return {
    changed: [...changed.values()],
    added: {
      externalId: ids.includes(ref.externalId) ? ref.externalId : ids[0],
      summaryExternalId: parts.summary?.externalId ?? null,
      notesExternalId: parts.notes?.externalId ?? null,
      versionKey: writeVersions({
        summary: parts.summary?.versionKey,
        notes: parts.notes?.versionKey,
      }),
    },
  }
}

/** What to ask Glean for: every part the record knows. */
export function meetingParts(identity: MeetingIdentity): GleanMeetingPartsOf<GleanMeetingPartRef> {
  const versions = readVersions(identity.versionKey)
  const part = (name: PartName): GleanMeetingPartRef | undefined => {
    const externalId = identity[columnOf[name]]
    return externalId === null ? undefined : { externalId, versionKey: versions[name] ?? '' }
  }
  const summary = part('summary')
  const notes = part('notes')
  if (summary) return { summary, notes }
  if (notes) return { notes }
  throw new Error('A meeting always has a part')
}
