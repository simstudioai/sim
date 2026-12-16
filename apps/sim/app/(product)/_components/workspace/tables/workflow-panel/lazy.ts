/**
 * The workflow panel maps block outputs, so it carries the block registry; the table page loads
 * it on demand instead of with the grid.
 */
export const loadWorkflowPanel = () =>
  import('@/app/(product)/_components/workspace/tables/workflow-panel/workflow-panel')

/**
 * Starts loading the panel before it opens, from the controls that open it, so it slides in
 * already rendered.
 */
export function prefetchWorkflowPanel(): void {
  loadWorkflowPanel().catch(() => {})
}
