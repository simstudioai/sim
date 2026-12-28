'use client'

import { useState } from 'react'
import { Badge, Chip, ChipCopyInput, ChipDropdown, EmptyLine, Switch, toast } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { SEAT_CLASS_OPTIONS } from '@/components/permissions'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type {
  ScimActivityEntry,
  ScimConnectionSettingsInput,
  ScimConnectionView,
} from '@/lib/api/contracts/organization-scim'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { countLabel } from '@/lib/core/utils/count-label'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { KeyRevealModal, KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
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
import { useOrganizationDomains } from '@/ee/sso/hooks/domains'
import { useScimConnection } from '@/hooks/queries/scim'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

interface ScimSectionProps {
  organizationId: string
  active: boolean
}

/** {@link formatRelativeTime}, or `never` for a time that hasn't happened. */
function formatRelative(iso: string | null): string {
  return iso ? formatRelativeTime(iso) : 'never'
}

interface ActivityListProps {
  organizationId: string
  active: boolean
}

function ActivityList({ organizationId, active }: ActivityListProps) {
  const activity = useScimActivity(organizationId, active)
  const { isLoading, error } = activity
  const entries = readableData(activity)
  if (isLoading) return null

  return (
    <>
      {error && <QueryLoadError query={activity} fallback="Couldn't load directory activity" />}
      {entries && (
        <SettingsSection label='Recent requests'>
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
        </SettingsSection>
      )}
    </>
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
  const atTokenLimit = connection.credentials.length >= 2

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
      toastError("Couldn't update setting", error)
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
      toastError("Couldn't issue token", error)
    }
  }

  async function handleRevoke(credentialId: string) {
    try {
      await revokeCredential.mutateAsync({ organizationId, credentialId })
      toast.success('Token revoked')
    } catch (error) {
      toastError("Couldn't revoke token", error)
    }
  }

  async function handleReconcile() {
    try {
      const report = await reconcile.mutateAsync(organizationId)
      const corrections = report.grantsAdded + report.grantsRemoved
      toast.success(
        corrections === 0
          ? `Checked ${countLabel(report.reconciledUsers, 'member')}`
          : `Checked ${countLabel(report.reconciledUsers, 'member')} and corrected ${countLabel(corrections, 'grant')}`
      )
    } catch (error) {
      toastError("Couldn't reconcile", error)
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
          description={`${countLabel(connection.userCount, 'provisioned member')} · ${countLabel(connection.groupCount, 'group')} · Last request ${formatRelative(connection.lastRequestAt)} · Last reconciled ${formatRelative(connection.reconciledAt)}`}
        >
          <Chip onClick={handleReconcile} disabled={reconcile.isPending}>
            {reconcile.isPending ? 'Reconciling…' : 'Reconcile now'}
          </Chip>
        </SettingsRow>
      </SettingsSection>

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
              disabled={issueCredential.isPending || atTokenLimit}
              disabledReason={
                atTokenLimit
                  ? 'Revoke a token first: up to two stay active for rotation'
                  : undefined
              }
            >
              {issueCredential.isPending ? 'Issuing…' : 'Issue token'}
            </Chip>
          </>
        }
      />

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

      <ActivityList organizationId={organizationId} active={active} />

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
export function ScimSection({ organizationId, active }: ScimSectionProps) {
  const { features } = useDeploymentShape()
  /** The deployment flag also allows activation to wait until older app instances are drained. */
  const available = features.scim
  const scim = useScimConnection(organizationId, available && active)
  const { isLoading, error } = scim
  const data = readableData(scim)
  const configure = useConfigureScimConnection()
  const navigationBlocked = useSettingsDirtyStore((state) => state.navigationBlocked)
  const domainsQuery = useOrganizationDomains(organizationId, { enabled: available && active })
  const domains = readableData(domainsQuery)?.domains
  const hasNoVerifiedDomain =
    domains !== undefined && !domains.some((domain) => domain.status === 'verified')

  if (!available || isLoading) return null

  const errorState = error && (
    <QueryLoadError query={scim} fallback="Couldn't load directory provisioning settings" />
  )

  if (!data) return errorState

  const connection = data.connection
  const enabled = connection?.status === 'active'

  async function updateEnabled(next: boolean) {
    try {
      await configure.mutateAsync({ organizationId, status: next ? 'active' : 'disabled' })
      toast.success(next ? 'Directory provisioning enabled' : 'Directory provisioning disabled')
    } catch (error) {
      toastError("Couldn't update directory provisioning", error)
    }
  }

  return (
    <div className='flex flex-col gap-6'>
      {errorState}
      <SettingsSection label='Directory provisioning'>
        <SettingsRow
          label='Enable directory provisioning'
          htmlFor='scim-enabled'
          description={
            !enabled && hasNoVerifiedDomain
              ? 'Verify an email domain on the Domains tab first'
              : undefined
          }
        >
          <Switch
            id='scim-enabled'
            checked={enabled}
            onCheckedChange={(checked) => {
              void updateEnabled(checked)
            }}
            disabled={configure.isPending || navigationBlocked}
          />
        </SettingsRow>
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
