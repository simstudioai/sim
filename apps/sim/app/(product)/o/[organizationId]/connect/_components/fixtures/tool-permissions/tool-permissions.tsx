'use client'

import { useState } from 'react'
import type {
  CredentialToolPermissions,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'
import type { ToolPermissionChange } from '@/app/(product)/_lib/shared/integrations'
import { ToolPermissions } from '@/app/(product)/o/[organizationId]/connect/_components/tool-permissions/tool-permissions'

interface FixtureToolPermissionsProps {
  account: Pick<IntegrationCredential, 'status'>
  permissions: CredentialToolPermissions
  onChange: (next: CredentialToolPermissions) => void
  readOnly?: boolean
}

/**
 * Example tool policies in the live `ToolPermissions`, edited in the product session. A group
 * change sets its default and clears that group's overrides, as the server's does.
 */
export function FixtureToolPermissions({
  account,
  permissions,
  onChange,
  readOnly,
}: FixtureToolPermissionsProps) {
  const [query, setQuery] = useState('')

  function apply(change: ToolPermissionChange) {
    if (change.kind === 'group') {
      onChange({
        ...permissions,
        [change.effect]: change.policy,
        tools: permissions.tools.map((tool) =>
          tool.kind === change.effect ? { ...tool, override: null } : tool
        ),
      })
      return
    }
    onChange({
      ...permissions,
      tools: permissions.tools.map((tool) =>
        tool.id === change.toolId
          ? {
              ...tool,
              override:
                change.policy === null || change.policy === permissions[tool.kind]
                  ? null
                  : change.policy,
            }
          : tool
      ),
    })
  }

  return (
    <ToolPermissions
      permissions={{
        read: permissions.read,
        write: permissions.write,
        canAutoApprove: permissions.canAutoApprove,
        accountActive: account.status === 'active',
        tools: permissions.tools.map((tool) => ({
          id: tool.id,
          label: tool.label,
          description: tool.description ?? '',
          kind: tool.kind,
          policy: tool.override ?? permissions[tool.kind],
          inherited: tool.override === null,
        })),
      }}
      query={query}
      onQueryChange={setQuery}
      pending={Boolean(readOnly)}
      onChange={apply}
    />
  )
}
