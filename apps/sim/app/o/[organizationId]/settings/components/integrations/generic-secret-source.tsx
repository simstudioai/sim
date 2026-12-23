'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, ChipModalField, ChipSwitch } from '@sim/emcn'
import { Lock } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import type { GenericSecretSource } from '@/lib/api/contracts/organization-secrets'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SecretSourceMode } from '@/lib/organization-secrets/validation'
import { SourceSetupModal } from '@/app/o/[organizationId]/settings/components/integrations/source-setup-modal'
import { deleteAction, openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { BrandIcon } from '@/blocks/brand-icon'
import {
  useConfigureOrganizationSecretSource,
  useRemoveOrganizationSecretSource,
} from '@/hooks/queries/organization-secrets'

export const GENERIC_SECRETS_SOURCE_TYPE = 'generic-secrets'

/**
 * Who holds the secrets, as a row's detail: admins see the mode they chose, members the same words
 * as the other rows on their Connect page.
 */
export function genericSecretSourceDetail(mode: SecretSourceMode, admin: boolean) {
  if (admin) return mode === 'organization' ? 'Organization' : 'Member'
  return mode === 'organization' ? 'Organization managed' : 'Personal'
}

/** Generic secrets belong to the organization rather than an external provider. */
export const GENERIC_SECRETS_META = { name: 'Generic secrets', icon: Lock }

interface GenericSecretSourceModalProps {
  organizationId: string
  source: GenericSecretSource | null
  onClose: () => void
}

export function GenericSecretSourceModal({
  organizationId,
  source,
  onClose,
}: GenericSecretSourceModalProps) {
  const [mode, setMode] = useState<SecretSourceMode>(source?.mode ?? 'organization')
  const update = useConfigureOrganizationSecretSource(organizationId)
  const router = useRouter()
  return (
    <SourceSetupModal
      title='Generic secrets'
      srTitle='Generic secrets'
      onClose={onClose}
      pending={update.isPending}
      error={update.error?.message}
      primaryAction={{
        label: update.isPending ? 'Saving…' : source ? 'Save' : 'Add source',
        onClick: () =>
          update.mutate(
            { sourceId: source?.id ?? null, mode },
            {
              onSuccess: () => {
                onClose()
                if (mode === 'organization')
                  router.push(organizationRoutes(organizationId).organizationSecrets)
              },
            }
          ),
      }}
    >
      <ChipModalField type='custom' title='Mode'>
        {(aria) => (
          <ChipSwitch
            {...aria}
            value={mode}
            onChange={setMode}
            disabled={update.isPending}
            options={[
              { value: 'organization', label: 'Organization' },
              { value: 'member', label: 'Member' },
            ]}
          />
        )}
      </ChipModalField>
    </SourceSetupModal>
  )
}

interface GenericSecretSourceRowProps {
  organizationId: string
  source: GenericSecretSource
  admin?: boolean
}

export function GenericSecretSourceRow({
  organizationId,
  source,
  admin = false,
}: GenericSecretSourceRowProps) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const remove = useRemoveOrganizationSecretSource(organizationId)
  const routes = organizationRoutes(organizationId)
  const shared = {
    leading: <BrandIcon icon={GENERIC_SECRETS_META.icon} />,
    title: GENERIC_SECRETS_META.name,
    detail: genericSecretSourceDetail(source.mode, admin),
  }
  return (
    <>
      {admin ? (
        <ActivityRow
          {...shared}
          onOpen={() => setEditing(true)}
          actions={
            <SettingsRowActions
              subject={GENERIC_SECRETS_META.name}
              actions={[
                deleteAction(() => setRemoving(true), { label: 'Remove' }),
                ...(source.mode === 'organization'
                  ? [openLinkAction(routes.organizationSecrets, 'Open secrets')]
                  : []),
              ]}
            />
          }
        />
      ) : source.mode === 'member' ? (
        <ActivityRow {...shared} href={routes.memberSecrets} />
      ) : (
        <ActivityRow readOnly {...shared} />
      )}
      {editing && (
        <GenericSecretSourceModal
          organizationId={organizationId}
          source={source}
          onClose={() => setEditing(false)}
        />
      )}
      <ChipConfirmModal
        open={removing}
        onOpenChange={setRemoving}
        title='Remove Generic secrets source'
        text='This deletes its organization and member secrets'
        confirm={{
          label: 'Remove source',
          variant: 'destructive',
          onClick: () => remove.mutateAsync(source.id),
        }}
      />
    </>
  )
}
