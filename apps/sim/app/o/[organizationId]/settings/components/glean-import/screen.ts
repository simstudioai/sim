import type { GleanImport } from '@/lib/api/contracts/glean-import'
import { type GleanImportSection, gleanImportKindOf } from '@/lib/glean/import/ledger'
import {
  hasFoundNothing,
  IMPORTED_SECTIONS,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { isRunGoing } from '@/hooks/queries/glean-import'

type GleanImportScreen =
  | 'off'
  | 'unavailable'
  | 'connect'
  | 'start'
  | 'scanning'
  | 'choose'
  | 'importing'
  | 'report'

/**
 * The one screen a person's import calls for. Someone who has imported always gets their report: a
 * later run, a lost sign-in and an admin's switch are shown on it, never instead of it.
 */
export function gleanImportScreen(state: GleanImport): GleanImportScreen {
  const { latestRun: run } = state
  if (state.firstImportedAt !== null) return 'report'
  /** A run that was stopped by turning imports off waits, with its progress, to carry on. */
  if (run && isRunGoing(run)) return run.trigger === 'preview' ? 'scanning' : 'importing'
  if (!state.enabled) return 'off'
  if (state.connection === 'not_registered') return 'unavailable'
  if (state.connection !== 'connected') return 'connect'
  if (run === null) return 'start'
  /** A preview that Glean cut short still listed something to choose from. */
  const listed =
    run.trigger !== 'preview' ||
    run.status === 'completed' ||
    (run.error === 'glean_unavailable' && !hasFoundNothing(run))
  return listed ? 'choose' : 'start'
}

/**
 * Whether Glean refused a sign-in that still looks good to Sim, as one without a permission that
 * every import needs does. Only the last run tells, so it can have been made again since.
 */
export function isSignInRefused({ connection, latestRun: run }: GleanImport): boolean {
  return connection === 'connected' && run?.status === 'failed' && run.error === 'needs_reauth'
}

/** What comes over as files. */
const NEEDS_WORKSPACE: ReadonlySet<GleanImportSection> = new Set([
  'artifact',
  'project_file',
  'agent',
  'chat',
  'project',
])

/** The types to show. One the organization has turned off is not among the kinds at all. */
export function sectionsOf({ kinds }: Pick<GleanImport, 'kinds'>): ImportedSection[] {
  return IMPORTED_SECTIONS.filter((section) =>
    kinds.some(({ kind }) => kind === gleanImportKindOf(section))
  )
}

/** Why nothing of a type can come over now; null when it can. */
export function blockedReason(state: GleanImport, section: ImportedSection): string | null {
  const kind = gleanImportKindOf(section)
  const unreadable = state.kinds.find((row) => row.kind === kind && !row.readable)
  if (unreadable) return unreadable.reason ?? 'Not available to import.'
  if (NEEDS_WORKSPACE.has(kind) && state.personalWorkspaceId === null) {
    return state.personalWorkspacesEnabled
      ? 'Needs your personal workspace, which is not ready yet.'
      : "Can't come over, because personal workspaces are turned off for your organization."
  }
  return null
}
