'use client'

import type { ReactNode } from 'react'
import {
  ChipCombobox,
  ChipDropdown,
  ChipLink,
  ChipModalField,
  ChipSwitch,
  type ComboboxOption,
  Tooltip,
} from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import type { ConnectorAccessMode } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { supportsConnectorAccessMode } from '@/lib/knowledge/connectors/access-modes'
import { slackSearchSetupHref } from '@/lib/knowledge/connectors/search-setup-navigation'
import { useResourceLinkProps } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { connectorMemberProvider } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access'
import { isConnectorCredentialTypeAllowed } from '@/connectors/auth'
import type { ConnectorMeta } from '@/connectors/types'
import { useSourceAccounts } from '@/hooks/queries/source-accounts'

export interface ConnectorAccessSelection {
  accessMode: ConnectorAccessMode
}

interface ConnectorContentCredentialFieldProps {
  credentialId: string | null
  onChange: (credentialId: string | null) => void
  options: ComboboxOption[]
  isLoading: boolean
  disabled?: boolean
}

/** A dedicated source account supplies content; member accounts supply visibility only. */
export function ConnectorContentCredentialField({
  credentialId,
  onChange,
  options,
  isLoading,
  disabled,
}: ConnectorContentCredentialFieldProps) {
  return (
    <ChipModalField type='custom' title='Sync documents with'>
      <ChipCombobox
        value={credentialId ?? '__connected_members__'}
        options={[{ value: '__connected_members__', label: 'Connected members' }, ...options]}
        onChange={(value) => onChange(value === '__connected_members__' ? null : value)}
        isLoading={isLoading}
        disabled={disabled}
        placeholder='Select account'
      />
    </ChipModalField>
  )
}

interface ConnectorAccessFieldProps {
  workspaceId?: string
  scope?: ResourceScope
  connectorConfig: ConnectorMeta
  value: ConnectorAccessSelection
  onChange: (value: ConnectorAccessSelection) => void
  /** Only an admin may move a connector out of workspace mode. */
  canAdmin: boolean
  disabled?: boolean
  /** Existing Search sources retain the sync method chosen during setup. */
  lockAccessMode?: boolean
  isAvailabilityReady?: boolean
  /** Whether member accounts may be chosen; an existing selection remains visible for recovery. */
  allowMembers?: boolean
  /** Whether administrator access may be chosen; it needs a connector that mirrors source permissions. */
  allowAdmin?: boolean
  allowWorkspace?: boolean
  /** Rendered under the selection, for a caller that applies the change with its own control. */
  footer?: ReactNode
  searchSetupSource?: 'slack'
  slackSetupOnly?: boolean
  onSetupNavigate?: () => void
}

/** Chooses how a source connects while preserving its document permissions. */
export function ConnectorAccessField({
  workspaceId,
  scope: explicitScope,
  connectorConfig,
  value,
  onChange,
  canAdmin,
  disabled = false,
  lockAccessMode = false,
  isAvailabilityReady = true,
  allowMembers = true,
  allowAdmin = false,
  allowWorkspace = true,
  footer,
  searchSetupSource,
  slackSetupOnly = false,
  onSetupNavigate,
}: ConnectorAccessFieldProps) {
  const scope = explicitScope ?? resourceScopeFromOwner({ workspaceId })
  /**
   * Member access needs a supported sign-in provider. Source permissions may
   * also be available for providers authenticated with an API key.
   */
  const provider = connectorMemberProvider(connectorConfig)
  const membersSupported = provider !== null
  const accountsQuery = useSourceAccounts(
    canAdmin && provider && value.accessMode === 'members' ? scope : undefined
  )
  const accountsData = readableData(accountsQuery)
  const accounts = accountsData?.credentialGroup
  const showSlackSetup =
    canAdmin && value.accessMode === 'members' && connectorConfig.id === 'slack'
  const configured =
    accounts?.status === 'active' &&
    accounts.options.some(
      (option) =>
        option.provider === provider &&
        option.status === 'active' &&
        option.configurationStatus === 'ready'
    )
  const adminSupported = Boolean(connectorConfig.mirrorsSourceAcls)
  if (!membersSupported && !adminSupported && value.accessMode === 'workspace') return null

  const modes: { mode: ConnectorAccessMode; label: string; allowed: boolean }[] = [
    { mode: 'workspace', label: 'Workspace', allowed: allowWorkspace },
    { mode: 'members', label: 'Member accounts', allowed: membersSupported && allowMembers },
    {
      mode: 'admin',
      label:
        !lockAccessMode && isConnectorCredentialTypeAllowed(connectorConfig.auth, 'admin', 'oauth')
          ? 'Admin or service account'
          : 'Service account',
      allowed: adminSupported && allowAdmin,
    },
  ]
  for (const entry of modes)
    entry.allowed &&= supportsConnectorAccessMode(connectorConfig, entry.mode)
  if (
    connectorConfig.supportedAccessModes?.filter((mode) => allowWorkspace || mode !== 'workspace')
      .length === 1 &&
    modes.some((entry) => entry.mode === value.accessMode && entry.allowed)
  )
    return canAdmin && footer ? <div className='px-2'>{footer}</div> : null
  /** Keep a retired current method visible so an admin can select an available replacement. */
  const visibleModes = modes.filter((entry) => entry.allowed || entry.mode === value.accessMode)
  const currentMode = modes.find((entry) => entry.mode === value.accessMode)
  const showModeSelector =
    canAdmin && visibleModes.some((entry) => entry.allowed && entry.mode !== value.accessMode)

  if (!canAdmin && value.accessMode === 'workspace') return null

  return (
    <ChipModalField
      type='custom'
      title={slackSetupOnly ? 'Slack app' : allowWorkspace ? 'Connection method' : 'Sync using'}
      error={
        canAdmin && !showSlackSetup && accountsQuery.error
          ? getUserFacingErrorMessage(accountsQuery.error, "Couldn't load accounts")
          : undefined
      }
      hint={
        canAdmin && isAvailabilityReady && !currentMode?.allowed
          ? `This connection method is not available in this ${scope.kind}`
          : value.accessMode === 'workspace'
            ? 'Everyone in this workspace can search these documents'
            : undefined
      }
    >
      {(aria) => (
        <div className='flex flex-col gap-2'>
          {slackSetupOnly ? null : lockAccessMode ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild tabIndex={0}>
                <span className='inline-flex w-fit cursor-not-allowed'>
                  <ChipDropdown
                    aria-label={`Sync using: ${currentMode?.label ?? 'Unavailable'}`}
                    value={value.accessMode}
                    options={visibleModes.map(({ mode, label }) => ({ value: mode, label }))}
                    disabled
                    className='pointer-events-none w-fit'
                  />
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content>Add a new connection to change the sync method</Tooltip.Content>
            </Tooltip.Root>
          ) : showModeSelector ? (
            <ChipSwitch
              {...aria}
              value={value.accessMode}
              disabled={disabled}
              onChange={(accessMode) => onChange({ accessMode })}
              options={visibleModes.map((entry) => ({
                value: entry.mode,
                label: entry.label,
                disabled: !entry.allowed,
              }))}
            />
          ) : (
            <p className='text-sm text-[var(--text-primary)]'>
              {modes.find((entry) => entry.mode === value.accessMode)?.label}
            </p>
          )}

          {showSlackSetup && accountsQuery.isError && (
            <QueryLoadError query={accountsQuery} fallback="Couldn't check Slack setup" />
          )}
          {showSlackSetup && accountsData && !configured && (
            <SlackMemberSetup
              scope={scope}
              searchSetupSource={searchSetupSource}
              onNavigate={onSetupNavigate}
            />
          )}

          {canAdmin && footer}
        </div>
      )}
    </ChipModalField>
  )
}

interface SlackMemberSetupProps {
  workspaceId?: string
  scope?: ResourceScope
  searchSetupSource?: 'slack' | 'search'
  onNavigate?: () => void
}

/** Uses the existing app and credential-group setup to collect Slack user authorization. */
function SlackMemberSetup({
  workspaceId,
  scope: explicitScope,
  searchSetupSource,
  onNavigate,
}: SlackMemberSetupProps) {
  const scope = explicitScope ?? resourceScopeFromOwner({ workspaceId })
  const href =
    scope.kind === 'organization'
      ? slackSearchSetupHref(scope.organizationId, searchSetupSource ?? 'search')
      : `/workspace/${scope.workspaceId}/settings/credential-groups`
  const linkProps = useResourceLinkProps({ href, onClick: onNavigate })
  return <ChipLink {...linkProps}>Set up Slack</ChipLink>
}
