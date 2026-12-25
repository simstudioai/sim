'use client'

import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { SecretsEditor } from '@/components/secrets/secrets-editor'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SecretSourceMode } from '@/lib/organization-secrets/validation'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  useOrganizationSecrets,
  useSaveOrganizationSecrets,
} from '@/hooks/queries/organization-secrets'

interface OrganizationSecretsEditorProps {
  mode: SecretSourceMode
  backHref?: string
}

export function OrganizationSecretsEditor({ mode, backHref }: OrganizationSecretsEditorProps) {
  const { organization, viewer } = useOrganizationContext()
  const router = useRouter()
  const secrets = useOrganizationSecrets(organization.id, mode, mode === 'member' || viewer.isAdmin)
  const save = useSaveOrganizationSecrets(organization.id)
  const routes = organizationRoutes(organization.id)
  const back = {
    href:
      mode === 'organization'
        ? routes.settingsSection('integrations')
        : (backHref ?? routes.integrations),
  }
  const data = readableData(secrets)
  const errorState = secrets.error && (
    <QueryLoadError query={secrets} fallback="Couldn't load secrets" />
  )
  if (!data)
    return (
      <SettingsPanel title='Generic secrets' back={{ onSelect: () => router.push(back.href) }}>
        {errorState}
      </SettingsPanel>
    )
  return (
    <>
      {errorState}
      <SecretsEditor
        key={data.source.id}
        back={back}
        sectionLabel={mode === 'organization' ? 'Organization' : 'Personal'}
        variables={data.variables}
        canCreate
        save={(changes) => save.mutateAsync({ ...changes, sourceId: data.source.id, mode })}
        isSaving={save.isPending}
      />
    </>
  )
}
