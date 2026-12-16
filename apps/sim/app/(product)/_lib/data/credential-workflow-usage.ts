import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { useCredentialWorkflowUsage } from '@/hooks/queries/credentials'

/** One deployed workflow a disconnect would break, as the removal dialog lists it. */
interface WorkflowUsageItem {
  id: string
  label: string
  description?: string
}

interface DisconnectWorkflowUsage {
  /** True while the check runs; Disconnect waits for it. */
  checking: boolean
  /** The consequence sentence when deployed workflows use the account, else null. */
  warning: string | null
  /** Shown when the check could not finish; Disconnect stays available. */
  failure: string | null
  workflows: readonly WorkflowUsageItem[]
}

/**
 * Says "until" rather than "permanently": choosing another account and redeploying restores each
 * workflow.
 */
function describeWorkflowUsage(total: number): string {
  return total === 1
    ? '1 deployed workflow in this workspace uses this account and will stop working until it is given another account and redeployed.'
    : `${total} deployed workflows in this workspace use this account and will stop working until each is given another account and redeployed.`
}

/**
 * The deployed workflows a disconnect would break, for a workspace credential about to be removed.
 * A secret is referenced by name, not by id, so it is never checked; neither is a credential with
 * no workspace, since the check reads one workspace's deployments. Every open refetches, and only a
 * settled, successful check is shown, so a cached list from an earlier open never stands in.
 */
export function useDisconnectWorkflowUsage(
  target: IntegrationCredential | null
): DisconnectWorkflowUsage {
  const workspaceId =
    target && target.type !== 'secret' && target.scope.kind === 'workspace'
      ? target.scope.id
      : undefined
  const query = useCredentialWorkflowUsage(
    { credentialId: target?.id, workspaceId },
    Boolean(workspaceId)
  )
  const checking = Boolean(workspaceId) && query.isFetching
  const settled = Boolean(workspaceId) && !query.isFetching
  const usage = settled && !query.isError && query.data?.total ? query.data : null
  return {
    checking,
    warning: usage ? describeWorkflowUsage(usage.total) : null,
    failure:
      settled && query.isError ? "Couldn't check which deployed workflows use this account." : null,
    workflows: usage
      ? usage.workflows.map((workflow) => ({
          id: workflow.workflowId,
          label: workflow.workflowName,
          description: workflow.hasActiveSchedule ? 'Scheduled' : undefined,
        }))
      : [],
  }
}
