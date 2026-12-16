'use client'

import type { ReactNode } from 'react'
import { Button } from '@sim/emcn/button'
import { SelectField } from '@sim/emcn/field'
import { DetailsField } from '@sim/emcn/field/details-field'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import styles from '@/app/(product)/_components/connector-access-field/connector-access-field.module.css'
import {
  type ConnectorAccessMode,
  type ConnectorMeta,
  type ResourceScope,
  useConnectorAccessField,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

const CONNECTED_MEMBERS = '__connected_members__'

/** A picker entry that starts a flow, such as connecting an account, instead of choosing a value. */
export interface CredentialPickerAction {
  value: string
  label: string
  onSelect: () => void
}

interface ContentCredentialFieldProps {
  credentialId: string | null
  onChange: (credentialId: string | null) => void
  options: readonly { value: string; label: string }[]
  /** Entries after the accounts, such as connecting another account or adding a service account. */
  actions?: readonly CredentialPickerAction[]
  disabled?: boolean
}

/** A dedicated source account supplies content; member accounts then supply visibility only. */
export function ContentCredentialField({
  credentialId,
  onChange,
  options,
  actions = [],
  disabled,
}: ContentCredentialFieldProps) {
  return (
    <SelectField
      label='Sync documents with'
      value={credentialId ?? CONNECTED_MEMBERS}
      onValueChange={(value) => {
        const action = actions.find((entry) => entry.value === value)
        if (action) action.onSelect()
        else onChange(value === CONNECTED_MEMBERS ? null : value)
      }}
      options={[
        { value: CONNECTED_MEMBERS, label: 'Connected members' },
        ...options,
        ...actions.map(({ value, label }) => ({ value, label })),
      ]}
      disabled={disabled}
    />
  )
}

interface ConnectorAccessFieldProps {
  scope: ResourceScope
  connectorConfig: ConnectorMeta
  accessMode: ConnectorAccessMode
  onChange: (accessMode: ConnectorAccessMode) => void
  /** Only an administrator may move a connector out of workspace mode. */
  canAdmin: boolean
  disabled?: boolean
  /** A Search source keeps the method its setup chose. */
  locked?: boolean
  availabilityReady?: boolean
  allowMembers: boolean
  allowAdmin: boolean
  allowWorkspace: boolean
  /** Beneath the choice, for a caller that applies a change with its own control. */
  footer?: ReactNode
  /** Saves the form before Set up Slack leaves the page. */
  onSetupNavigate?: () => void
  /** Only the Slack setup notice, for a new source whose method an earlier step chose. */
  setupNoticeOnly?: boolean
}

/**
 * How a source connects: the whole workspace, each member's own account, or an administrator or
 * service account that mirrors the source's permissions. Methods the source or its workspace or
 * organization does not offer stay out of the choice, though a retired current method stays
 * visible for recovery.
 */
export function ConnectorAccessField({
  scope,
  connectorConfig,
  accessMode,
  onChange,
  canAdmin,
  disabled = false,
  locked = false,
  availabilityReady = true,
  allowMembers,
  allowAdmin,
  allowWorkspace,
  footer,
  onSetupNavigate,
  setupNoticeOnly = false,
}: ConnectorAccessFieldProps) {
  const surface = useSurfaceScope()
  const field = useConnectorAccessField({
    scope,
    connectorConfig,
    value: { accessMode },
    canAdmin,
    lockAccessMode: locked,
    allowMembers,
    allowAdmin,
    allowWorkspace,
  })
  /** The organization's Slack app, where the credential group members connect through lives. */
  const slackSetupHref = surfaceHref(surface, '/settings/search-slack')
  const slackSetup = !field.showSlackSetup ? null : field.accountsQuery.isError ? (
    <FailureNotice
      message='Could not check Slack setup.'
      retrying={field.accountsQuery.isFetching}
      onRetry={() => void field.accountsQuery.refetch()}
    />
  ) : field.accountsQuery.isSuccess && !field.configured ? (
    <InlineNotice
      message='Members connect through your organization’s Slack app. Set it up first.'
      action={
        <Button variant='outline' size='sm' href={slackSetupHref} onClick={onSetupNavigate}>
          Set up Slack
        </Button>
      }
    />
  ) : null
  if (setupNoticeOnly) return slackSetup
  if (field.hidden) return null
  if (field.singleMode)
    return canAdmin && footer ? <div className={styles.footer}>{footer}</div> : null
  const label = allowWorkspace ? 'Connection method' : 'Sync using'
  const notice =
    canAdmin && availabilityReady && !field.currentMode?.allowed
      ? `This connection method is not available in this ${scope.kind}.`
      : accessMode === 'workspace'
        ? 'Everyone in this workspace can search these documents.'
        : undefined
  return (
    <DetailsField label={label}>
      <div className={styles.field}>
        {locked ? (
          <SelectField
            label={label}
            value={accessMode}
            options={field.visibleModes.map(({ mode, label: text }) => ({
              value: mode,
              label: text,
            }))}
            disabled
            disabledReason='Add a new connection to change the sync method.'
          />
        ) : field.showModeSelector ? (
          <ToggleGroup
            label={label}
            value={accessMode}
            holdOnReselect
            options={field.visibleModes.map((entry) => ({
              value: entry.mode,
              label: entry.label,
              disabled: disabled || !entry.allowed,
            }))}
            onSelect={(mode) => {
              const selection = field.modes.find((entry) => entry.mode === mode && entry.allowed)
              if (!disabled && selection) onChange(selection.mode)
            }}
          />
        ) : (
          <span data-type='T043'>
            {field.modes.find((entry) => entry.mode === accessMode)?.label}
          </span>
        )}
        {notice && (
          <span className={styles.hint} data-type='T052'>
            {notice}
          </span>
        )}
        {slackSetup}
        {canAdmin && footer}
      </div>
    </DetailsField>
  )
}
