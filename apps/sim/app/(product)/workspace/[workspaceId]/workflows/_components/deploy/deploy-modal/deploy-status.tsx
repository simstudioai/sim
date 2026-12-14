'use client'

import { InlineNotice } from '@sim/emcn/status'
import type { DeploymentOperationSummary } from '@/app/(product)/_lib/data/workflow-deploy'

interface DeployStatusProps {
  isDeployed: boolean
  attemptStatus?: DeploymentOperationSummary['status']
  attemptError?: string | null
}

/**
 * A deployment attempt still in flight (retrying once it recorded a transient error) or one that
 * failed, with what it means for the live version. A settled deployment needs no notice: the
 * versions table marks the live version and the footer offers Update when the draft changed.
 */
export function DeployStatus({ isDeployed, attemptStatus, attemptError }: DeployStatusProps) {
  if (attemptStatus === 'preparing' || attemptStatus === 'activating') {
    const meaning = attemptError
      ? isDeployed
        ? 'Retrying automatically. The current version stays live until the new one is ready.'
        : 'Retrying automatically. The workflow is not live yet.'
      : isDeployed
        ? 'Preparing a new version. The current one stays live until it is ready.'
        : 'Setting up triggers and schedules. The workflow is not live yet.'
    return (
      <InlineNotice
        intent='warning'
        message={attemptError ? `${attemptError} ${meaning}` : meaning}
      />
    )
  }
  if (attemptStatus === 'failed')
    return (
      <InlineNotice
        intent='danger'
        message={`${attemptError || 'Deployment failed'} ${
          isDeployed
            ? 'The previous version is still live.'
            : 'The workflow is not deployed.'
        }`}
      />
    )
  return null
}
