'use client'

import { useMemo, useState } from 'react'
import {
  ActivityRow,
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  SecretReveal,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatDate } from '@sim/utils/formatting'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  type CopilotKey,
  useCopilotKeys,
  useDeleteCopilotKey,
  useGenerateCopilotKey,
} from '@/hooks/queries/copilot-keys'

const logger = createLogger('CopilotSettings')

/** Formats a key's last-used timestamp, falling back to "Never" when unset. */
function formatLastUsed(dateString?: string | null): string {
  if (!dateString) return 'Never'
  return formatDate(new Date(dateString))
}

/**
 * Copilot Keys management component for handling API keys used with the Copilot feature.
 * Provides functionality to create, view, and delete copilot API keys.
 */
export function Copilot() {
  const { data, isLoading, error, isFetching, refetch } = useCopilotKeys()
  const keys = useMemo(() => data ?? [], [data])
  const generateKey = useGenerateCopilotKey()
  const deleteKeyMutation = useDeleteCopilotKey()

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)
  const [newKeyName, setNewKeyName] = useState('')
  const [newKey, setNewKey] = useState<string | null>(null)
  const [showNewKeyDialog, setShowNewKeyDialog] = useState(false)
  const [deleteKey, setDeleteKey] = useState<CopilotKey | null>(null)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [createError, setCreateError] = useState<string | null>(null)

  const filteredKeys = useMemo(() => {
    if (!searchTerm.trim()) return keys
    const term = searchTerm.toLowerCase()
    return keys.filter(
      (key) =>
        key.name?.toLowerCase().includes(term) || key.displayKey?.toLowerCase().includes(term)
    )
  }, [keys, searchTerm])

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return

    const trimmedName = newKeyName.trim()
    const isDuplicate = keys.some((k) => k.name === trimmedName)
    if (isDuplicate) {
      setCreateError(`A Chat key named "${trimmedName}" already exists.`)
      return
    }

    setCreateError(null)
    try {
      const data = await generateKey.mutateAsync({ name: trimmedName })
      if (data?.key?.apiKey) {
        setNewKey(data.key.apiKey)
        setShowNewKeyDialog(true)
        setNewKeyName('')
        setCreateError(null)
        setIsCreateDialogOpen(false)
      }
    } catch (error) {
      logger.error('Failed to generate copilot API key', { error })
      setCreateError('Failed to create Chat key. Check your connection and try again.')
    }
  }

  const handleDeleteKey = async () => {
    if (!deleteKey) return
    try {
      setShowDeleteDialog(false)
      const keyToDelete = deleteKey
      setDeleteKey(null)

      await deleteKeyMutation.mutateAsync({ keyId: keyToDelete.id })
    } catch (error) {
      logger.error('Failed to delete copilot API key', { error })
    }
  }

  const showNoResults = searchTerm.trim() && filteredKeys.length === 0 && keys.length > 0

  const actions: SettingsAction[] = [
    {
      text: 'Create Chat key',
      icon: Plus,
      variant: 'primary',
      onSelect: () => {
        setIsCreateDialogOpen(true)
        setCreateError(null)
      },
      disabled: isLoading,
    },
  ]

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search Chat keys...',
        }}
        actions={actions}
      >
        {error && !data ? (
          <SettingsQueryErrorState
            error={error}
            fallback='Failed to load API keys'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        ) : isLoading ? null : showNoResults ? (
          <SettingsEmptyState variant='inline'>
            No Chat keys found matching "{searchTerm}"
          </SettingsEmptyState>
        ) : (
          <SettingsList title='Chat keys' empty='No Chat keys yet'>
            {filteredKeys.map((key) => (
              <ActivityRow
                key={key.id}
                readOnly
                density='comfortable'
                title={key.name || 'Unnamed key'}
                detail={key.displayKey}
                textMetadata={`last used ${formatLastUsed(key.lastUsed).toLowerCase()}`}
                actions={
                  <Chip
                    className={DESTRUCTIVE_HOVER_CLASS}
                    onClick={() => {
                      setDeleteKey(key)
                      setShowDeleteDialog(true)
                    }}
                  >
                    Delete
                  </Chip>
                }
              />
            ))}
          </SettingsList>
        )}
      </SettingsPanel>

      <ChipModal
        open={isCreateDialogOpen}
        onOpenChange={setIsCreateDialogOpen}
        srTitle='Create Chat key'
      >
        <ChipModalHeader onClose={() => setIsCreateDialogOpen(false)}>
          Create Chat key
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='input'
            title='Key name'
            value={newKeyName}
            onChange={(value) => {
              setNewKeyName(value)
              if (createError) setCreateError(null)
            }}
            placeholder='e.g., Development, Production'
            required
          />
          <ChipModalError>{createError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => {
            setIsCreateDialogOpen(false)
            setNewKeyName('')
            setCreateError(null)
          }}
          primaryAction={{
            label: generateKey.isPending ? 'Creating...' : 'Create',
            onClick: handleCreateKey,
            disabled: !newKeyName.trim() || generateKey.isPending,
          }}
        />
      </ChipModal>

      <ChipModal
        open={showNewKeyDialog}
        onOpenChange={(open) => {
          setShowNewKeyDialog(open)
          if (!open) {
            setNewKey(null)
          }
        }}
        srTitle='Chat key created'
      >
        <ChipModalHeader
          onClose={() => {
            setShowNewKeyDialog(false)
            setNewKey(null)
          }}
        >
          Chat key created
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalField type='custom' title="Copy it now. You won't see it again.">
            {newKey && <SecretReveal value={newKey} />}
          </ChipModalField>
        </ChipModalBody>
        <ChipModalFooter
          hideCancel
          primaryAction={{
            label: 'Done',
            onClick: () => {
              setShowNewKeyDialog(false)
              setNewKey(null)
            },
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={showDeleteDialog}
        onOpenChange={(open) => {
          if (!open) {
            setShowDeleteDialog(false)
            setDeleteKey(null)
          }
        }}
        srTitle='Delete Chat key'
        title='Delete Chat key'
        text={[
          'Delete ',
          { text: deleteKey?.name || 'Unnamed key', bold: true },
          '? ',
          { text: 'Anything using it loses access immediately.', error: true },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDeleteKey,
          pending: deleteKeyMutation.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
