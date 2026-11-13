'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import type { WorkspaceCredential } from '@/app/(product)/_lib/data/credentials'
import { toWorkspaceIntegrationCredential } from '@/app/(product)/_lib/data/integration-credentials-model'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { CredentialRemoval } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-detail/credential-removal'
import { WorkspaceCredentialPage } from '@/app/(product)/o/[organizationId]/integrations/_components/workspace-integration-details/workspace-app-credentials'

interface WorkspaceSecretPageProps {
  workspace: { id: string; name: string }
  credentialId: string
  /** The workspace's credentials; absent until they load. */
  credentials: readonly WorkspaceCredential[] | undefined
  /** The Credentials tab, which a secret that no longer exists links back to. */
  credentialsHref: string
  /** Deletes the secret and its value; settles with the deletion, so the confirm reports a failure. */
  onDelete: (credentialId: string) => Promise<unknown>
  /** Back to the Credentials tab once the secret is gone or the viewer gives up their access. */
  onLeft: () => void
}

/** A workspace secret's own page on the Credentials tab: its description, who can use it, Delete. */
export function WorkspaceSecretPage({
  workspace,
  credentialId,
  credentials,
  credentialsHref,
  onDelete,
  onLeft,
}: WorkspaceSecretPageProps) {
  const [deleting, setDeleting] = useState<IntegrationCredential | null>(null)
  if (!credentials) return null
  const listed = credentials.find(
    (credential) => credential.id === credentialId && credential.type === 'env_workspace'
  )
  const secret =
    listed &&
    toWorkspaceIntegrationCredential(listed, { appId: '', workspace, canReconnect: false })
  return (
    <>
      {secret ? (
        <WorkspaceCredentialPage
          key={secret.id}
          workspaceId={workspace.id}
          credential={secret}
          appName='Workspace secret'
          onDisconnect={() => setDeleting(secret)}
          onLeft={onLeft}
        />
      ) : (
        <EmptyState
          title='This secret no longer exists.'
          action={
            <Button width='full' href={credentialsHref}>
              View credentials
            </Button>
          }
        />
      )}
      <CredentialRemoval
        target={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={async (credential) => {
          await onDelete(credential.id)
          onLeft()
        }}
      />
    </>
  )
}
