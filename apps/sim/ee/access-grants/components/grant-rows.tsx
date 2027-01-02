'use client'

import { ActivityRow, Badge } from '@sim/emcn'
import { describeEnd } from '@/lib/access-grants/end-date'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatPlaces } from '@/ee/access-grants/lib/counts'
import type { AccessGrant } from '@/hooks/queries/access-grants'

/** Who or which workspaces, items, where and until when, for a grant's list row. */
function summarizeGrant(grant: AccessGrant): string {
  const places = formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length)
  const items = countLabel(grant.items.length, 'item')
  const people = countLabel(grant.memberCount, 'person', 'people')
  const reach =
    grant.audience === 'workspaces'
      ? [places, items]
      : [
          grant.directoryGroup ? `${people} + ${grant.directoryGroup.displayName}` : people,
          items,
          places,
        ]
  return [...reach, describeEnd(grant.endsAt, '')].filter(Boolean).join(' · ')
}

interface GrantRowProps {
  grant: AccessGrant
  onOpen: (grantId: string) => void
}

/** One grant as a selectable list row that opens the grant. */
export function GrantRow({ grant, onOpen }: GrantRowProps) {
  return (
    <ActivityRow
      title={grant.name}
      detail={grant.reason || undefined}
      textMetadata={
        <span className='flex items-center gap-2'>
          {grant.audience === 'workspaces' && <Badge>Workspace</Badge>}
          <span className='tabular-nums'>{summarizeGrant(grant)}</span>
        </span>
      }
      onOpen={() => onOpen(grant.id)}
    />
  )
}
