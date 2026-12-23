'use client'

import { useState } from 'react'
import { EmptyLine, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import {
  CreateOrganizationApiKeyModal,
  ORGANIZATION_API_KEY_SCOPE_LABELS,
} from '@/app/o/[organizationId]/settings/components/organization-api-keys/create-organization-api-key-modal'
import { KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useDeleteOrganizationApiKey,
  useOrganizationApiKeys,
} from '@/hooks/queries/organization-api-keys'

interface OrganizationApiKeysProps {
  organizationId: string
}

export function OrganizationApiKeys({ organizationId }: OrganizationApiKeysProps) {
  const keys = useOrganizationApiKeys(organizationId)
  const data = isBlockingQueryError(keys) ? undefined : keys.data
  const deleteKey = useDeleteOrganizationApiKey()
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const term = searchTerm.trim().toLowerCase()
  const matching = (data ?? []).filter((apiKey) => apiKey.name.toLowerCase().includes(term))

  return (
    <>
      <SettingsPanel
        search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search API keys…' }}
        actions={
          data === undefined
            ? []
            : [
                {
                  label: 'New API key',
                  icon: Plus,
                  variant: 'primary',
                  onSelect: () => setIsCreateOpen(true),
                },
              ]
        }
      >
        {keys.isError && data === undefined ? (
          <SettingsQueryErrorState
            error={keys.error}
            fallback="Couldn't load API keys"
            isRetrying={keys.isFetching}
            onRetry={() => void keys.refetch()}
          />
        ) : !data ? null : (
          <>
            {keys.isError && (
              <SettingsQueryErrorState
                error={keys.error}
                fallback="Couldn't refresh API keys"
                isRetrying={keys.isFetching}
                onRetry={() => void keys.refetch()}
              />
            )}
            {term && matching.length === 0 ? (
              <EmptyLine>No matching API keys</EmptyLine>
            ) : (
              <KeysList
                noun='API key'
                empty='No API keys yet'
                keys={matching.map((apiKey) => ({
                  ...apiKey,
                  tags: apiKey.scopes.map((scope) => ORGANIZATION_API_KEY_SCOPE_LABELS[scope]),
                }))}
                onRevoke={(apiKey) =>
                  deleteKey.mutateAsync({ organizationId, keyId: apiKey.id }).catch((error) =>
                    toast.error("Couldn't revoke API key", {
                      description: getUserFacingErrorMessage(error, ''),
                    })
                  )
                }
              />
            )}
          </>
        )}
      </SettingsPanel>

      <CreateOrganizationApiKeyModal
        organizationId={organizationId}
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
      />
    </>
  )
}
