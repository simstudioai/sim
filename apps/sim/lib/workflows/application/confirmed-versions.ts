import { OrchestrationError } from '@/lib/core/orchestration/types'
import { holdsHumanConfirmation } from '@/lib/workflows/editing/human-confirmation'
import { getWorkflowDeploymentVersion } from '@/lib/workflows/persistence/utils'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

/** What a deployment version holds of a person's confirmations. */
interface DeployedConfirmation {
  version: number
  isActive: boolean
  /** Some block in it holds a confirmation a person gave. */
  confirmed: boolean
  /** It recorded no variables, so its runs read the workflow's saved ones. */
  readsSavedVariables: boolean
}

/** A deployment version's confirmations, or null when the workflow has no such version. */
export async function readDeployedConfirmation(
  workflowId: string,
  version: number | 'active'
): Promise<DeployedConfirmation | null> {
  const row = await getWorkflowDeploymentVersion(workflowId, version)
  if (!row) return null
  const { blocks, variables } = (row.state ?? {}) as Partial<WorkflowState>
  return {
    version: row.version,
    isActive: row.isActive,
    confirmed: blocks !== undefined && holdsHumanConfirmation(blocks),
    readsSavedVariables: variables == null,
  }
}

/**
 * Refuses Copilot changing a workflow's variables while its live version holds a person's
 * confirmation and reads those variables: that version predates deployments recording their own.
 */
export async function refuseCopilotRetargetingLiveVersion(workflowId: string): Promise<void> {
  const live = await readDeployedConfirmation(workflowId, 'active')
  if (live?.confirmed && live.readsSavedVariables) {
    throw new OrchestrationError(
      'validation',
      'The live version of this workflow has an action a person confirmed, which its variables can change. Ask the user to change the variables in the workflow editor.'
    )
  }
}
