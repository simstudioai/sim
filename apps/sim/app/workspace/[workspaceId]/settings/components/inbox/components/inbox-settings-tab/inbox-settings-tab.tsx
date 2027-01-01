'use client'

import { useCallback, useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipCopyInput,
  ChipDropdown,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  useAddInboxSender,
  useInboxConfig,
  useInboxSenders,
  useRemoveInboxSender,
  useUpdateInboxAddress,
  useUpdateInboxSecretPolicy,
} from '@/hooks/queries/inbox'
import { useRawMountableSecretOptions } from '@/hooks/queries/secret-mount-options'

const SECRET_SCOPE_OPTIONS = [
  { value: 'all', label: 'All secrets' },
  { value: 'selected', label: 'Selected secrets' },
]

const DROPDOWN_TRIGGER_CLASS = 'w-45 shrink-0'

export function InboxSettingsTab() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const { data: config } = useInboxConfig(workspaceId)
  const senders = useInboxSenders(workspaceId)
  const sendersData = readableData(senders)
  const updateAddress = useUpdateInboxAddress()
  const updateSecretPolicy = useUpdateInboxSecretPolicy()
  const onSecretPolicyError = (error: Error) => toastError("Couldn't update secret access", error)
  const addSender = useAddInboxSender()
  const removeSender = useRemoveInboxSender()

  const [isAddSenderOpen, setIsAddSenderOpen] = useState(false)
  const [newSenderEmail, setNewSenderEmail] = useState('')
  const [newSenderLabel, setNewSenderLabel] = useState('')
  const [addSenderError, setAddSenderError] = useState<string | null>(null)

  const [isEditAddressOpen, setIsEditAddressOpen] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [editAddressError, setEditAddressError] = useState<string | null>(null)

  const [removingSender, setRemovingSender] = useState<{ id: string; email: string } | null>(null)
  const { options: secretOptions, isPending: secretOptionsPending } =
    useRawMountableSecretOptions(workspaceId)

  const secretScope = config?.secretScope ?? 'all'
  const mountedSecrets = config?.mountedSecrets ?? []

  const handleEditAddress = useCallback(async () => {
    if (!newUsername.trim()) return
    setEditAddressError(null)
    try {
      await updateAddress.mutateAsync({ workspaceId, username: newUsername.trim() })
      setIsEditAddressOpen(false)
      setNewUsername('')
    } catch (error) {
      setEditAddressError(getUserFacingErrorMessage(error, "Couldn't change address. Try again"))
    }
  }, [workspaceId, newUsername, updateAddress.mutateAsync])

  const handleAddSender = useCallback(async () => {
    if (!newSenderEmail.trim()) return
    setAddSenderError(null)
    try {
      await addSender.mutateAsync({
        workspaceId,
        email: newSenderEmail.trim(),
        label: newSenderLabel.trim() || undefined,
      })
      setIsAddSenderOpen(false)
      setNewSenderEmail('')
      setNewSenderLabel('')
    } catch (error) {
      setAddSenderError(getUserFacingErrorMessage(error, "Couldn't add sender. Try again"))
    }
  }, [workspaceId, newSenderEmail, newSenderLabel, addSender.mutateAsync])

  return (
    <>
      {config?.address && (
        <SettingsSection
          label="Sim's email"
          actions={
            <Chip
              edge='end'
              onClick={() => {
                setNewUsername('')
                setEditAddressError(null)
                setIsEditAddressOpen(true)
              }}
            >
              Change
            </Chip>
          }
        >
          <ChipCopyInput
            aria-label="Sim's email"
            value={config.address}
            copyLabel='Copy address'
            inputClassName='font-mono'
          />
        </SettingsSection>
      )}

      {!senders.isLoading && (
        <SettingsList
          title='Allowed senders'
          empty={sendersData ? 'No allowed senders yet' : undefined}
          status={
            senders.error ? (
              <QueryLoadError query={senders} fallback="Couldn't load allowed senders" />
            ) : undefined
          }
          actions={
            <Chip
              leftIcon={Plus}
              edge='end'
              onClick={() => {
                setNewSenderEmail('')
                setNewSenderLabel('')
                setAddSenderError(null)
                setIsAddSenderOpen(true)
              }}
            >
              Add sender
            </Chip>
          }
        >
          {sendersData?.workspaceMembers.map((member) => (
            <ActivityRow
              key={member.email}
              readOnly
              title={member.email}
              textMetadata={<Badge>Member</Badge>}
            />
          ))}
          {sendersData?.senders.map((sender) => (
            <ActivityRow
              key={sender.id}
              readOnly
              title={sender.email}
              detail={sender.label || undefined}
              actions={
                <SettingsRowActions
                  subject={sender.email}
                  actions={[
                    deleteAction(() => setRemovingSender({ id: sender.id, email: sender.email }), {
                      label: 'Remove',
                    }),
                  ]}
                />
              }
            />
          ))}
        </SettingsList>
      )}

      <SettingsSection label='Secrets'>
        <SettingsRow label='Secret access' description='Choose which secrets email tasks can use'>
          <div className={DROPDOWN_TRIGGER_CLASS}>
            <ChipDropdown
              aria-label={`Secret access: ${
                SECRET_SCOPE_OPTIONS.find((option) => option.value === secretScope)?.label ?? ''
              }`}
              align='start'
              fullWidth
              value={secretScope}
              onChange={(value) =>
                updateSecretPolicy.mutate(
                  {
                    workspaceId,
                    secretScope: value === 'selected' ? 'selected' : 'all',
                    mountedSecrets,
                  },
                  { onError: onSecretPolicyError }
                )
              }
              options={SECRET_SCOPE_OPTIONS}
              disabled={updateSecretPolicy.isPending}
            />
          </div>
        </SettingsRow>

        {secretScope === 'selected' && (
          <SettingsRow label='Allowed secrets'>
            <div className={DROPDOWN_TRIGGER_CLASS}>
              <ChipDropdown
                aria-label='Allowed secrets'
                align='start'
                fullWidth
                multiple
                searchable
                searchPlaceholder='Search secrets…'
                allLabel='Select secrets'
                options={secretOptions}
                value={mountedSecrets}
                onChange={(values) =>
                  updateSecretPolicy.mutate(
                    { workspaceId, secretScope: 'selected', mountedSecrets: values },
                    { onError: onSecretPolicyError }
                  )
                }
                disabled={secretOptionsPending || updateSecretPolicy.isPending}
                showAllOption={false}
              />
            </div>
          </SettingsRow>
        )}
      </SettingsSection>

      <ChipModal
        open={isAddSenderOpen}
        onOpenChange={(open) => {
          if (!addSender.isPending) setIsAddSenderOpen(open)
        }}
        dismissDisabled={addSender.isPending}
        srTitle='Add allowed sender'
      >
        <ChipModalHeader
          onClose={() => setIsAddSenderOpen(false)}
          closeDisabled={addSender.isPending}
        >
          Add allowed sender
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='email'
            title='Email address'
            value={newSenderEmail}
            onChange={(v) => {
              setNewSenderEmail(v)
              if (addSenderError) setAddSenderError(null)
            }}
            required
            placeholder='user@example.com'
          />
          <ChipModalField
            type='input'
            title='Label'
            value={newSenderLabel}
            onChange={setNewSenderLabel}
          />
          <ChipModalError>{addSenderError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setIsAddSenderOpen(false)}
          cancelDisabled={addSender.isPending}
          primaryAction={{
            label: addSender.isPending ? 'Adding…' : 'Add',
            onClick: () => void handleAddSender(),
            disabled: !newSenderEmail.trim() || addSender.isPending,
          }}
        />
      </ChipModal>

      <ChipModal
        open={isEditAddressOpen}
        onOpenChange={(open) => {
          if (!updateAddress.isPending) setIsEditAddressOpen(open)
        }}
        dismissDisabled={updateAddress.isPending}
        srTitle='Change email address'
      >
        <ChipModalHeader
          onClose={() => setIsEditAddressOpen(false)}
          closeDisabled={updateAddress.isPending}
        >
          Change email address
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalDescription>
            This creates a new address.{' '}
            <span className='text-[var(--text-primary)]'>
              The old address stops receiving email immediately
            </span>
          </ChipModalDescription>
          <ChipModalField
            type='input'
            title='New email prefix'
            value={newUsername}
            onChange={(value) => {
              setNewUsername(value)
              if (editAddressError) setEditAddressError(null)
            }}
            placeholder='new-acme'
            error={editAddressError}
          />
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setIsEditAddressOpen(false)}
          cancelDisabled={updateAddress.isPending}
          defaultAction='none'
          primaryAction={{
            label: updateAddress.isPending ? 'Changing…' : 'Change address',
            onClick: () => void handleEditAddress(),
            disabled: !newUsername.trim() || updateAddress.isPending,
            variant: 'destructive',
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={removingSender !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingSender(null)
        }}
        title={`Remove ${removingSender?.email ?? 'sender'}`}
        text='Their email stops creating tasks'
        confirm={{
          label: 'Remove',
          pendingLabel: 'Removing…',
          onClick: () =>
            removingSender &&
            removeSender.mutateAsync({ workspaceId, senderId: removingSender.id }),
        }}
      />
    </>
  )
}
