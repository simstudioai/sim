'use client'

import { useState } from 'react'
import { ActivityRow, Chip, ChipConfirmModal, ChipTag, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type { OrganizationApiKey } from '@/lib/api/contracts/api-keys'
import {
  CreateOrganizationApiKeyModal,
  ORGANIZATION_API_KEY_SCOPE_LABELS,
} from '@/app/o/[organizationId]/settings/components/organization-api-keys/create-organization-api-key-modal'
import { formatApiKeyCaption } from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  useDeleteOrganizationApiKey,
  useOrganizationApiKeys,
} from '@/hooks/queries/organization-api-keys'

interface OrganizationApiKeysProps {
  organizationId: string
}

export function OrganizationApiKeys({ organizationId }: OrganizationApiKeysProps) {
  const keys = useOrganizationApiKeys(organizationId)
  const deleteKey = useDeleteOrganizationApiKey()
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<OrganizationApiKey | null>(null)

  return (
    <>
      <SettingsPanel
        actions={[
          {
            text: 'Create API key',
            icon: Plus,
            variant: 'primary',
            onSelect: () => setIsCreateOpen(true),
            disabled: keys.data === undefined,
          },
        ]}
      >
        {keys.isError && keys.data === undefined ? (
          <SettingsQueryErrorState
            error={keys.error}
            fallback='Failed to load API keys'
            isRetrying={keys.isFetching}
            onRetry={() => void keys.refetch()}
          />
        ) : !keys.data ? null : (
          <>
            {keys.isError && (
              <SettingsQueryErrorState
                variant='inline'
                error={keys.error}
                fallback='Failed to refresh API keys'
                isRetrying={keys.isFetching}
                onRetry={() => void keys.refetch()}
              />
            )}
            <SettingsList title='API keys' empty='No API keys yet'>
              {keys.data.map((apiKey) => (
                <ActivityRow
                  key={apiKey.id}
                  readOnly
                  density='comfortable'
                  title={apiKey.name}
                  detail={apiKey.displayKey}
                  textMetadata={
                    <span className='flex items-center gap-2'>
                      {apiKey.scopes.map((scope) => (
                        <ChipTag key={scope} variant='gray'>
                          {ORGANIZATION_API_KEY_SCOPE_LABELS[scope]}
                        </ChipTag>
                      ))}
                      <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
                        {formatApiKeyCaption(apiKey)}
                      </span>
                    </span>
                  }
                  actions={
                    <Chip
                      className={DESTRUCTIVE_HOVER_CLASS}
                      onClick={() => setPendingDelete(apiKey)}
                    >
                      Delete
                    </Chip>
                  }
                />
              ))}
            </SettingsList>
          </>
        )}
      </SettingsPanel>

      <CreateOrganizationApiKeyModal
        organizationId={organizationId}
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
      />

      <ChipConfirmModal
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        srTitle='Delete API key'
        title='Delete API key'
        text={[
          'Deleting ',
          { text: pendingDelete?.name ?? 'this key', bold: true },
          ' ',
          { text: 'will immediately revoke access for any automation using it.', error: true },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: () => {
            if (!pendingDelete) return
            deleteKey.mutate(
              { organizationId, keyId: pendingDelete.id },
              {
                onError: (error) =>
                  toast.error(getErrorMessage(error, "Couldn't delete the API key")),
                onSettled: () => setPendingDelete(null),
              }
            )
          },
          pending: deleteKey.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
