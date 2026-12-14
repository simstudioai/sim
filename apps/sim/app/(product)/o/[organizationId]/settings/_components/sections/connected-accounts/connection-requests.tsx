'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { SwitchField, TextField } from '@sim/emcn/field'
import { StatusTag } from '@sim/emcn/status'
import { toast } from '@/lib/toast/sink'
import { ActionRow, FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  ALL_WORKSPACES,
  type ConnectionRequestPolicy,
  type ConnectionRequestState,
  canEnableConnectionRequests,
  connectionRequestDraft,
  readConnectionRequestDraft,
  summarizeConnectionRequests,
  useConnectionRequests,
} from '@/app/(product)/_lib/data/connection-requests'

const TITLE = 'Workflow connection requests'

interface ConnectionRequestsProps {
  organizationId: string
}

/**
 * Whether workflows may ask people to connect their accounts to this pool. Off until an admin saves
 * a policy; the switch then pauses or resumes it without losing it.
 */
export function ConnectionRequests({ organizationId }: ConnectionRequestsProps) {
  const requests = useConnectionRequests(organizationId)
  /** The open editor and whether its Save leaves requests on, or null when it is closed. */
  const [editor, setEditor] = useState<{ enabled: boolean } | null>(null)

  const toggle = (policy: ConnectionRequestPolicy | null, enabled: boolean) => {
    if (enabled && !(policy && canEnableConnectionRequests(policy))) {
      setEditor({ enabled: true })
      return
    }
    if (!policy) return
    requests
      .save({ ...policy, enabled })
      .catch((error: Error) => toast.error(error.message))
  }

  return (
    <SettingsRead query={requests.state} failureMessage='Failed to load connection requests'>
      {(state) => {
        const { policy, inEffect } = state
        return (
          <SettingsSection title={TITLE}>
            <SwitchRow
              label='Allow workflow requests'
              description='Let workflows ask people in your organization to connect an account'
              checked={policy?.enabled ?? false}
              disabled={requests.pending}
              onCheckedChange={(enabled) => toggle(policy, enabled)}
            />
            {policy && (
              <SettingsRow
                label='Request settings'
                description={
                  policy.enabled && !inEffect
                    ? `${summarizeConnectionRequests(policy)} · No selected workspace has access to any of these integrations`
                    : summarizeConnectionRequests(policy)
                }
              >
                <ActionRow>
                  {policy.enabled && !inEffect && (
                    <StatusTag label='Not in effect' intent='warning' />
                  )}
                  <Button
                    size='sm'
                    disabled={requests.pending}
                    onClick={() => setEditor({ enabled: policy.enabled })}
                  >
                    Edit
                  </Button>
                </ActionRow>
              </SettingsRow>
            )}
            {editor && (
              <ConnectionRequestDialog
                state={state}
                enabled={editor.enabled}
                onSave={requests.save}
                onClose={() => setEditor(null)}
              />
            )}
          </SettingsSection>
        )
      }}
    </SettingsRead>
  )
}

interface ConnectionRequestDialogProps {
  state: ConnectionRequestState
  /** Whether Save leaves requests on: the stored value from Edit, on when the switch opened it. */
  enabled: boolean
  onSave: (policy: ConnectionRequestPolicy) => Promise<void>
  onClose: () => void
}

function ConnectionRequestDialog({ state, enabled, onSave, onClose }: ConnectionRequestDialogProps) {
  const [draft, setDraft] = useState(() => connectionRequestDraft(state.policy))
  const read = readConnectionRequestDraft(draft, enabled)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={TITLE}
      description='Choose who workflows may ask, for which integrations, and how often'
      confirmLabel='Save'
      onConfirm={() => {
        if (read.invalidReason) throw new Error(read.invalidReason)
        return onSave(read.policy)
      }}
    >
      <FieldStack>
        <Combobox
          multiple
          label='Workspaces'
          searchLabel='Search workspaces'
          placeholder='Select workspaces'
          options={[
            { value: ALL_WORKSPACES, label: 'All allowed workspaces' },
            ...state.workspaces.map((workspace) => ({
              value: workspace.id,
              label: workspace.name,
            })),
          ]}
          value={
            draft.workspaces.mode === 'all' ? [ALL_WORKSPACES] : draft.workspaces.workspaceIds
          }
          onValueChange={(values) =>
            setDraft({
              ...draft,
              workspaces:
                draft.workspaces.mode !== 'all' && values.includes(ALL_WORKSPACES)
                  ? { mode: 'all' }
                  : {
                      mode: 'selected',
                      workspaceIds: values.filter((value) => value !== ALL_WORKSPACES),
                    },
            })
          }
        />
        <TextField
          label='Email domains'
          placeholder='example.com, comma-separated, exact domains only'
          value={draft.domains}
          error={read.domainsError}
          hint={
            read.freeMailDomains.length
              ? `Anyone with a ${read.freeMailDomains.join(', ')} address could be asked`
              : undefined
          }
          onChange={(domains) => setDraft({ ...draft, domains })}
        />
        <Combobox
          multiple
          label='Integrations'
          searchLabel='Search integrations'
          placeholder={state.providers.length ? 'Select integrations' : 'Add an integration first'}
          options={state.providers.map((provider) => ({
            value: provider.id,
            label: provider.label,
          }))}
          value={draft.providers}
          disabled={state.providers.length === 0}
          onValueChange={(providers) => setDraft({ ...draft, providers })}
        />
        <TextField
          label='Daily limit (different people asked in 24 hours)'
          placeholder='50'
          inputMode='numeric'
          value={draft.dailyLimit}
          error={read.limitError}
          onChange={(dailyLimit) => setDraft({ ...draft, dailyLimit })}
        />
        <SwitchField
          label='Also email the person'
          checked={draft.sendEmail}
          onCheckedChange={(sendEmail) => setDraft({ ...draft, sendEmail })}
        />
      </FieldStack>
    </Dialog>
  )
}
