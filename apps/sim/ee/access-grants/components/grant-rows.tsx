'use client'

import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { formatPeople, formatPlaces, plural } from '@/ee/access-grants/lib/counts'
import { describeEnd } from '@/ee/access-grants/lib/end-date'
import type { AccessGrant } from '@/hooks/queries/access-grants'

/** People, items, where and until when, for a grant's list row. */
function summarizeGrant(grant: AccessGrant): string {
  return [
    grant.directoryGroup
      ? `${formatPeople(grant.memberCount)} + ${grant.directoryGroup.displayName}`
      : formatPeople(grant.memberCount),
    plural(grant.items.filter((item) => item.includedForKey === null).length, 'item'),
    formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length),
    describeEnd(grant.endsAt, ''),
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
          trailing={
            <span className='whitespace-nowrap text-[var(--text-muted)] text-caption tabular-nums'>
              {summarizeGrant(grant)}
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
