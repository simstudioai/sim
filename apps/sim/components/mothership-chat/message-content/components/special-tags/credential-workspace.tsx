'use client'

import type { ReactNode } from 'react'
import { ResourceWorkspaceHost } from '@/components/mothership-chat/resource-workspace-host'
import { CredentialWorkspaceContext } from '@/hooks/mothership-chat/credential-workspace-context'

export function CredentialWorkspaceHost({
  workspaceId,
  organizationId,
  children,
}: {
  workspaceId: string
  organizationId: string
  children: ReactNode
}) {
  return (
    <ResourceWorkspaceHost workspaceId={workspaceId} organizationId={organizationId}>
      <CredentialWorkspaceContext.Provider value={workspaceId}>
        {children}
      </CredentialWorkspaceContext.Provider>
    </ResourceWorkspaceHost>
  )
}
