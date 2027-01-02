'use client'

import { useEffect } from 'react'
import { toast } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { isStatusNoticePreviewEnabled } from '@/lib/core/config/env-flags'
import { STATUS_PAGE_URL } from '@/lib/status-page'
import { useStatusPage } from '@/hooks/queries/status-page'

const INCIDENT_NOTICE_ID = 'status-incident'

/** Set when the user closes the notice, so a remount or poll doesn't raise it again mid-incident. */
let dismissedByUser = false

/**
 * Raises a persistent notification while status.sim.ai reports a major or critical incident, and
 * withdraws it when the status clears; it stays across routes, including pages without a sidebar,
 * until then. status.sim.ai reports Sim Cloud, so a self-hosted
 * deployment neither polls nor shows it.
 */
export function useIncidentNotice() {
  const { hosted } = useDeploymentShape()
  const { data } = useStatusPage({ enabled: hosted && !isStatusNoticePreviewEnabled })
  const indicator = isStatusNoticePreviewEnabled ? 'critical' : data?.status.indicator
  const isIncident = indicator === 'major' || indicator === 'critical'

  useEffect(() => {
    if (!isIncident) {
      if (indicator === undefined) return
      dismissedByUser = false
      toast.dismiss(INCIDENT_NOTICE_ID)
      return
    }
    if (dismissedByUser) return
    toast.warning('Sim is having issues', {
      id: INCIDENT_NOTICE_ID,
      duration: 0,
      persistAcrossRoutes: true,
      action: {
        label: 'View status',
        onClick: () => window.open(STATUS_PAGE_URL, '_blank', 'noopener,noreferrer'),
      },
      onUserDismiss: () => {
        dismissedByUser = true
      },
    })
  }, [isIncident, indicator])
}
