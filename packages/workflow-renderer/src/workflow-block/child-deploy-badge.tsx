import { Badge, Tooltip } from '@sim/emcn'
import { BadgeButton } from './badge-button'

interface ChildWorkflowDeployBadgeProps {
  /** Whether the child workflow has a live deployment. */
  isDeployed: boolean
  isDeploying: boolean
  /** Whether the viewer may deploy it; without this the badge is status only. */
  canDeploy: boolean
  onDeploy: () => void
}

/**
 * Flags a child workflow that is not deployed or has undeployed changes. For a
 * viewer who can deploy it, the badge is also the deploy button; for everyone
 * else it only reports the state.
 */
export function ChildWorkflowDeployBadge({
  isDeployed,
  isDeploying,
  canDeploy,
  onDeploy,
}: ChildWorkflowDeployBadgeProps) {
  const variant = isDeployed ? 'amber' : 'red'
  const status = isDeployed ? 'Changes not deployed' : 'Not deployed'

  if (!canDeploy) {
    return (
      <Badge variant={variant} dot>
        {status}
      </Badge>
    )
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <BadgeButton
          onClick={(e) => {
            e.preventDefault()
            if (!isDeploying) onDeploy()
          }}
        >
          <Badge variant={variant} dot>
            {isDeploying ? 'Deploying…' : status}
          </Badge>
        </BadgeButton>
      </Tooltip.Trigger>
      <Tooltip.Content>
        <span className='text-sm'>{isDeployed ? 'Click to redeploy' : 'Click to deploy'}</span>
      </Tooltip.Content>
    </Tooltip.Root>
  )
}
