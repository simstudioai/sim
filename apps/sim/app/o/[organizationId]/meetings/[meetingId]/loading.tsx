'use client'

import { Mic } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: 'Meetings', onClick: noop },
  { label: '…', terminal: true },
]

/** The meeting page's header while the meeting loads; its actions depend on the meeting. */
export default function MeetingLoading() {
  return <ResourceChromeFallback icon={Mic} breadcrumbs={BREADCRUMBS} />
}
