'use client'

import { Combobox } from '@sim/emcn/combobox'
import { InlineNotice } from '@sim/emcn/status'
import { FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { MetadataFields } from '@/app/(product)/_components/workspace/metadata-fields/metadata-fields'
import type { CustomBlock } from '@/app/(product)/_lib/data/custom-blocks'

interface SourceOption {
  id: string
  name: string
}

interface BlockSourceProps {
  /** The published block, whose source is fixed; `null` while publishing a new one. */
  existing: CustomBlock | null
  notDeployed: boolean
  workspaces: readonly SourceOption[]
  workspaceId: string
  onWorkspaceChange: (workspaceId: string) => void
  workflows: readonly SourceOption[]
  workflowId: string
  onWorkflowChange: (workflowId: string) => void
}

/** The deployed workflow a block runs: picked while publishing, read-only once published. */
export function BlockSource({
  existing,
  notDeployed,
  workspaces,
  workspaceId,
  onWorkspaceChange,
  workflows,
  workflowId,
  onWorkflowChange,
}: BlockSourceProps) {
  return (
    <SettingsSection title='Source'>
      <FieldStack>
        {existing ? (
          <>
            <MetadataFields
              label='Source workflow'
              fields={[
                { id: 'workspace', label: 'Workspace', value: existing.workspaceName ?? '—' },
                { id: 'workflow', label: 'Workflow', value: existing.workflowName },
              ]}
            />
            {notDeployed && (
              <InlineNotice
                intent='warning'
                message='This workflow isn’t deployed. Redeploy it so the block can run'
              />
            )}
          </>
        ) : (
          <>
            <Combobox
              label='Workspace'
              options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
              value={workspaceId}
              onValueChange={(next) => {
                if (next) onWorkspaceChange(next)
              }}
              placeholder='Select a workspace'
              searchLabel='Search workspaces'
            />
            <Combobox
              label='Workflow'
              options={workflows.map((w) => ({ value: w.id, label: w.name }))}
              value={workflowId || null}
              onValueChange={(next) => onWorkflowChange(next ?? '')}
              placeholder='Select a deployed workflow'
              searchLabel='Search workflows'
              error={
                notDeployed
                  ? 'This workflow isn’t deployed. Deploy it first, then publish it as a block'
                  : undefined
              }
              disabled={workflows.length === 0}
              disabledReason={workflows.length === 0 ? 'No workflows in this workspace' : undefined}
            />
          </>
        )}
      </FieldStack>
    </SettingsSection>
  )
}
