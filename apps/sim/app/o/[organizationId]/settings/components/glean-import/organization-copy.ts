import type {
  GleanOrganizationImport,
  GleanOrganizationItem,
  GleanOrganizationResult,
  GleanOrganizationRun,
} from '@/lib/api/contracts/glean-import'

type Outcome = GleanOrganizationResult['outcome']

export const OUTCOMES = {
  name_conflict: { label: 'Name taken', variant: 'amber' },
  rejected: { label: "Can't add", variant: 'red' },
  failed: { label: 'Failed', variant: 'red' },
  waiting: { label: 'Waiting', variant: 'amber' },
  edited_in_sim: { label: 'Kept', variant: 'gray' },
  deleted_in_sim: { label: 'Deleted', variant: 'gray' },
  gone: { label: 'Gone', variant: 'gray' },
  brought: { label: 'Brought in', variant: 'green' },
  already_in_sim: { label: 'Already in Sim', variant: 'gray' },
} as const satisfies Record<Outcome, { label: string; variant: string }>

/** What needs someone's attention first, and what is as it should be last. */
const OUTCOME_ORDER = Object.keys(OUTCOMES)

export function byOutcome(a: GleanOrganizationResult, b: GleanOrganizationResult): number {
  return OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome)
}

/** What a name conflict or a refusal needs comes before the links to add, the rest after them. */
export function byProblem(a: GleanOrganizationItem, b: GleanOrganizationItem): number {
  const place = ({ problem }: GleanOrganizationItem) => {
    if (problem === null) return 1
    return problem.reason === 'name_conflict' || problem.reason === 'rejected' ? 0 : 2
  }
  return place(a) - place(b)
}

const REASONS: Record<Exclude<Outcome, 'brought' | 'rejected'>, string> = {
  name_conflict: 'Sim has a different link with this name. Rename one, then look again.',
  already_in_sim: 'Sim already has this link.',
  edited_in_sim: "Someone changed it in Sim, so Glean's newer version is left out.",
  deleted_in_sim: 'Someone deleted it in Sim, so it stays deleted.',
  gone: "Glean doesn't list it any more.",
  failed: "Sim couldn't add it. Look again to try once more.",
  waiting: "Glean didn't answer for this one. Look again to try once more.",
}

/** Null where there is nothing to explain. */
export function describeLinkReason(outcome: Outcome, detail: string | null): string | null {
  if (outcome === 'brought') return null
  if (outcome === 'rejected') {
    return detail ? `Sim can't take this link. ${detail}.` : "Sim can't take this link."
  }
  return REASONS[outcome]
}

export const BLOCKED_TEXT: Record<NonNullable<GleanOrganizationImport['blocked']>, string> = {
  imports_off: 'Turn on Import into Sim first.',
  links_off: 'Sim Links is turned off for your organization, so there is nowhere to put them.',
  not_registered: 'Set up Glean first.',
  not_signed_in: 'Connect your own Glean first. Sim finds the links with your sign-in.',
  needs_reauth: 'Your Glean sign-in ended. Reconnect first, so Sim can find the links with it.',
}

export const RUN_ERROR_TEXT: Record<NonNullable<GleanOrganizationRun['error']>, string> = {
  not_registered: 'Glean was no longer set up.',
  not_signed_in: 'The Glean sign-in it used was disconnected.',
  needs_reauth: 'The Glean sign-in it used ended.',
  different_glean_host: 'This is a different Glean than the links came from before.',
  not_an_admin: 'Whoever started it is no longer an admin.',
  glean_unavailable: "Glean didn't answer.",
  stalled: 'It stopped partway.',
}

export function countLinks(count: number): string {
  return count === 1 ? '1 link' : `${count.toLocaleString()} links`
}

/** `199 brought in, 2 already in Sim, 2 not added.` */
export function describeOutcomes(
  outcomes: NonNullable<GleanOrganizationImport['last']>['outcomes']
): string {
  const of = (...names: Outcome[]) =>
    outcomes.reduce((sum, { outcome, count }) => (names.includes(outcome) ? sum + count : sum), 0)
  const kept = of('edited_in_sim')
  const notAdded = of('name_conflict', 'rejected', 'failed', 'waiting', 'deleted_in_sim', 'gone')
  const parts = [
    `${of('brought').toLocaleString()} brought in`,
    of('already_in_sim') > 0 && `${of('already_in_sim').toLocaleString()} already in Sim`,
    kept > 0 && `${kept.toLocaleString()} kept as changed in Sim`,
    notAdded > 0 && `${notAdded.toLocaleString()} not added`,
  ]
  return `${parts.filter(Boolean).join(', ')}.`
}
