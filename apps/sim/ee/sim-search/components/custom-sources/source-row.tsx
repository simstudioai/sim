'use client'

import { useState } from 'react'
import { ChipLink } from '@sim/emcn'
import type { CustomSourceSummary } from '@/lib/api/contracts/custom-search-sources'
import { getCustomSourceIcon } from '@/lib/credential-groups/custom-source-icon'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { RemoveCustomSourceModal } from '@/ee/sim-search/components/custom-sources/remove-modal'

export const CUSTOM_SOURCE_STATUS_LABELS = {
  setup: 'Setup not finished',
  on: 'Member accounts',
  off: 'Off',
} as const satisfies Record<CustomSourceSummary['status'], string>

interface CustomSourceRowProps {
  organizationId: string
  source: CustomSourceSummary
}

export function CustomSourceRow({ organizationId, source }: CustomSourceRowProps) {
  const [removing, setRemoving] = useState(false)
  return (
    <>
      <SettingsResourceRow
        iconVariant='custom'
        icon={
          <IntegrationTile
            blockType={CUSTOM_MCP_CONNECTOR_ID}
            icon={getCustomSourceIcon(source.iconUrl)}
          />
        }
        title={source.name}
        description={CUSTOM_SOURCE_STATUS_LABELS[source.status]}
        trailing={
          <div className='flex gap-2'>
            <ChipLink href={organizationRoutes(organizationId).customSource(source.sourceId)}>
              {source.status === 'setup' ? 'Finish setup' : 'Configure'}
            </ChipLink>
            <RowActionsMenu
              label={`${source.name} source actions`}
              actions={[
                { label: 'Remove source', destructive: true, onSelect: () => setRemoving(true) },
              ]}
            />
          </div>
        }
      />
      {removing && (
        <RemoveCustomSourceModal
          organizationId={organizationId}
          source={source}
          onClose={() => setRemoving(false)}
          onRemoved={() => setRemoving(false)}
        />
      )}
    </>
  )
}
