import { countLabel } from '@/lib/core/utils/count-label'

/** Where a grant applies, such as `Everywhere` or `2 workspaces`. */
export function formatPlaces(appliesEverywhere: boolean, workspaceCount: number): string {
  if (appliesEverywhere) return 'Everywhere'
  return workspaceCount === 0 ? 'Nowhere' : countLabel(workspaceCount, 'workspace')
}
