'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, ChipModalField, ChipSwitch } from '@sim/emcn'
import { Lock } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { GenericSecretSource } from '@/lib/api/contracts/organization-secrets'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SecretSourceMode } from '@/lib/organization-secrets/validation'
import { SourceSetupModal } from '@/app/o/[organizationId]/settings/components/integrations/source-setup-modal'
import { deleteAction, openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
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
  if (admin) return mode === 'organization' ? 'Organization secrets' : 'Member secrets'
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
      error={
        update.error
          ? getUserFacingErrorMessage(update.error, "Couldn't save generic secrets. Try again")
          : undefined
      }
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
}

/** The source's row in organization settings: opens its mode, with Remove and Open secrets. */
export function GenericSecretSourceRow({ organizationId, source }: GenericSecretSourceRowProps) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const remove = useRemoveOrganizationSecretSource(organizationId)
  const routes = organizationRoutes(organizationId)
  return (
    <>
      <ActivityRow
        leading={<BrandIcon icon={GENERIC_SECRETS_META.icon} />}
        title={GENERIC_SECRETS_META.name}
        detail={genericSecretSourceDetail(source.mode, true)}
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
          pendingLabel: 'Removing…',
          variant: 'destructive',
          onClick: () => remove.mutateAsync(source.id),
        }}
      />
    </>
  )
}
