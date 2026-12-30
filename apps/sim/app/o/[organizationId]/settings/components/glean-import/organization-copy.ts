import { formatCount } from '@sim/utils/formatting'
import type {
  GleanOrganizationBlock,
  GleanOrganizationImport,
  GleanOrganizationItem,
  GleanOrganizationOutcome,
  GleanOrganizationResult,
} from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatMoment } from '@/lib/core/utils/date-display'
import type { GleanRunError } from '@/lib/glean/import/ledger'
import { describeRefusal } from '@/app/o/[organizationId]/settings/components/glean-import/copy'

export const OUTCOMES = {
  name_conflict: { label: 'Name taken', variant: 'amber' },
  rejected: { label: "Can't add", variant: 'red' },
  failed: { label: 'Failed', variant: 'red' },
  waiting: { label: 'Waiting', variant: 'amber' },
  edited_in_sim: { label: 'Kept', variant: 'gray' },
  deleted_in_sim: { label: 'Deleted', variant: 'gray' },
  gone: { label: 'Gone', variant: 'gray' },
  imported: { label: 'Imported', variant: 'green' },
  already_in_sim: { label: 'Already in Sim', variant: 'gray' },
} as const satisfies Record<GleanOrganizationOutcome, { label: string; variant: string }>

/** What needs someone's attention first, and what is as it should be last. */
const OUTCOME_ORDER = Object.keys(OUTCOMES)

export function byOutcome(a: GleanOrganizationResult, b: GleanOrganizationResult): number {
  return (
    OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome) ||
    a.name.localeCompare(b.name)
  )
}

/** What a name conflict or a refusal needs comes before the links to add, the rest after them. */
export function byProblem(a: GleanOrganizationItem, b: GleanOrganizationItem): number {
  const place = ({ problem }: GleanOrganizationItem) => {
    if (problem === null) return 1
    return problem.reason === 'name_conflict' || problem.reason === 'rejected' ? 0 : 2
  }
  return place(a) - place(b) || a.name.localeCompare(b.name)
}

const REASONS: Record<Exclude<GleanOrganizationOutcome, 'imported' | 'rejected'>, string> = {
  name_conflict: 'Sim has a different link with this name. Rename one, then look again.',
  already_in_sim: 'Sim already has this link.',
  edited_in_sim: "Someone changed it in Sim, so Glean's newer version is left out.",
  deleted_in_sim: 'Someone deleted it in Sim, so it stays deleted.',
  gone: "Glean doesn't list it anymore.",
  failed: "Sim couldn't add it. Look again to try once more.",
  waiting: "Glean didn't answer for this one. Look again to try once more.",
}

/** Null where there is nothing to explain. */
export function describeLinkReason(
  outcome: GleanOrganizationOutcome,
  detail: string | null
): string | null {
  if (outcome === 'imported') return null
  if (outcome === 'rejected') return describeRefusal(detail)
  return REASONS[outcome]
}

/** What a link lost on the way, or will. The other notes are only ever of documents. */
const LINK_NOTES: Partial<Record<GleanOrganizationResult['notes'][number], string>> = {
  default_left_out: "Sim couldn't keep where it led without a value.",
  description_cut: 'Its description was too long, so the end is cut off.',
  glean_links: 'It leads to a page in Glean.',
}

/** Whose an imported link is, and what to know about it. Null with nothing to say. */
export function describeImported(
  ownerName: string | null,
  notes: GleanOrganizationResult['notes']
): string | null {
  const said = notes.flatMap((note) => LINK_NOTES[note] ?? [])
  if (!ownerName) return said.join(' ') || null
  const belongs = `Belongs to ${ownerName}`
  return said.length > 0 ? `${belongs}. ${said.join(' ')}` : belongs
}

export const BLOCKED_TEXT: Record<GleanOrganizationBlock, string> = {
  imports_off: 'Turn on Import into Sim first.',
  links_off: 'Sim Links is turned off for your organization, so there is nowhere to put them.',
  not_registered: 'Set up Glean first.',
  not_signed_in: 'Connect your own Glean first. Sim finds the links with your sign-in.',
  needs_reauth: 'Your Glean sign-in ended. Reconnect first, so Sim can find the links with it.',
}

const RUN_ERROR_TEXT: Record<GleanRunError, string> = {
  not_registered: 'Glean was no longer set up. Look again to bring the rest.',
  not_signed_in: 'The Glean sign-in it used was disconnected. Look again to bring the rest.',
  needs_reauth: 'The Glean sign-in it used ended. Look again to bring the rest.',
  different_glean_host:
    'This is a different Glean than the one the links came from before, so nothing was added.',
  different_glean_person:
    'This is a different Glean account than the one used before, so nothing was added.',
  not_an_admin: 'Whoever started it is no longer an admin. Look again to bring the rest.',
  missing_permission:
    "The Glean sign-in it used doesn't let Sim read go links. Ask your Glean admin to allow it and to turn on Glean's memory tools, then look again to bring the rest.",
  search_off: 'Sim Search was turned off for your organization. Look again to bring the rest.',
  glean_unavailable: "Glean didn't answer. Look again to bring the rest.",
  stalled: 'It stopped partway. Look again to bring the rest.',
}

/** Why looking for links ended early. Nothing is added by looking. */
export const LISTING_ERROR_TEXT: Record<GleanRunError, string> = {
  not_registered: 'Glean is no longer set up. Set it up again first.',
  not_signed_in: 'Your Glean was disconnected while Sim looked. Connect it again first.',
  needs_reauth: 'Your Glean sign-in ended while Sim looked. Reconnect first.',
  different_glean_host:
    'You are signed in to a different Glean than the one your organization brought links from before.',
  different_glean_person:
    'You are signed in to a different Glean account than the one used before.',
  not_an_admin: 'Whoever started looking is no longer an admin. Look again to see the links.',
  missing_permission:
    "Your Glean sign-in doesn't let Sim read go links. Ask your Glean admin to allow it and to turn on Glean's memory tools, then disconnect Glean in My import and connect it again.",
  search_off: 'Sim Search was turned off while Sim looked. Look again to see the links.',
  glean_unavailable: "Glean didn't answer. Look again in a few minutes.",
  stalled: 'Sim stopped before it had looked through every link. Look again.',
}

/** `Grace Admin imported 199 links today at 5:12 PM.` */
export function describeLast(last: NonNullable<GleanOrganizationImport['lastImport']>): string {
  const who = last.startedBy?.name ?? 'An admin'
  const when = last.completedAt ? ` ${formatMoment(last.completedAt)}` : ''
  if (last.error) {
    return `${who}'s import stopped${when}. ${RUN_ERROR_TEXT[last.error]}`
  }
  const imported = last.outcomes.find(({ outcome }) => outcome === 'imported')?.count ?? 0
  return `${who} imported ${countLabel(imported, 'link')}${when}.`
}

/** Who ran it and when, for where the counts follow. */
export function describeLastRun(last: NonNullable<GleanOrganizationImport['lastImport']>): string {
  if (last.error) return describeLast(last)
  const when = last.completedAt ? ` ${formatMoment(last.completedAt)}` : ''
  return `${last.startedBy?.name ?? 'An admin'} ran this${when}.`
}

/** `199 imported, 2 already in Sim, 2 not added.` */
export function describeOutcomes({
  outcomes,
  total,
  done,
}: Pick<
  NonNullable<GleanOrganizationImport['lastImport']>,
  'outcomes' | 'total' | 'done'
>): string {
  const of = (...names: GleanOrganizationOutcome[]) =>
    outcomes.reduce((sum, { outcome, count }) => (names.includes(outcome) ? sum + count : sum), 0)
  const kept = of('edited_in_sim')
  const notAdded = of('name_conflict', 'rejected', 'failed', 'waiting', 'deleted_in_sim', 'gone')
  const parts = [
    `${formatCount(of('imported'))} imported`,
    of('already_in_sim') > 0 && `${formatCount(of('already_in_sim'))} already in Sim`,
    kept > 0 && `${formatCount(kept)} kept as changed in Sim`,
    notAdded > 0 && `${formatCount(notAdded)} not added`,
    // It ended before it got to these, which happens when Sim Links is turned off meanwhile.
    done < total && `${formatCount(total - done)} not reached yet`,
  ]
  return `${parts.filter(Boolean).join(', ')}.`
}
