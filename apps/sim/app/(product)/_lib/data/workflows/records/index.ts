/**
 * What views outside the Workflows tab read about workflows: the lists, their states and deployed
 * versions, and restoring one. Named apart from the tab's seam so those views never bundle its
 * canvas and editor modules; the block outputs a mapping reads live in `../outputs`, which carries
 * the block registry.
 */

export { useDeployedWorkflowState } from '@/hooks/queries/deployments'
export { useRestoreWorkflow, useWorkflowStates, useWorkflows } from '@/hooks/queries/workflows'
export type { WorkflowState } from '@/stores/workflows/workflow/types'
