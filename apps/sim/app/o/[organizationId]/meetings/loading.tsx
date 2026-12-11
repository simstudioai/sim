'use client'

import { Mic } from '@sim/emcn/icons'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

export default function MeetingsLoading() {
  return (
    <Resource>
      <Resource.Header icon={Mic} title='Meetings' />
      <LoadingStatus>Loading meetings…</LoadingStatus>
    </Resource>
  )
}
