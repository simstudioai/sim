import type { GleanImportItem, GleanImportRun } from '@/lib/api/contracts/glean-import'
import type { GleanImportNote, GleanImportSection } from '@/lib/glean/import/ledger'

interface SectionCopy {
  label: string
  detail: string
  landsIn: string
}

/** The types this release brings over, in the order they are shown. */
export const IMPORTED_SECTIONS = [
  'meeting',
  'artifact',
  'shared_artifact',
] as const satisfies readonly GleanImportSection[]

export type ImportedSection = (typeof IMPORTED_SECTIONS)[number]

export const SECTION_COPY: Record<ImportedSection, SectionCopy> = {
  meeting: {
    label: 'Meeting notes',
    detail: "Glean's summary and your notes for each meeting. Transcripts don't come over.",
    landsIn: 'Meetings',
  },
  artifact: {
    label: 'Library and Canvas documents',
    detail: 'The latest version of each, with comments at the end.',
    landsIn: '“From Glean” folder',
  },
  shared_artifact: {
    label: 'Shared with you',
    detail: "Other people's documents. You get your own private copy.",
    landsIn: '“From Glean” folder',
  },
}

/** Items Glean showed that can never come over, by type. */
export function describeNotImportable(section: ImportedSection, count: number): string {
  if (section === 'meeting') {
    return count === 1
      ? "1 more has only a transcript, so it can't come over."
      : `${count.toLocaleString()} more have only a transcript, so they can't come over.`
  }
  return `${count.toLocaleString()} more can't come over.`
}

const ITEM_REASONS: Record<NonNullable<GleanImportItem['reason']>, string> = {
  already_in_sim: 'Already in Sim.',
  name_conflict: 'Something else in Sim has this name.',
  not_owned: 'It belongs to someone else.',
  rate_limited: 'Glean asked Sim to slow down. Sim will try again.',
  glean_unavailable: "Glean didn't respond. Sim will try again.",
  no_personal_workspace: 'It needs your personal workspace, which is not ready yet.',
  missing_scope: "Your Glean sign-in doesn't allow reading it.",
  toolset_disabled: "Reading it is turned off in your company's Glean.",
  unexpected_shape: 'Glean sent something Sim could not read.',
  too_large: "It's larger than Sim's file limit.",
  missing_date: "Glean didn't say when it happened.",
  rejected: "Sim couldn't save it.",
  edited_in_sim: "You changed it in Sim, so Glean's newer version was left out.",
}

/** What became of an item the report singles out, and why. */
export function describeOutcome(item: GleanImportItem, wasKept: boolean): string {
  if (wasKept) {
    return item.conflictObjectId
      ? "You changed it in Sim, so Glean's newer version came over as a separate copy."
      : ITEM_REASONS.edited_in_sim
  }
  const reason = item.reason ? ITEM_REASONS[item.reason] : "It didn't come over."
  return item.simObject ? `An earlier version came over. ${reason}` : reason
}

/** Why an import stopped, by the code its run carries. */
const RUN_ERRORS: Record<string, string> = {
  not_registered: "Glean isn't set up for your organization any more. Ask an admin to check it.",
  different_glean_person:
    'You signed in to Glean as someone else. Disconnect, then connect with the account you used before.',
  glean_unavailable:
    "Glean didn't answer for part of your content, so some of it may be missing here.",
  shut_off: 'Glean shut off before this finished.',
  stalled: 'This stopped before it finished. Nothing that came over is lost.',
}

/** Null for a lost sign-in, which has its own notice with a button to fix it. */
export function describeRunError(run: GleanImportRun | null): string | null {
  if (run?.status !== 'failed' || !run.error) return null
  if (run.error === 'not_signed_in' || run.error === 'needs_reauth') return null
  return RUN_ERRORS[run.error] ?? RUN_ERRORS.stalled
}

export function describeNote(note: GleanImportNote, count: number): string {
  const documents = count === 1 ? '1 document' : `${count.toLocaleString()} documents`
  switch (note) {
    case 'comments_missing':
      return `${documents} came over without comments.`
    case 'layout_lost':
      return `${documents} came over as plain text, without the original layout.`
    case 'glean_links':
      return `${documents} ${count === 1 ? 'has' : 'have'} links that stop working when Glean shuts off.`
  }
}

/** The steps left to the person. A step this release has nothing to say about is left out. */
export function describeLeftToDo(action: string): string | null {
  return action === 'share_again'
    ? 'Share again anything others need. Everything you imported is private to you.'
    : null
}

const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const dayWithYearFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

/** `Dec 31`, with the year only when it is not this one. */
export function formatDay(iso: string, now = new Date()): string {
  const date = new Date(iso)
  return (date.getFullYear() === now.getFullYear() ? dayFormat : dayWithYearFormat).format(date)
}

/** `today at 6:00 AM`, or the day and time. */
export function formatMoment(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const day = date.toDateString() === now.toDateString() ? 'today' : formatDay(iso, now)
  return `${day} at ${timeFormat.format(date)}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/** `in 16 days`, counted in calendar days. */
export function formatDaysLeft(iso: string, now = new Date()): string {
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((midnight(new Date(iso)) - midnight(now)) / DAY_MS)
  if (days <= 0) return 'today'
  return days === 1 ? 'tomorrow' : `in ${days} days`
}

export function countItems(count: number): string {
  return count === 1 ? '1 item' : `${count.toLocaleString()} items`
}
