'use client'

import { useMemo, useState } from 'react'
import { EmptyLine, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { CreateKeyModal, KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useCopilotKeys,
  useDeleteCopilotKey,
  useGenerateCopilotKey,
} from '@/hooks/queries/copilot-keys'

const logger = createLogger('CopilotSettings')

/**
 * Chat keys: keys for using Sim Chat from outside the app. Lists, creates and revokes them
 * through the shared keys components.
 */
export function Copilot() {
  const copilotKeys = useCopilotKeys()
  const { error, isFetching, refetch } = copilotKeys
  const data = isBlockingQueryError(copilotKeys) ? undefined : copilotKeys.data
  const keys = useMemo(
    () => (data ?? []).map((key) => ({ ...key, name: key.name || 'Unnamed key' })),
    [data]
  )
  const generateKey = useGenerateCopilotKey()
  const deleteKeyMutation = useDeleteCopilotKey()

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  const filteredKeys = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    if (!term) return keys
    return keys.filter(
      (key) => key.name.toLowerCase().includes(term) || key.displayKey.toLowerCase().includes(term)
    )
  }, [keys, searchTerm])

  const handleCreateKey = async ({ name }: { name: string }) => {
    try {
      const created = await generateKey.mutateAsync({ name })
      if (!created?.key?.apiKey) throw new Error('Missing key')
      return created.key.apiKey
    } catch (createError) {
      logger.error('Failed to generate copilot API key', { error: createError })
      throw new Error("Couldn't create Chat key. Check your connection and try again.")
    }
  }

  const showNoResults = searchTerm.trim() && filteredKeys.length === 0 && keys.length > 0

  const actions: SettingsAction[] =
    data === undefined
      ? []
      : [
          {
            label: 'New Chat key',
            icon: Plus,
            variant: 'primary',
            onSelect: () => setIsCreateDialogOpen(true),
          },
        ]

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search Chat keys…',
        }}
        actions={actions}
      >
        {error && (
          <SettingsQueryErrorState
            error={error}
            fallback="Couldn't load Chat keys"
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        )}
        {!data ? null : showNoResults ? (
          <EmptyLine>No matching Chat keys</EmptyLine>
        ) : (
          <KeysList
            noun='Chat key'
            empty='No Chat keys yet'
            keys={filteredKeys}
            onRevoke={async (key) => {
              try {
                await deleteKeyMutation.mutateAsync({ keyId: key.id })
              } catch (deleteError) {
                logger.error('Failed to delete copilot API key', { error: deleteError })
                toast.error("Couldn't revoke Chat key", {
                  description: getUserFacingErrorMessage(deleteError, ''),
                })
              }
            }}
          />
        )}
      </SettingsPanel>

      <CreateKeyModal
        open={isCreateDialogOpen}
        onOpenChange={setIsCreateDialogOpen}
        noun='Chat key'
        expiryOptions={null}
        validate={(name) =>
          (data ?? []).some((key) => key.name?.toLowerCase() === name.toLowerCase())
            ? `A Chat key named "${name}" already exists.`
            : null
        }
        onCreate={handleCreateKey}
      />
    </>
  )
}
