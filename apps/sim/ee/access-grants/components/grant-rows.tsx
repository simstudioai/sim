'use client'

import { ActivityRow } from '@sim/emcn'
import { describeEnd } from '@/lib/access-grants/end-date'
import { formatPeople, formatPlaces, plural } from '@/ee/access-grants/lib/counts'
import type { AccessGrant } from '@/hooks/queries/access-grants'

/** People, items, where and until when, for a grant's list row. */
function summarizeGrant(grant: AccessGrant): string {
  return [
    grant.directoryGroup
      ? `${formatPeople(grant.memberCount)} + ${grant.directoryGroup.displayName}`
      : formatPeople(grant.memberCount),
    plural(grant.items.length, 'item'),
    formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length),
    describeEnd(grant.endsAt, ''),
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * One grant as a selectable list row that opens the grant. Returns the `ActivityRow` element
 * itself, so a `SettingsList` sees its rows and renders them as a list.
 */
export function grantRow(grant: AccessGrant, onOpen: (grantId: string) => void) {
  return (
    <ActivityRow
      key={grant.id}
      density='comfortable'
      title={grant.name}
      detail={grant.reason || undefined}
      textMetadata={<span className='tabular-nums'>{summarizeGrant(grant)}</span>}
      onOpen={() => onOpen(grant.id)}
    />
  )
}

interface GrantRowsProps {
  grants: AccessGrant[]
  onOpen: (grantId: string) => void
}

/** Grants as selectable list rows, for free pages that load this module on demand. */
export function GrantRows({ grants, onOpen }: GrantRowsProps) {
  return <>{grants.map((grant) => grantRow(grant, onOpen))}</>
}
