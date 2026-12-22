'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Chip,
  ChipConfirmModal,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  toast,
} from '@sim/emcn'
import { KeySquare } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type { GenericSecretSource } from '@/lib/api/contracts/organization-secrets'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { SecretSourceMode } from '@/lib/organization-secrets/validation'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  useConfigureOrganizationSecretSource,
  useRemoveOrganizationSecretSource,
} from '@/hooks/queries/organization-secrets'

export const GENERIC_SECRETS_SOURCE_TYPE = 'generic-secrets'
export const GENERIC_SECRETS_META = { name: 'Generic Secrets', icon: KeySquare }

interface GenericSecretSourceIconProps {
  /** `sm` is the 16px mark a list row leads with; `lg` the 36px tile. */
  size?: 'sm' | 'lg'
}

/** Generic secrets belong to the organization rather than an external provider. */
export function GenericSecretSourceIcon({ size = 'lg' }: GenericSecretSourceIconProps) {
  const { organization } = useOrganizationContext()
  return (
    <IdentityTile
      size={size}
      initial={(organization.name.trim()[0] || 'O').toUpperCase()}
      logoUrl={organization.logo}
      alt={organization.name}
    />
  )
}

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
  const close = () => {
    if (!update.isPending) onClose()
  }
  return (
    <ChipModal
      open
      dismissDisabled={update.isPending}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      srTitle='Generic Secrets'
    >
      <ChipModalHeader onClose={close}>Generic Secrets</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title='Mode'>
          <ChipSwitch
            aria-label='Mode'
            value={mode}
            onChange={setMode}
            disabled={update.isPending}
            options={[
              { value: 'organization', label: 'Organization' },
              { value: 'member', label: 'Member' },
            ]}
          />
        </ChipModalField>
        <ChipModalError>{update.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        primaryAction={{
          label: update.isPending ? 'Saving' : source ? 'Save' : 'Add source',
          disabled: update.isPending,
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
      />
    </ChipModal>
  )
}

interface GenericSecretSourceRowProps {
  organizationId: string
  source: GenericSecretSource
  admin?: boolean
  /** Puts the admin actions in one `...` menu, for a list whose other rows do the same. */
  actionsInMenu?: boolean
}

export function GenericSecretSourceRow({
  organizationId,
  source,
  admin = false,
  actionsInMenu = false,
}: GenericSecretSourceRowProps) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const remove = useRemoveOrganizationSecretSource(organizationId)
  const routes = organizationRoutes(organizationId)
  return (
    <>
      <ActivityRow
        readOnly
        density='comfortable'
        leading={<GenericSecretSourceIcon size='sm' />}
        title='Generic Secrets'
        detail={source.mode === 'organization' ? 'Organization' : 'Member'}
        textMetadata={!admin && source.mode === 'organization' ? 'Organization managed' : undefined}
        actions={
          admin && actionsInMenu ? (
            <RowActionsMenu
              label='Generic Secrets source actions'
              actions={[
                { label: 'Remove source', destructive: true, onSelect: () => setRemoving(true) },
                { label: 'Configure', onSelect: () => setEditing(true) },
                ...(source.mode === 'organization'
                  ? [{ label: 'Secrets', onSelect: () => router.push(routes.organizationSecrets) }]
                  : []),
              ]}
            />
          ) : admin ? (
            <>
              <Chip className={DESTRUCTIVE_HOVER_CLASS} onClick={() => setRemoving(true)}>
                Remove source
              </Chip>
              <Chip onClick={() => setEditing(true)}>Configure</Chip>
              {source.mode === 'organization' && (
                <ChipLink href={routes.organizationSecrets}>Secrets</ChipLink>
              )}
            </>
          ) : source.mode === 'member' ? (
            <ChipLink href={routes.memberSecrets}>Manage secrets</ChipLink>
          ) : undefined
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
        onOpenChange={(open) => {
          if (!remove.isPending) setRemoving(open)
        }}
        title='Remove Generic Secrets source?'
        text='This deletes its organization and member secrets.'
        confirm={{
          label: 'Remove source',
          variant: 'destructive',
          pending: remove.isPending,
          onClick: () =>
            remove.mutate(source.id, {
              onSuccess: () => setRemoving(false),
              onError: (error) => toast.error(error.message),
            }),
        }}
      />
    </>
  )
}
