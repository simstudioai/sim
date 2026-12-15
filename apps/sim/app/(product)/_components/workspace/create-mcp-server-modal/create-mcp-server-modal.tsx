'use client'

import { useState } from 'react'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame, TextAreaField, TextField } from '@sim/emcn/field'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { useCreateWorkflowMcpServer } from '@/app/(product)/_lib/data/mcp'

interface CreateMcpServerModalProps {
  workspaceId: string
  /** Only an admin may make a server public. */
  canChangeVisibility: boolean
  /** Deployed workflows the new server can start with; absent hides the choice. */
  workflowOptions?: readonly { value: string; label: string }[]
  onClose: () => void
}

/** A new workflow MCP server for the workspace, private unless an admin opens it up. */
export function CreateMcpServerModal({
  workspaceId,
  canChangeVisibility,
  workflowOptions,
  onClose,
}: CreateMcpServerModalProps) {
  const createServer = useCreateWorkflowMcpServer()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isPublic, setIsPublic] = useState(false)
  const [workflowIds, setWorkflowIds] = useState<string[]>([])
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title='Create workflow MCP server'
      confirmLabel={createServer.isPending ? 'Creating…' : 'Create server'}
      confirmDisabled={!name.trim()}
      onConfirm={async () => {
        await createServer.mutateAsync({
          workspaceId,
          name: name.trim(),
          description: description.trim() || undefined,
          isPublic,
          workflowIds: workflowIds.length > 0 ? workflowIds : undefined,
        })
      }}
    >
      <TextField
        label='Server name'
        placeholder='e.g., My MCP Server'
        value={name}
        onChange={setName}
        required
        autoComplete='off'
      />
      <TextAreaField
        label='Description'
        placeholder='Describe what this MCP server does'
        value={description}
        onChange={setDescription}
        optional
      />
      {workflowOptions && (
        <Combobox
          multiple
          label='Workflows'
          options={workflowOptions}
          value={workflowIds}
          onValueChange={setWorkflowIds}
          placeholder='Select workflows…'
          searchLabel='Search workflows'
        />
      )}
      <FieldFrame label='Access' hint={isPublic ? 'No authentication required' : undefined}>
        <ToggleGroup
          label='Server access'
          options={[
            { value: 'private', label: 'Private', disabled: !canChangeVisibility },
            { value: 'public', label: 'Public', disabled: !canChangeVisibility },
          ]}
          value={isPublic ? 'public' : 'private'}
          onSelect={(value) => setIsPublic(value === 'public')}
        />
      </FieldFrame>
    </Dialog>
  )
}
