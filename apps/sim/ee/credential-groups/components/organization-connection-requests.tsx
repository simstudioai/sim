'use client'

import { useId, useState } from 'react'
import {
  Badge,
  Chip,
  ChipDropdown,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Switch,
  toast,
} from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, isApiClientError, readableData } from '@/lib/api/client/errors'
import type { OrganizationConnectionRequestPolicyState } from '@/lib/api/contracts/organization-accounts'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT,
  CONNECTION_REQUEST_DAILY_LIMIT_MAX,
  connectionRequestPolicySchema,
  FREE_MAIL_DOMAINS,
  normalizeConnectionRequestList,
  storedConnectionRequestPolicySchema,
} from '@/lib/credential-groups/connection-request-policy'
import {
  useOrganizationConnectionRequestPolicy,
  useUpdateOrganizationConnectionRequestPolicy,
} from '@/hooks/queries/organization-accounts'
import { BUSY_DISABLED_REASON } from '@/components/settings/settings-header'

type Policy = NonNullable<OrganizationConnectionRequestPolicyState['policy']>
const ALL_WORKSPACES = 'all'
const ALL_WORKSPACES_LABEL = 'All allowed workspaces'
const SECTION_LABEL = 'Workflow connection requests'
const TOGGLE_LABEL = 'Allow workflow requests'
const WORKSPACES_TRIGGER_ID = 'connection-request-workspaces-trigger'
const INTEGRATIONS_TRIGGER_ID = 'connection-request-integrations-trigger'

/** Whether the policy could be turned on as it stands, or still needs the admin to fill it in. */
const canEnable = (policy: Policy) =>
  connectionRequestPolicySchema.safeParse({ ...policy, enabled: true }).success

function summarize(policy: Policy): string {
  return [
    policy.workspaces.mode === 'all'
      ? ALL_WORKSPACES_LABEL
      : countLabel(policy.workspaces.workspaceIds.length, 'workspace'),
    policy.emailDomains.join(', '),
    countLabel(policy.providers.length, 'integration'),
    `${policy.dailyLimit} a day`,
    policy.sendEmail ? 'Email on' : 'Email off',
  ].join(' · ')
}

interface OrganizationConnectionRequestsProps {
  organizationId: string
}

/** Off until an admin saves a policy; the switch then pauses or resumes it without losing it. */
export function OrganizationConnectionRequests({
  organizationId,
}: OrganizationConnectionRequestsProps) {
  const state = useOrganizationConnectionRequestPolicy(organizationId)
  const update = useUpdateOrganizationConnectionRequestPolicy()
  /** The open editor and whether its Save leaves requests on, or null when it is closed. */
  const [editor, setEditor] = useState<{ enabled: boolean } | null>(null)
  const toggleId = useId()

  const data = readableData(state)

  const errorState = state.error && (
    <QueryLoadError query={state} fallback="Couldn't load connection requests" />
  )
  if (!data) return errorState
  const { policy, revision, inEffect } = data

  const openEditor = (enabled: boolean) => {
    update.reset()
    setEditor({ enabled })
  }
  const editing = editor !== null

  const save = async (next: Policy) => {
    try {
      await update.mutateAsync({ organizationId, revision, policy: next })
      setEditor(null)
      toast.success('Connection requests updated')
    } catch (error) {
      if (editing && isApiClientError(error) && error.status === 409) {
        setEditor(null)
        update.reset()
        toast.error("Couldn't update connection requests", {
          description: 'Someone else changed them. Reopen to review',
        })
        return
      }
      // The open modal shows other errors itself; only the header switch needs a toast.
      if (!editing) toastError("Couldn't update connection requests", error)
    }
  }

  return (
    <SettingsSection label={SECTION_LABEL}>
      {errorState}
      <SettingsRow
        label={TOGGLE_LABEL}
        htmlFor={toggleId}
        description={
          policy
            ? policy.enabled && !inEffect
              ? `${summarize(policy)} · No selected workspace has access to any of these integrations`
              : summarize(policy)
            : undefined
        }
        accessory={
          policy?.enabled && !inEffect ? (
            <Badge variant='amber' dot>
              Not in effect
            </Badge>
          ) : undefined
        }
      >
        {policy && (
          <Chip
            variant='border-shadow'
            disabled={update.isPending}
            disabledReason={BUSY_DISABLED_REASON}
            onClick={() => openEditor(policy.enabled)}
          >
            Edit
          </Chip>
        )}
        <Switch
          id={toggleId}
          checked={policy?.enabled ?? false}
          disabled={update.isPending}
          onCheckedChange={(checked) => {
            if (!checked) {
              if (policy) void save({ ...policy, enabled: false })
            } else if (policy && canEnable(policy)) void save({ ...policy, enabled: true })
            else openEditor(true)
          }}
        />
      </SettingsRow>
      {editor && (
        <ConnectionRequestPolicyModal
          state={data}
          enabled={editor.enabled}
          disabled={update.isPending}
          error={
            update.error
              ? getUserFacingErrorMessage(update.error, "Couldn't save request policy")
              : undefined
          }
          onClose={() => setEditor(null)}
          onSave={(next) => void save(next)}
        />
      )}
    </SettingsSection>
  )
}

interface ConnectionRequestPolicyModalProps {
  state: OrganizationConnectionRequestPolicyState
  /** Whether Save leaves requests on: the stored value from Edit, on when the switch opened it. */
  enabled: boolean
  disabled: boolean
  error?: string
  onClose: () => void
  onSave: (policy: Policy) => void
}

function ConnectionRequestPolicyModal({
  state,
  enabled,
  disabled,
  error,
  onClose,
  onSave,
}: ConnectionRequestPolicyModalProps) {
  const initial = state.policy
  const [workspaces, setWorkspaces] = useState<Policy['workspaces']>(
    initial?.workspaces ?? { mode: 'all' }
  )
  const [domains, setDomains] = useState(initial?.emailDomains.join(', ') ?? '')
  const [providers, setProviders] = useState<string[]>(initial?.providers ?? [])
  const [dailyLimit, setDailyLimit] = useState(
    String(initial?.dailyLimit ?? CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT)
  )
  const [sendEmail, setSendEmail] = useState(initial?.sendEmail ?? true)

  const enteredDomains = domains.split(',').map((domain) => domain.trim().replace(/^@/, ''))
  const emailDomains = normalizeConnectionRequestList(enteredDomains)
  const domainsError =
    storedConnectionRequestPolicySchema.shape.emailDomains.safeParse(enteredDomains).error
      ?.issues[0]?.message
  const freeMailDomains = emailDomains.filter((domain) => FREE_MAIL_DOMAINS.has(domain))
  const limit = Number(dailyLimit)
  const limitValid =
    Number.isInteger(limit) && limit >= 1 && limit <= CONNECTION_REQUEST_DAILY_LIMIT_MAX
  const draft: Policy = {
    enabled,
    workspaces,
    emailDomains,
    providers,
    dailyLimit: limit,
    sendEmail,
  }
  // Held to the rules of an enabled policy either way, so a saved draft can be turned on.
  const invalidReason = limitValid
    ? connectionRequestPolicySchema.safeParse({ ...draft, enabled: true }).error?.issues[0]?.message
    : 'Enter a valid daily limit'

  return (
    <ChipModal
      open
      size='sm'
      srTitle={SECTION_LABEL}
      dismissDisabled={disabled}
      onOpenChange={(open) => !open && !disabled && onClose()}
    >
      <ChipModalHeader onClose={onClose} closeDisabled={disabled}>
        {SECTION_LABEL}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title='Workspaces' required submitOnEnter={false}>
          {(aria) => (
            <ChipDropdown
              multiple
              options={[
                { value: ALL_WORKSPACES, label: ALL_WORKSPACES_LABEL },
                ...state.workspaces.map((workspace) => ({
                  value: workspace.id,
                  label: workspace.name,
                })),
              ]}
              value={workspaces.mode === 'all' ? [ALL_WORKSPACES] : workspaces.workspaceIds}
              onChange={(values) => {
                if (workspaces.mode !== 'all' && values.includes(ALL_WORKSPACES)) {
                  setWorkspaces({ mode: 'all' })
                  return
                }
                setWorkspaces({
                  mode: 'selected',
                  workspaceIds: values.filter((value) => value !== ALL_WORKSPACES),
                })
              }}
              allLabel='Select workspaces'
              showAllOption={false}
              searchable
              searchPlaceholder='Search workspaces…'
              disabled={disabled}
              fullWidth
              matchTriggerWidth
              align='start'
              {...aria}
              id={WORKSPACES_TRIGGER_ID}
              aria-labelledby={`${aria['aria-labelledby']} ${WORKSPACES_TRIGGER_ID}`}
            />
          )}
        </ChipModalField>
        <ChipModalField
          type='input'
          title='Email domains'
          required
          value={domains}
          onChange={setDomains}
          placeholder='example.com'
          hint={
            freeMailDomains.length
              ? `Anyone with a ${freeMailDomains.join(', ')} address could be asked`
              : 'Comma-separated. Exact domains only, not subdomains'
          }
          error={domainsError}
          disabled={disabled}
        />
        <ChipModalField
          type='custom'
          title='Integrations'
          required
          submitOnEnter={false}
          error={state.providers.length ? undefined : 'Add an integration first'}
        >
          {(aria) => (
            <ChipDropdown
              multiple
              options={state.providers.map((provider) => ({
                value: provider.id,
                label: provider.label,
              }))}
              value={providers}
              onChange={setProviders}
              allLabel='Select integrations'
              showAllOption={false}
              searchable
              searchPlaceholder='Search integrations…'
              disabled={disabled}
              fullWidth
              matchTriggerWidth
              align='start'
              {...aria}
              id={INTEGRATIONS_TRIGGER_ID}
              aria-labelledby={`${aria['aria-labelledby']} ${INTEGRATIONS_TRIGGER_ID}`}
            />
          )}
        </ChipModalField>
        <ChipModalField
          type='input'
          title='Daily limit'
          required
          value={dailyLimit}
          onChange={setDailyLimit}
          inputMode='numeric'
          hint='Max people asked in 24 hours'
          error={
            dailyLimit && !limitValid
              ? `Enter a number from 1 to ${CONNECTION_REQUEST_DAILY_LIMIT_MAX}`
              : undefined
          }
          disabled={disabled}
        />
        <ChipModalField type='custom' title='Also email the person' submitOnEnter={false}>
          {(aria) => (
            <Switch
              checked={sendEmail}
              onCheckedChange={setSendEmail}
              disabled={disabled}
              aria-label='Also email the person'
              {...aria}
            />
          )}
        </ChipModalField>
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={disabled}
        primaryAction={{
          label: disabled ? 'Saving…' : 'Save',
          disabled: disabled || invalidReason !== undefined,
          disabledReason: invalidReason,
          onClick: () => onSave(draft),
        }}
      />
    </ChipModal>
  )
}
