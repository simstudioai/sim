'use client'

import { ChipTag } from '@sim/emcn'
import { describeEnd } from '@/lib/access-grants/end-date'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { formatPeople, formatPlaces, plural } from '@/ee/access-grants/lib/counts'
import type { AccessGrant } from '@/hooks/queries/access-grants'

/** Who or which workspaces, items, where and until when, for a grant's list row. */
function summarizeGrant(grant: AccessGrant): string {
  const places = formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length)
  const items = plural(grant.items.length, 'item')
  const end = describeEnd(grant.endsAt, '')
  if (grant.audience === 'workspaces') return [places, items, end].filter(Boolean).join(' · ')
  return [
    grant.directoryGroup
      ? `${formatPeople(grant.memberCount)} + ${grant.directoryGroup.displayName}`
      : formatPeople(grant.memberCount),
    items,
    places,
    end,
  ]
    .filter(Boolean)
    .join(' · ')
}

interface GrantRowsProps {
  grants: AccessGrant[]
  onOpen: (grantId: string) => void
}

/** Grants as list rows: name, reason, and who, what, where and until when. */
export function GrantRows({ grants, onOpen }: GrantRowsProps) {
  return (
    <div className={RESOURCE_LIST_STACK}>
      {grants.map((grant) => (
        <SettingsResourceRow
          key={grant.id}
          title={grant.name}
          description={grant.reason}
          badge={
            <span className='flex items-center gap-2'>
              {grant.audience === 'workspaces' && <ChipTag variant='gray'>Workspace</ChipTag>}
              <span className='text-caption whitespace-nowrap text-[var(--text-muted)] tabular-nums'>
                {summarizeGrant(grant)}
              </span>
            </span>
          }
          onClick={() => onOpen(grant.id)}
          clickLabel={`Open ${grant.name}`}
          navigable
        />
      ))}
    </div>
  )
}
