import type { GleanImport, GleanImportItem, GleanImportRun } from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
import type { GleanAgentStep, GleanImportSection, GleanRunError } from '@/lib/glean/import/ledger'

interface SectionCopy {
  label: string
  /** How it is named in the list of what Sim reads, before signing in. */
  reads: string
  detail: string
  landsIn: string
}

/** The sections shown, in display order. */
export const IMPORTED_SECTIONS = [
  'meeting',
  'artifact',
  'shared_artifact',
  'project_file',
  'chat',
  'project',
  'go_link',
  'agent',
  'shared_agent',
  'memory',
] as const satisfies readonly GleanImportSection[]

export type ImportedSection = (typeof IMPORTED_SECTIONS)[number]

export const SECTION_COPY: Record<ImportedSection, SectionCopy> = {
  meeting: {
    label: 'Meeting notes',
    reads: 'Your meeting notes',
    detail: "Glean's summary and your notes for each meeting. Transcripts don't come over.",
    landsIn: 'Meetings',
  },
  artifact: {
    label: 'Library and Canvas documents',
    reads: 'Your Library and Canvas documents',
    detail: 'The latest version of each, with comments at the end.',
    landsIn: '“From Glean” folder',
  },
  shared_artifact: {
    label: 'Shared with you',
    reads: 'Documents shared with you',
    detail: "Other people's documents. You get your own private copy.",
    landsIn: '“From Glean” folder',
  },
  project_file: {
    label: 'Project files',
    reads: 'Project files your AI tools saved',
    detail: 'Instruction files your AI tools saved, such as CLAUDE.md.',
    landsIn: '“From Glean” folder',
  },
  chat: {
    label: 'Assistant chats',
    reads: 'Assistant chats you started',
    detail: "Your questions and Glean's answers, as files to read. You can't continue them in Sim.",
    landsIn: '“From Glean” folder',
  },
  project: {
    label: 'Projects',
    reads: 'Projects you own',
    detail:
      'A file for each, with links to what was in it. The documents themselves stay where they are.',
    landsIn: '“From Glean” folder',
  },
  go_link: {
    label: 'Go links',
    reads: 'Your unlisted go links',
    detail: 'Your unlisted links. An admin brings the links everyone can see.',
    landsIn: 'Links',
  },
  agent: {
    label: 'Agents',
    reads: 'Your agents',
    detail: 'Your agents, as files to rebuild them from.',
    landsIn: '“From Glean” folder',
  },
  shared_agent: {
    label: 'Agents shared with you',
    reads: 'Agents shared with you',
    detail: 'Pick the ones you want a copy of.',
    landsIn: '“From Glean” folder',
  },
  memory: {
    label: 'Memories',
    reads: 'What Glean remembers for you',
    detail:
      "What you asked Glean to remember, and what other AI tools saved there. What Glean learned by itself isn't selected at first.",
    landsIn: 'Your memory',
  },
}

/** Why a type cannot be read with the person's sign-in, by the code its kind carries. */
export const KIND_REFUSALS: Record<NonNullable<GleanImport['kinds'][number]['reason']>, string> = {
  missing_scope:
    "Your Glean sign-in doesn't let Sim read these. Ask your Glean admin to allow it, then disconnect Glean and connect it again.",
  toolset_disabled:
    "Your company's Glean doesn't offer these to Sim. Ask your Glean admin to turn them on.",
}

/** Beside a type whose owners Glean did not tell, where the person's own may be among the rest. */
export function describeOwnersUnknown(selected: number): string {
  const unknown = "Sim couldn't tell which of these are yours"
  return selected === 0 ? `${unknown}, so none are selected.` : `${unknown}.`
}

interface StepCopy {
  title: string
  detail: string
  /** How to do it, over the list. */
  how: string
  /** What became of an agent, said once it is off the list. */
  done: string
}

/** What is left to do about agents that came over. */
export function describeAgentStep(step: GleanAgentStep, count: number): StepCopy {
  const agents = countLabel(count, 'agent')
  if (step === 'export_agent') {
    return {
      title: `Export ${agents} from Glean`,
      detail: `Glean didn't return ${count === 1 ? 'its' : 'their'} instructions.`,
      how: 'In Glean, open the agent, choose Edit or View agent spec, then Export in the three-dot menu. Add the export to the folder its file is in. Done moves the agent to Rebuild.',
      done: 'is ready to rebuild.',
    }
  }
  return {
    title: `Rebuild ${agents} in Sim`,
    detail: `Ask Sim chat to rebuild ${count === 1 ? 'it from its file' : 'each one from its file'}.`,
    how: 'Done takes an agent off this list. Its file stays.',
    done: 'is off the list.',
  }
}

/** Who can see what comes over. An unlisted link is in no list, but it is not private. */
export function describePrivacy(sections: readonly ImportedSection[]): string {
  return sections.includes('go_link')
    ? 'Everything you import is private to you, except go links, which open for anyone who types the name.'
    : 'Everything you import is private to you.'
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

/** What Glean listed and Sim could not bring. Sim asks for it again on each import. */
export function describeUnopened(section: ImportedSection, count: number): string {
  if (section === 'project') {
    return count === 1
      ? "Glean didn't say who owns 1 project. If it's yours, it may be missing or out of date here. Sim checks again on each import."
      : `Glean didn't say who owns ${count.toLocaleString()} projects. If any is yours, it may be missing or out of date here. Sim checks again on each import.`
  }
  return count === 1
    ? "Glean didn't open 1 meeting, so it may be missing or out of date here. Sim checks again on each import."
    : `Glean didn't open ${count.toLocaleString()} meetings, so they may be missing or out of date here. Sim checks again on each import.`
}

const ITEM_REASONS: Record<NonNullable<GleanImportItem['reason']>, string> = {
  already_in_sim: 'Already in Sim.',
  name_conflict: 'Something else in Sim has this name. Rename one, then retry.',
  not_owned: 'It belongs to someone else.',
  rate_limited: 'Glean asked Sim to slow down. Sim will try again.',
  glean_unavailable: "Glean didn't respond. Sim will try again.",
  removed_in_source: 'It was removed in Glean, so Sim removed it too.',
  files_off: 'It needs Files, which is turned off for you.',
  memory_off: 'Memory is turned off in Sim for now. Sim will try again.',
  chat_off: 'It needs Chat, which is turned off for you.',
  memory_erasing: 'Sim is still clearing your earlier memories. Sim will try again.',
  memory_unavailable: "Sim couldn't save it just now. Sim will try again.",
  no_personal_workspace: 'It needs your personal workspace, which is not ready yet.',
  missing_scope: "Your Glean sign-in doesn't allow reading it.",
  toolset_disabled:
    "Your company's Glean doesn't let Sim read it. Ask your Glean admin to turn that on, then retry.",
  unexpected_shape: 'Glean sent something Sim could not read.',
  too_large: "It's larger than Sim's file limit.",
  missing_date: "Glean didn't say when it happened.",
  rejected: "Sim couldn't save it.",
  edited_in_sim: 'You changed it in Sim, so your version was kept.',
}

/** How far an item has come, in a word or two beside its title. */
export function describeProgress({ status, selected, failed }: GleanImportItem): string {
  // An item that came over before stays `imported` when its latest update fails.
  if (failed) return 'Failed'
  switch (status) {
    case 'imported':
      return 'Imported'
    case 'failed':
      return 'Failed'
    case 'skipped':
      return 'Skipped'
    case 'waiting':
      return 'Waiting'
    case 'deleted_in_sim':
      return 'Deleted'
    case 'found':
      return selected ? 'Not synced' : ''
  }
}

/** Sim's own words for why it refuses a link, which the person can then put right. */
export function describeRefusal(detail: string | null): string {
  return detail
    ? `Sim can't take this link. ${detail.replace(/\.$/, '')}.`
    : "Sim can't take this link."
}

/** What became of an item the report singles out, and why. */
export function describeOutcome(item: GleanImportItem, wasKept: boolean): string {
  if (wasKept) {
    return item.conflictObjectId
      ? "You opened or changed it in Sim, so Glean's newer version came over as a separate copy."
      : ITEM_REASONS.edited_in_sim
  }
  const reason =
    item.kind === 'go_link' && item.reason === 'rejected'
      ? describeRefusal(item.detail)
      : item.reason
        ? ITEM_REASONS[item.reason]
        : "It didn't come over."
  return item.simObject ? `An earlier version came over. ${reason}` : reason
}

/** Beside a chat that came over, though its last message may be older than its last change. */
export const END_UNSURE =
  'Glean shows a later change than the last message it gave Sim. Check the end in Glean.'

/** Beside a chat that came over without its opening question, or that Glean shows as unfinished. */
export const MESSAGES_MISSING =
  'Glean may not have given Sim every message. Compare it with the chat in Glean.'

/** Beside a project that came over without some of what Glean counts in it. */
export const ITEMS_MISSING =
  "Glean counts more items in it than it gave Sim. Compare Sim's page with the project in Glean."

/**
 * Why an import stopped, by the code its run carries. Null for a lost sign-in, which has its own
 * notice with a button to fix it, and for what only ends an organization's run.
 */
const RUN_ERRORS: Record<GleanRunError, string | null> = {
  not_signed_in: null,
  needs_reauth: null,
  not_an_admin: null,
  not_registered: "Glean isn't set up for your organization anymore. Ask an admin to check it.",
  different_glean_host:
    'Your organization now uses a different Glean than the one your content came from, so nothing was changed.',
  different_glean_person:
    'You signed in to Glean as someone else. Disconnect, then connect with the account you used before.',
  glean_unavailable:
    "Glean didn't answer every time Sim asked, so some of your content may be missing or out of date here.",
  missing_permission:
    "Your company's Glean doesn't let Sim read what an import needs. Ask your Glean admin to allow it and to turn on Glean's memory tools, then try again.",
  search_off:
    'This stopped because Sim Search was turned off for your organization. Nothing that came over is lost.',
  stalled: 'This stopped before it finished. Nothing that came over is lost.',
}

/** Whether a run ended without anything to show for it, as when Glean never answered. */
export function hasFoundNothing({ sections }: GleanImportRun): boolean {
  return sections.every(({ found }) => found === 0)
}

/** Null when there is nothing to say about the run. */
export function describeRunError(run: GleanImportRun | null): string | null {
  if (run?.status !== 'failed' || !run.error) return null
  if (run.error === 'glean_unavailable' && hasFoundNothing(run)) {
    return "Glean didn't answer. Try again in a few minutes."
  }
  return RUN_ERRORS[run.error]
}

/** How often an organization's imports can run. Daily is the most Glean's limits leave room for. */
export const IMPORT_INTERVALS = [
  { minutes: 24 * 60, label: 'Every day' },
  { minutes: 3 * 24 * 60, label: 'Every 3 days' },
  { minutes: 7 * 24 * 60, label: 'Every week' },
  { minutes: 14 * 24 * 60, label: 'Every 2 weeks' },
] as const

/** `Every day`, also for a schedule set outside this page. */
export function describeInterval(minutes: number): string {
  const offered = IMPORT_INTERVALS.find((interval) => interval.minutes === minutes)
  if (offered) return offered.label
  if (minutes % (24 * 60) === 0) return `Every ${minutes / (24 * 60)} days`
  return minutes % 60 === 0
    ? `Every ${minutes / 60} hours`
    : `Every ${minutes.toLocaleString()} minutes`
}
