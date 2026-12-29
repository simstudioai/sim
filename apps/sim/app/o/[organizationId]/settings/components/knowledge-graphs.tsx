'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { CircleCheck, Database, Plus } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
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
  const data = readableData(spaces)
  const select = useSelectMemorySpace(organizationId)
  const [creating, setCreating] = useState(false)
  const busyReason = select.isPending ? 'Wait for the current change to finish' : undefined
  return (
    <SettingsPanel
      actions={[
        {
          label: 'New graph',
          icon: Plus,
          onSelect: () => setCreating(true),
          disabled: select.isPending,
          disabledReason: busyReason,
        },
      ]}
    >
      {spaces.error && <QueryLoadError query={spaces} fallback="Couldn't load knowledge graphs" />}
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
                          disabledReason: creating ? 'Finish creating the graph first' : busyReason,
                          onSelect: () =>
                            select.mutate(
                              { spaceId: space.id },
                              {
                                onError: (failure) =>
                                  toastError("Couldn't switch knowledge graph", failure),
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
          type='input'
          title='Name'
          hint='Starts empty and is used for new chats. Your other graphs are kept'
          value={name}
          onChange={setName}
          maxLength={100}
          disabled={create.isPending}
        />
        <ChipModalError>
          {create.error &&
            getUserFacingErrorMessage(create.error, "Couldn't create knowledge graph. Try again")}
        </ChipModalError>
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
