'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { Database, Plus } from '@sim/emcn/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import {
  useCreateMemorySpace,
  useMemorySpaces,
  useSelectMemorySpace,
} from '@/hooks/queries/memory-spaces'

interface KnowledgeGraphsProps {
  organizationId: string
}

export function KnowledgeGraphs({ organizationId }: KnowledgeGraphsProps) {
  const { data, isLoading, error, isFetching, refetch } = useMemorySpaces(organizationId)
  const select = useSelectMemorySpace(organizationId)
  const [creating, setCreating] = useState(false)
  return (
    <SettingsPanel
      actions={[
        {
          text: 'New graph',
          icon: Plus,
          onSelect: () => setCreating(true),
          disabled: isLoading || !!error || select.isPending,
        },
      ]}
    >
      {error ? (
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load knowledge graphs'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
          variant='inline'
        />
      ) : isLoading ? null : (
        <SettingsList title='Knowledge graphs' empty='No knowledge graphs yet'>
          {data?.spaces.map((space) => {
            const active = space.id === data.activeSpaceId
            return (
              <ActivityRow
                key={space.id ?? 'default'}
                readOnly
                density='comfortable'
                leading={<Database />}
                title={space.name}
                detail={
                  space.id === null
                    ? 'Your original knowledge graph.'
                    : 'Private to you in this organization.'
                }
                textMetadata={active ? <Badge variant='mono'>Active</Badge> : undefined}
                actions={
                  active ? undefined : (
                    <Chip
                      disabled={select.isPending || creating}
                      onClick={() =>
                        select.mutate(
                          { spaceId: space.id },
                          { onError: (failure) => toast.error(failure.message) }
                        )
                      }
                    >
                      Make active
                    </Chip>
                  )
                }
              />
            )
          })}
        </SettingsList>
      )}
      {creating && (
        <CreateKnowledgeGraph organizationId={organizationId} onClose={() => setCreating(false)} />
      )}
    </SettingsPanel>
  )
}

interface CreateKnowledgeGraphProps extends KnowledgeGraphsProps {
  onClose: () => void
}
function CreateKnowledgeGraph({ organizationId, onClose }: CreateKnowledgeGraphProps) {
  const create = useCreateMemorySpace(organizationId)
  const [name, setName] = useState('')
  const submit = () => create.mutate({ name: name.trim() }, { onSuccess: onClose })
  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      dismissDisabled={create.isPending}
      srTitle='New knowledge graph'
    >
      <ChipModalHeader onClose={onClose}>New knowledge graph</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='custom'
          title='Name'
          hint='Starts empty and is used for new chats. Your other graphs are kept.'
        >
          <ChipInput
            aria-label='Graph name'
            placeholder='e.g. Fresh exploration'
            value={name}
            maxLength={100}
            disabled={create.isPending}
            onChange={(event) => setName(event.target.value)}
          />
        </ChipModalField>
        <ChipModalError>{create.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: create.isPending ? 'Creating...' : 'Create and activate',
          onClick: submit,
          disabled: create.isPending || !name.trim(),
        }}
      />
    </ChipModal>
  )
}
