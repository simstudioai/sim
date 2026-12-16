import type { GleanImport } from '@/lib/api/contracts/glean-import'
import type { ImportedSection } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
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
    run.trigger !== 'preview' || run.status === 'completed' || run.error === 'glean_unavailable'
  return listed ? 'choose' : 'start'
}

/** Why nothing of a type can come over now; null when it can. */
export function blockedReason(state: GleanImport, section: ImportedSection): string | null {
  const kind = section === 'meeting' ? 'meeting' : 'artifact'
  const unreadable = state.kinds.find((row) => row.kind === kind && !row.readable)
  if (unreadable) return unreadable.reason ?? 'Not available to import.'
  if (kind === 'artifact' && !state.hasPersonalWorkspace) {
    return 'Needs your personal workspace, which is not ready yet. Everything else can come over now.'
  }
  return null
}
