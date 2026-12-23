'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { CircleCheck, Database, Plus } from '@sim/emcn/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useCreateMemorySpace,
  useMemorySpaces,
  useSelectMemorySpace,
} from '@/hooks/queries/memory-spaces'

interface KnowledgeGraphsProps {
  organizationId: string
}

export function KnowledgeGraphs({ organizationId }: KnowledgeGraphsProps) {
  const spaces = useMemorySpaces(organizationId)
  const { error, isFetching, refetch } = spaces
  const data = isBlockingQueryError(spaces) ? undefined : spaces.data
  const select = useSelectMemorySpace(organizationId)
  const [creating, setCreating] = useState(false)
  return (
    <SettingsPanel
      actions={
        data
          ? [
              {
                label: 'New graph',
                icon: Plus,
                onSelect: () => setCreating(true),
                disabled: select.isPending,
              },
            ]
          : []
      }
    >
      {error && (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load knowledge graphs"
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {!data ? null : (
        <SettingsList empty='No knowledge graphs yet'>
          {data.spaces.map((space) => {
            const active = space.id === data.activeSpaceId
            return (
              <ActivityRow
                key={space.id ?? 'default'}
                readOnly
                leading={<Database />}
                title={space.name}
                textMetadata={active ? <Badge>Active</Badge> : undefined}
                actions={
                  active ? undefined : (
                    <SettingsRowActions
                      subject={space.name}
                      actions={[
                        {
                          label: 'Make active',
                          icon: CircleCheck,
                          primary: true,
                          disabled: select.isPending || creating,
                          onSelect: () =>
                            select.mutate(
                              { spaceId: space.id },
                              {
                                onError: (failure) =>
                                  toast.error("Couldn't switch knowledge graph", {
                                    description: getUserFacingErrorMessage(failure, ''),
                                  }),
                              }
                            ),
                        },
                      ]}
                    />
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
      srTitle='Create knowledge graph'
    >
      <ChipModalHeader onClose={onClose}>Create knowledge graph</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='custom'
          title='Name'
          hint='Starts empty and is used for new chats. Your other graphs are kept'
        >
          <ChipInput
            aria-label='Graph name'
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
          label: create.isPending ? 'Creating…' : 'Create and activate',
          onClick: submit,
          disabled: create.isPending || !name.trim(),
        }}
      />
    </ChipModal>
  )
}
