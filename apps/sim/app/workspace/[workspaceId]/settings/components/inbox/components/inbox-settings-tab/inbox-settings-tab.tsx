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
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
  const {
    isLoading: sendersLoading,
    error: sendersError,
    isFetching: sendersFetching,
    refetch: refetchSenders,
  } = senders
  const sendersData = isBlockingQueryError(senders) ? undefined : senders.data
  const updateAddress = useUpdateInboxAddress()
  const updateSecretPolicy = useUpdateInboxSecretPolicy()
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
      setEditAddressError(getUserFacingErrorMessage(error, "Couldn't change address. Try again."))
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
      setAddSenderError(getUserFacingErrorMessage(error, "Couldn't add sender. Try again."))
    }
  }, [workspaceId, newSenderEmail, newSenderLabel, addSender.mutateAsync])

  return (
    <>
      {config?.address && (
        <SettingsSection
          label="Sim's email"
          action={
            <Chip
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

      {!sendersLoading && (
        <SettingsList
          title='Allowed senders'
          empty={sendersData ? 'No allowed senders yet' : undefined}
          status={
            sendersError ? (
              <SettingsQueryErrorState
                error={sendersError}
                fallback="Couldn't load allowed senders"
                isRetrying={sendersFetching}
                onRetry={() => void refetchSenders()}
              />
            ) : undefined
          }
          actions={
            sendersData ? (
              <Chip
                leftIcon={Plus}
                onClick={() => {
                  setNewSenderEmail('')
                  setNewSenderLabel('')
                  setAddSenderError(null)
                  setIsAddSenderOpen(true)
                }}
              >
                Add sender
              </Chip>
            ) : undefined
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
                updateSecretPolicy.mutate({
                  workspaceId,
                  secretScope: value === 'selected' ? 'selected' : 'all',
                  mountedSecrets,
                })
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
                  updateSecretPolicy.mutate({
                    workspaceId,
                    secretScope: 'selected',
                    mountedSecrets: values,
                  })
                }
                disabled={secretOptionsPending || updateSecretPolicy.isPending}
                showAllOption={false}
              />
            </div>
          </SettingsRow>
        )}
        {updateSecretPolicy.error && (
          <p role='alert' className='text-caption text-[var(--text-error)]'>
            {getUserFacingErrorMessage(
              updateSecretPolicy.error,
              "Couldn't update secret access. Try again."
            )}
          </p>
        )}
      </SettingsSection>

      <ChipModal
        open={isAddSenderOpen}
        onOpenChange={setIsAddSenderOpen}
        srTitle='Add allowed sender'
      >
        <ChipModalHeader onClose={() => setIsAddSenderOpen(false)}>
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
          primaryAction={{
            label: 'Add',
            onClick: () => void handleAddSender(),
            disabled: !newSenderEmail.trim() || addSender.isPending,
          }}
        />
      </ChipModal>

      <ChipModal
        open={isEditAddressOpen}
        onOpenChange={setIsEditAddressOpen}
        srTitle='Change email address'
      >
        <ChipModalHeader onClose={() => setIsEditAddressOpen(false)}>
          Change email address
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalDescription>
            This creates a new address.{' '}
            <span className='text-[var(--text-primary)]'>
              The old address stops receiving email immediately.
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
        title='Remove sender'
        text={[
          'Email from ',
          { text: removingSender?.email ?? 'this sender', bold: true },
          ' stops creating tasks',
        ]}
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
