'use client'

import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { QueryLoadError } from '@/components/resource-states'
import { SecretsEditor } from '@/components/secrets/secrets-editor'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { LoadingStatus } from '@/components/ui/loading-status'
import { readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SecretSourceMode } from '@/lib/organization-secrets/validation'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  GENERIC_SECRETS_META,
  genericSecretSourceDetail,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { BrandIcon } from '@/blocks/brand-icon'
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
  const listHref =
    mode === 'organization'
      ? routes.settingsSection('integrations')
      : (backHref ?? routes.integrations)
  const data = readableData(secrets)
  const errorState = secrets.error && (
    <QueryLoadError query={secrets} fallback="Couldn't load secrets" />
  )
  if (!data)
    return mode === 'member' ? (
      <DetailsPage backHref={listHref}>
        {errorState || <LoadingStatus>Loading secrets…</LoadingStatus>}
      </DetailsPage>
    ) : (
      <SettingsPanel
        title='Generic secrets'
        back={{ onSelect: () => leaveToSettingsPage(router, listHref) }}
      >
        {errorState}
      </SettingsPanel>
    )
  return (
    <>
      {errorState}
      <SecretsEditor
        key={data.source.id}
        backHref={listHref}
        details={
          mode === 'member'
            ? {
                leading: <BrandIcon icon={GENERIC_SECRETS_META.icon} />,
                detail: genericSecretSourceDetail('member', false),
              }
            : undefined
        }
        sectionLabel={mode === 'organization' ? 'Organization' : 'Personal'}
        variables={data.variables}
        canCreate
        save={(changes) => save.mutateAsync({ ...changes, sourceId: data.source.id, mode })}
        isSaving={save.isPending}
      />
    </>
  )
}
