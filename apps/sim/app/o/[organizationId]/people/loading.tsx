'use client'

import { Users } from '@sim/emcn/icons'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

/** The People header while the page loads; its actions and view depend on the viewer and the URL. */
export default function PeopleLoading() {
  return <ResourceChromeFallback icon={Users} title='People' loadingLabel='Loading people…' />
}
