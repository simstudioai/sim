'use client'

import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice } from '@sim/emcn/status'
import { notFound } from 'next/navigation'
import {
  useToolPermissions,
  useToolPermissionsSearch,
} from '@/app/(product)/_lib/data/integrations'
import { ProviderHeading } from '@/app/(product)/o/[organizationId]/connect/_components/provider-heading/provider-heading'
import { ToolPermissions } from '@/app/(product)/o/[organizationId]/connect/_components/tool-permissions/tool-permissions'

interface ToolPermissionsPanelProps {
  organizationId: string
  credentialId: string
  /** The account's own page names it; inside an integration's page the heading already has. */
  showHeading?: boolean
}

export function ToolPermissionsPanel({
  organizationId,
  credentialId,
  showHeading = false,
}: ToolPermissionsPanelProps) {
  const { query, missing, view, pending, save } = useToolPermissions(organizationId, credentialId)
  const { search, setSearch } = useToolPermissionsSearch()
  // The account's own page has nothing to show for an account the viewer cannot read.
  if (missing && showHeading) notFound()
  if (missing) return <EmptyState title='This account is no longer available' />
  if (query.error)
    return (
      <FailureNotice
        message='Could not load tool permissions'
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  if (!view) return null
  return (
    <>
      {showHeading && (
        <ProviderHeading
          name={view.heading.name}
          description={view.heading.account}
          icon={view.heading.icon}
        />
      )}
      <ToolPermissions
        permissions={view.permissions}
        query={search}
        onQueryChange={setSearch}
        pending={pending}
        onChange={save}
      />
    </>
  )
}
