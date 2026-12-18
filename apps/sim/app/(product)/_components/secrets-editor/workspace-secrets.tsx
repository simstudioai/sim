'use client'

import { FailureNotice } from '@sim/emcn/status'
import {
  SecretRows,
  type SecretsHeader,
} from '@/app/(product)/_components/secrets-editor/secret-rows'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { setRecordValue, useWorkspaceSecrets } from '@/app/(product)/_lib/data/secrets'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspaceSettingsSection } from '@/app/(product)/_lib/data/workspace-settings'

export interface WorkspaceSecretsProps {
  workspaceId: string
  onViewDetails: (credentialId: string) => void
  header: SecretsHeader
}

/**
 * The workspace's and the viewer's own secrets, saved together. A personal secret the workspace
 * also names is overridden by it, and a secret named by a `{{` suggestion's "Add secret" arrives
 * as a pending create request.
 */
export function WorkspaceSecrets({ workspaceId, onViewDetails, header }: WorkspaceSecretsProps) {
  const { canMutate } = useWorkspaceSettingsSection(workspaceId, 'secrets')
  const secrets = useWorkspaceSecrets(workspaceId, useWorkspaceRole(workspaceId).canAdmin)

  if (secrets.failed || !secrets.workspaceVariables || !secrets.personalVariables)
    return (
      <SectionStack>
        {header((leave) => leave(), null)}
        {secrets.failed && (
          <FailureNotice
            message='Couldn’t load secrets'
            retrying={secrets.retrying}
            onRetry={secrets.retry}
          />
        )}
      </SectionStack>
    )
  const personal: Record<string, string> = {}
  for (const { key, value } of Object.values(secrets.personalVariables)) {
    setRecordValue(personal, key, value)
  }
  return (
    <SecretRows
      key={workspaceId}
      header={header}
      isSaving={secrets.isSaving}
      createRequestsFor={workspaceId}
      onViewDetails={onViewDetails}
      scopes={[
        {
          id: 'workspace',
          title: 'Workspace',
          noun: 'workspace',
          variables: secrets.workspaceVariables,
          canCreate: canMutate,
          rowAccess: secrets.rowAccess,
          save: ({ upsert, remove }) => secrets.saveWorkspace({ upsert, remove }),
        },
        {
          id: 'personal',
          title: 'Personal',
          noun: 'personal',
          variables: personal,
          overriddenBy: 0,
          takesCreateRequests: true,
          save: ({ saved }) => secrets.savePersonal(saved),
        },
      ]}
    />
  )
}
