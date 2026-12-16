import type { GleanImport } from '@/lib/api/contracts/glean-import'
import type { ImportedSection } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { isRunGoing } from '@/hooks/queries/glean-import'

type GleanImportScreen =
  | 'unavailable'
  | 'closed'
  | 'connect'
  | 'start'
  | 'scanning'
  | 'choose'
  | 'importing'
  | 'report'

export function hasShutOff({ shutoffAt }: Pick<GleanImport, 'shutoffAt'>, now: Date): boolean {
  return shutoffAt !== null && new Date(shutoffAt) <= now
}

/**
 * The one screen a person's import calls for. Someone who has imported always gets their report: a
 * later run, a lost sign-in and the shutoff are shown on it, never instead of it.
 */
export function gleanImportScreen(state: GleanImport, now: Date): GleanImportScreen {
  const { latestRun: run } = state
  if (state.firstImportedAt !== null) return 'report'
  if (!state.available) return 'unavailable'
  if (hasShutOff(state, now)) return 'closed'
  if (run && isRunGoing(run)) return run.trigger === 'preview' ? 'scanning' : 'importing'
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
