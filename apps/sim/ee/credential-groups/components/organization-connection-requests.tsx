'use client'

import { useState } from 'react'
import {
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
import { getErrorMessage } from '@sim/utils/errors'
import type { OrganizationConnectionRequestPolicyState } from '@/lib/api/contracts/organization-accounts'
import {
  CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT,
  CONNECTION_REQUEST_DAILY_LIMIT_MAX,
  FREE_MAIL_DOMAINS,
  normalizeConnectionRequestList,
} from '@/lib/credential-groups/connection-request-policy'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useOrganizationConnectionRequestPolicy,
  useUpdateOrganizationConnectionRequestPolicy,
} from '@/hooks/queries/organization-accounts'

type Policy = NonNullable<OrganizationConnectionRequestPolicyState['policy']>
const ALL_WORKSPACES = 'all'
const SECTION_LABEL = 'Connection requests from workflows'
const TOGGLE_LABEL = 'Let workflows request connections'

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

function summarize(policy: Policy): string {
  return [
    policy.workspaces.mode === 'all'
      ? 'All workspaces'
      : plural(policy.workspaces.workspaceIds.length, 'workspace'),
    policy.emailDomains.join(', '),
    plural(policy.providers.length, 'integration'),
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
  const [editing, setEditing] = useState(false)

  if (state.error)
    return (
      <SettingsSection label={SECTION_LABEL}>
        <SettingsQueryErrorState
          error={state.error}
          fallback='Could not load connection requests'
          isRetrying={state.isFetching}
          onRetry={() => void state.refetch()}
          variant='inline'
        />
      </SettingsSection>
    )
  if (!state.data) return null
  const { policy, revision } = state.data

  const save = async (next: Policy) => {
    try {
      await update.mutateAsync({ organizationId, revision, policy: next })
      setEditing(false)
      toast.success('Connection requests updated')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not update connection requests'))
    }
  }

  return (
    <SettingsSection label={SECTION_LABEL}>
      <SettingsResourceRow
        title={TOGGLE_LABEL}
        description={policy ? summarize(policy) : undefined}
        trailing={
          <div className='flex items-center gap-2'>
            {policy && (
              <Chip
                disabled={update.isPending}
                onClick={() => {
                  update.reset()
                  setEditing(true)
                }}
              >
                Edit
              </Chip>
            )}
            <Switch
              aria-label={TOGGLE_LABEL}
              checked={policy?.enabled ?? false}
              disabled={update.isPending}
              onCheckedChange={(checked) => {
                if (policy) void save({ ...policy, enabled: checked })
                else if (checked) {
                  update.reset()
                  setEditing(true)
                }
              }}
            />
          </div>
        }
      />
      {editing && (
        <ConnectionRequestPolicyModal
          state={state.data}
          disabled={update.isPending}
          error={update.error?.message}
          onClose={() => setEditing(false)}
          onSave={(next) => void save(next)}
        />
      )}
    </SettingsSection>
  )
}

interface ConnectionRequestPolicyModalProps {
  state: OrganizationConnectionRequestPolicyState
  disabled: boolean
  error?: string
  onClose: () => void
  onSave: (policy: Policy) => void
}

function ConnectionRequestPolicyModal({
  state,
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

  const emailDomains = normalizeConnectionRequestList(
    domains.split(',').map((domain) => domain.trim().replace(/^@/, ''))
  )
  const freeMailDomains = emailDomains.filter((domain) => FREE_MAIL_DOMAINS.has(domain))
  const limit = Number(dailyLimit)
  const limitValid =
    Number.isInteger(limit) && limit >= 1 && limit <= CONNECTION_REQUEST_DAILY_LIMIT_MAX
  const workspacesValid = workspaces.mode === 'all' || workspaces.workspaceIds.length > 0
  const valid = emailDomains.length > 0 && providers.length > 0 && limitValid && workspacesValid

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
                { value: ALL_WORKSPACES, label: 'All allowed workspaces' },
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
              aria-label='Workspaces'
              showAllOption={false}
              searchable
              searchPlaceholder='Search workspaces'
              disabled={disabled}
              fullWidth
              matchTriggerWidth
              align='start'
              {...aria}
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
            freeMailDomains.length ? (
              <span className='text-[var(--warning)]'>
                Anyone with a {freeMailDomains.join(', ')} address could be asked
              </span>
            ) : (
              "Exact domains only; subdomains aren't included"
            )
          }
          disabled={disabled}
        />
        <ChipModalField type='custom' title='Integrations' required submitOnEnter={false}>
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
              aria-label='Integrations'
              showAllOption={false}
              searchable
              searchPlaceholder='Search integrations'
              disabled={disabled}
              fullWidth
              matchTriggerWidth
              align='start'
              {...aria}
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
          hint='Across all workspaces, including reminders'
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
          label: 'Save',
          disabled: disabled || !valid,
          onClick: () =>
            onSave({
              enabled: initial?.enabled ?? true,
              workspaces,
              emailDomains,
              providers,
              dailyLimit: limit,
              sendEmail,
            }),
        }}
      />
    </ChipModal>
  )
}
