'use client'

import type { ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { GenericSecrets } from '@/app/(product)/_components/secrets-editor/generic-secrets'
import type {
  GuardBack,
  SecretsHeader,
} from '@/app/(product)/_components/secrets-editor/secret-rows'
import { WorkspaceSecrets } from '@/app/(product)/_components/secrets-editor/workspace-secrets'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { DetailHeader } from '@/app/(product)/_components/settings-parts/settings-parts'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { memberSecretMetadata } from '@/app/(product)/_lib/integrations/metadata.generated'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

/** Whose secrets the editor holds. */
type SecretsEditorScope =
  | { kind: 'organization' | 'member'; organizationId: string }
  | { kind: 'workspace'; workspaceId: string; onViewDetails: (credentialId: string) => void }

interface SecretsEditorProps {
  scope: SecretsEditorScope
  /**
   * The heading and way back of a page the editor fills on its own, such as a member's Integrations
   * entry, with its actions top right. Without one, an organization's secrets lead back to
   * Sources and a workspace's sit under its settings page header.
   */
  header?: SecretsHeader
}

const pageHeader: SecretsHeader = (_guardBack, actions) => <SettingsPageHeader actions={actions} />

/** An organization's, a member's, or a workspace's and the viewer's own secrets, edited in place. */
export function SecretsEditor({ scope, header }: SecretsEditorProps) {
  if (scope.kind === 'workspace')
    return (
      <WorkspaceSecrets
        workspaceId={scope.workspaceId}
        onViewDetails={scope.onViewDetails}
        header={header ?? pageHeader}
      />
    )
  return (
    <GenericSecrets
      organizationId={scope.organizationId}
      mode={scope.kind}
      header={
        header ??
        (scope.kind === 'organization'
          ? (guardBack, actions) => <SourcesHeader guardBack={guardBack} actions={actions} />
          : pageHeader)
      }
    />
  )
}

/** An administrator reads the organization's secrets as a section of Sources. */
function SourcesHeader({ guardBack, actions }: { guardBack: GuardBack; actions: ReactNode }) {
  const router = useRouter()
  const sources = surfaceHref(useSurfaceScope(), '/settings/integrations')
  return (
    <DetailHeader
      backLabel='Sources'
      onBack={() => guardBack(() => router.push(sources))}
      title={memberSecretMetadata.name}
    >
      {actions}
    </DetailHeader>
  )
}
