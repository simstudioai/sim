'use client'

import { ChipLink } from '@sim/emcn'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { getAccessCatalogHref } from '@/ee/access-requests/lib/navigation'
import type { AccessRequestCatalogKind } from '@/ee/access-requests/lib/types'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

interface RequestMoreAccessProps {
  scope: AccessRequestScope
  kind: AccessRequestCatalogKind
  /** Asks whether something is missing, such as "Need another source?". */
  prompt: string
}

/**
 * Ends a list that leaves out what the viewer's permission group withholds. Renders only when an
 * admin lets them request something of this kind, so a list with nothing more to offer just ends.
 */
export function RequestMoreAccess({ scope, kind, prompt }: RequestMoreAccessProps) {
  const { data } = useDiscoverAccessRequests({
    ...scope,
    targetKind: kind,
    state: 'requestable',
    limit: 1,
    offset: 0,
  })
  if (!data?.enabled || data.entries.length === 0) return null

  return (
    <div className='flex items-center justify-between gap-2 py-1.5'>
      <span className='text-[var(--text-muted)] text-sm'>{prompt}</span>
      <ChipLink href={getAccessCatalogHref(scope, kind)}>Request access</ChipLink>
    </div>
  )
}
