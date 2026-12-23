'use client'

import { useState } from 'react'
import {
  ChipDropdown,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  type ComboboxOption,
} from '@sim/emcn'
import { workflowMcpAccessHint } from '@/app/workspace/[workspaceId]/settings/components/workflow-mcp-servers/utils'
import { useCreateWorkflowMcpServer } from '@/hooks/queries/workflow-mcp-servers'

const INITIAL_FORM_DATA: { name: string; description: string; isPublic: boolean } = {
  name: '',
  description: '',
  isPublic: false,
}

interface CreateWorkflowMcpServerModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  workflowOptions?: ComboboxOption[]
  canChangeVisibility: boolean
}

export function CreateWorkflowMcpServerModal({
  open,
  onOpenChange,
  workspaceId,
  workflowOptions,
  canChangeVisibility,
}: CreateWorkflowMcpServerModalProps) {
  const createServerMutation = useCreateWorkflowMcpServer()

  const [formData, setFormData] = useState({ ...INITIAL_FORM_DATA })
  const [selectedWorkflowIds, setSelectedWorkflowIds] = useState<string[]>([])

  const isFormValid = formData.name.trim().length > 0

  const [prevOpen, setPrevOpen] = useState(false)
  if (open && !prevOpen) {
    setFormData({ ...INITIAL_FORM_DATA })
    setSelectedWorkflowIds([])
  }
  if (open !== prevOpen) {
    setPrevOpen(open)
  }

  const createServer = () =>
    createServerMutation.mutateAsync({
      workspaceId,
      name: formData.name.trim(),
      description: formData.description.trim() || undefined,
      isPublic: formData.isPublic,
      workflowIds: selectedWorkflowIds.length > 0 ? selectedWorkflowIds : undefined,
    })

  const showWorkflows = workflowOptions !== undefined

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Create MCP server'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Create MCP server</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Server name'
          value={formData.name}
          onChange={(value) => setFormData({ ...formData, name: value })}
          required
        />
        <ChipModalField
          type='textarea'
          title='Description'
          value={formData.description}
          onChange={(value) => setFormData({ ...formData, description: value })}
        />
        {showWorkflows && (
          <ChipModalField type='custom' title='Workflows'>
            <ChipDropdown
              options={workflowOptions ?? []}
              multiple
              value={selectedWorkflowIds}
              onChange={setSelectedWorkflowIds}
              allLabel='Select workflows'
              searchable
              searchPlaceholder='Search workflows…'
              disabled={createServerMutation.isPending}
              fullWidth
              align='start'
              showAllOption={false}
            />
          </ChipModalField>
        )}
        <ChipModalField
          type='custom'
          title='Access'
          hint={workflowMcpAccessHint(formData.isPublic)}
        >
          {(aria) => (
            <ChipSwitch
              {...aria}
              value={formData.isPublic ? 'public' : 'private'}
              onChange={(value) => setFormData({ ...formData, isPublic: value === 'public' })}
              disabled={!canChangeVisibility}
              options={[
                { value: 'private', label: 'Private' },
                { value: 'public', label: 'Public' },
              ]}
            />
          )}
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: 'Create',
          pendingLabel: 'Creating…',
          onClick: createServer,
          errorFallback: "Couldn't create server. Try again.",
          disabled: !isFormValid,
        }}
      />
    </ChipModal>
  )
}
