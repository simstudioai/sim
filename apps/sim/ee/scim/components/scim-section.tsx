'use client'

import { type ReactNode, useState } from 'react'
import { Badge, Chip, ChipCopyInput, ChipDropdown, EmptyLine, Switch, toast } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { SEAT_CLASS_OPTIONS } from '@/components/permissions'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type {
  ScimActivityEntry,
  ScimConnectionSettingsInput,
  ScimConnectionView,
} from '@/lib/api/contracts/organization-scim'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { KeyRevealModal, KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { GroupMappings } from '@/ee/scim/components/group-mappings'
import {
  CREDENTIAL_EXPIRY_OPTIONS,
  type CredentialExpiry,
  SETTING_TOGGLES,
} from '@/ee/scim/components/options'
import {
  useConfigureScimConnection,
  useIssueScimCredential,
  useReconcileScimConnection,
  useRevokeScimCredential,
  useScimActivity,
} from '@/ee/scim/hooks/scim'
import { useScimConnection } from '@/hooks/queries/scim'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

interface ScimSectionProps {
  organizationId: string
  active: boolean
  onOpenDomains: () => void
}

/** {@link formatRelativeTime}, or `never` for a time that hasn't happened. */
function formatRelative(iso: string | null): string {
  return iso ? formatRelativeTime(iso) : 'never'
}

interface ActivityListProps {
  organizationId: string
  active: boolean
  /** List-wide buttons on the list's title line. */
  actions: ReactNode
}

function ActivityList({ organizationId, active, actions }: ActivityListProps) {
  const activity = useScimActivity(organizationId, active)
  const { isLoading, error, isFetching, refetch } = activity
  const entries = isBlockingQueryError(activity) ? undefined : activity.data
  if (isLoading) return null

  return (
    <SettingsSection label='Recent requests' action={actions}>
      {error && (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load directory activity"
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {entries && (
        <ActivityLog
          entries={entries.map((entry: ScimActivityEntry) => {
            const failed = entry.status >= 400
            return {
              id: entry.id,
              timestamp: formatRelative(entry.createdAt),
              event: <Badge variant={failed ? 'red' : 'gray'}>{entry.status}</Badge>,
              description: `${entry.method} ${entry.path}`,
              details:
                failed && entry.detail
                  ? `${entry.scimType ? `${entry.scimType}: ` : ''}${entry.detail}`
                  : undefined,
            }
          })}
          emptyState={<EmptyLine>No requests yet</EmptyLine>}
        />
      )}
    </SettingsSection>
  )
}

interface ConnectionDetailsProps {
  organizationId: string
  active: boolean
  connection: ScimConnectionView
}

function ConnectionDetails({ organizationId, connection, active }: ConnectionDetailsProps) {
  const { instanceOrganization } = useDeploymentShape()
  const configure = useConfigureScimConnection()
  const issueCredential = useIssueScimCredential()
  const revokeCredential = useRevokeScimCredential()
  const reconcile = useReconcileScimConnection()

  const [issuedSecret, setIssuedSecret] = useState<string | null>(null)
  const [credentialExpiry, setCredentialExpiry] = useState<CredentialExpiry>('never')
  useSettingsUnsavedGuard({
    isDirty: credentialExpiry !== 'never' || issuedSecret !== null,
    navigationBlocked: issueCredential.isPending,
    onDiscard: () => {
      setCredentialExpiry('never')
      setIssuedSecret(null)
    },
  })

  /** Only the changed key is sent; the server merges it, so a concurrent edit elsewhere is not reverted. */
  async function handleChangeSetting(settings: ScimConnectionSettingsInput) {
    try {
      await configure.mutateAsync({ organizationId, settings })
    } catch (error) {
      toast.error("Couldn't update setting", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  async function handleIssue() {
    if (issueCredential.isPending) return
    try {
      const result = await issueCredential.mutateAsync({
        organizationId,
        ...(credentialExpiry === 'never' ? {} : { expiresInDays: Number(credentialExpiry) }),
      })
      setIssuedSecret(result.secret)
      setCredentialExpiry('never')
    } catch (error) {
      toast.error("Couldn't issue token", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  async function handleRevoke(credentialId: string) {
    try {
      await revokeCredential.mutateAsync({ organizationId, credentialId })
      toast.success('Token revoked')
    } catch (error) {
      toast.error("Couldn't revoke token", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  async function handleReconcile() {
    try {
      const report = await reconcile.mutateAsync(organizationId)
      const corrections = report.grantsAdded + report.grantsRemoved
      toast.success(
        corrections === 0
          ? `Checked ${report.reconciledUsers} members`
          : `Checked ${report.reconciledUsers} members and corrected ${corrections} grant${corrections === 1 ? '' : 's'}`
      )
    } catch (error) {
      toast.error("Couldn't reconcile", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  return (
    <>
      <SettingsSection label='Connection'>
        <SettingsField
          label='Base URL'
          htmlFor='scim-base-url'
          hint='Paste this as the SCIM URL in your identity provider'
        >
          <ChipCopyInput id='scim-base-url' value={connection.baseUrl} copyLabel='Copy base URL' />
        </SettingsField>

        <SettingsRow
          label='Status'
          description={`${connection.userCount} provisioned member${connection.userCount === 1 ? '' : 's'} · ${connection.groupCount} group${connection.groupCount === 1 ? '' : 's'} · Last request ${formatRelative(connection.lastRequestAt)} · Last reconciled ${formatRelative(connection.reconciledAt)}`}
        />
      </SettingsSection>

      <div className='flex flex-col gap-3'>
        <KeysList
          title='Access tokens'
          noun='token'
          empty='No tokens yet'
          revokeConsequence='Your identity provider can no longer sync with it. If you are rotating, issue a new token first.'
          keys={connection.credentials.map((credential) => ({
            id: credential.id,
            name: `${credential.tokenPrefix}…`,
            createdAt: credential.createdAt,
            lastUsed: credential.lastUsedAt,
            expiresAt: credential.expiresAt,
          }))}
          onRevoke={(credential) => handleRevoke(credential.id)}
          actions={
            <>
              <ChipDropdown
                disabled={issueCredential.isPending}
                aria-label='Token expiry'
                align='start'
                value={credentialExpiry}
                onChange={setCredentialExpiry}
                options={[...CREDENTIAL_EXPIRY_OPTIONS]}
                matchTriggerWidth={false}
              />
              <Chip
                onClick={handleIssue}
                disabled={issueCredential.isPending || connection.credentials.length >= 2}
              >
                {issueCredential.isPending ? 'Issuing…' : 'Issue token'}
              </Chip>
            </>
          }
        />
        <p className='text-caption text-[var(--text-muted)]'>
          Keep up to two active tokens for rotation
        </p>
      </div>

      <SettingsSection label='Provisioning rules'>
        {SETTING_TOGGLES.map((toggle) => (
          <SettingsRow
            key={toggle.key}
            label={toggle.label}
            htmlFor={`scim-${toggle.key}`}
            description={toggle.description}
          >
            <Switch
              id={`scim-${toggle.key}`}
              checked={connection.settings[toggle.key] ?? false}
              onCheckedChange={(checked) => void handleChangeSetting({ [toggle.key]: checked })}
              disabled={configure.isPending}
            />
          </SettingsRow>
        ))}
        {!instanceOrganization && (
          <SettingsRow
            label='Access for new members'
            description='Search-only members have Sim Search and use no seat'
          >
            <div className='w-45'>
              <ChipDropdown
                aria-label='Access for new directory members'
                align='start'
                value={connection.settings.defaultSeatClass ?? 'platform'}
                onChange={(next: string) =>
                  void handleChangeSetting({
                    defaultSeatClass: next as (typeof SEAT_CLASS_OPTIONS)[number]['value'],
                  })
                }
                options={[...SEAT_CLASS_OPTIONS]}
                disabled={configure.isPending}
                fullWidth
              />
            </div>
          </SettingsRow>
        )}
      </SettingsSection>

      <GroupMappings organizationId={organizationId} active={active} />

      <ActivityList
        organizationId={organizationId}
        active={active}
        actions={
          <Chip onClick={handleReconcile} disabled={reconcile.isPending}>
            {reconcile.isPending ? 'Reconciling…' : 'Reconcile now'}
          </Chip>
        }
      />

      <KeyRevealModal
        noun='Token'
        secret={active ? issuedSecret : null}
        onClose={() => setIssuedSecret(null)}
      />
    </>
  )
}

/**
 * Manages the SCIM connection in the Provisioning tab of organization sign-in settings.
 */
export function ScimSection({ organizationId, onOpenDomains, active }: ScimSectionProps) {
  const { features } = useDeploymentShape()
  /** The deployment flag also allows activation to wait until older app instances are drained. */
  const available = features.scim
  const scim = useScimConnection(organizationId, available && active)
  const { isLoading, error, isFetching, refetch } = scim
  const data = isBlockingQueryError(scim) ? undefined : scim.data
  const configure = useConfigureScimConnection()
  const navigationBlocked = useSettingsDirtyStore((state) => state.navigationBlocked)

  if (!available || isLoading) return null

  const errorState = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load directory provisioning settings"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  if (!data) return errorState

  const connection = data.connection
  const enabled = connection?.status === 'active'

  async function updateEnabled(next: boolean) {
    try {
      await configure.mutateAsync({ organizationId, status: next ? 'active' : 'disabled' })
      toast.success(next ? 'Directory provisioning enabled' : 'Directory provisioning disabled')
    } catch (error) {
      toast.error("Couldn't update directory provisioning", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  return (
    <div className='flex flex-col gap-6'>
      {errorState}
      <SettingsSection label='Directory provisioning'>
        <SettingsRow label='Enable directory provisioning' htmlFor='scim-enabled'>
          <Switch
            id='scim-enabled'
            checked={enabled}
            onCheckedChange={(checked) => {
              void updateEnabled(checked)
            }}
            disabled={configure.isPending || navigationBlocked}
          />
        </SettingsRow>
        {!enabled && (
          <SettingsRow
            label='Domain'
            description='Verify an email domain, then enable provisioning to connect your directory'
          >
            <Chip variant='border-shadow' onClick={onOpenDomains}>
              Manage domains
            </Chip>
          </SettingsRow>
        )}
      </SettingsSection>
      {connection && (
        <div hidden={!enabled} className='flex flex-col gap-6'>
          <ConnectionDetails
            organizationId={organizationId}
            connection={connection}
            active={active && enabled}
          />
        </div>
      )}
    </div>
  )
}
