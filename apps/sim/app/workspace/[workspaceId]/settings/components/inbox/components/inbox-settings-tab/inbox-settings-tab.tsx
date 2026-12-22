'use client'

import { useCallback, useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSelect,
  Label,
  Tooltip,
  useCopyToClipboard,
} from '@sim/emcn'
import { Check, Clipboard, Pencil, Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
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

const DROPDOWN_TRIGGER_CLASS = 'w-[240px] shrink-0'

export function InboxSettingsTab() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const { data: config } = useInboxConfig(workspaceId)
  const { data: sendersData, isLoading: sendersLoading } = useInboxSenders(workspaceId)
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

  const [removeSenderError, setRemoveSenderError] = useState<string | null>(null)
  const [removingSender, setRemovingSender] = useState<{ id: string; email: string } | null>(null)
  const { copied: copiedAddress, copy } = useCopyToClipboard()
  const { options: secretOptions, isPending: secretOptionsPending } =
    useRawMountableSecretOptions(workspaceId)

  const secretScope = config?.secretScope ?? 'all'
  const mountedSecrets = config?.mountedSecrets ?? []

  const handleCopyAddress = useCallback(() => {
    if (config?.address) void copy(config.address)
  }, [config?.address, copy])

  const handleEditAddress = useCallback(async () => {
    if (!newUsername.trim()) return
    setEditAddressError(null)
    try {
      await updateAddress.mutateAsync({ workspaceId, username: newUsername.trim() })
      setIsEditAddressOpen(false)
      setNewUsername('')
    } catch (error) {
      setEditAddressError(getErrorMessage(error, 'Failed to update address'))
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
      setAddSenderError(getErrorMessage(error, 'Failed to add sender'))
    }
  }, [workspaceId, newSenderEmail, newSenderLabel, addSender.mutateAsync])

  const handleRemoveSender = useCallback(
    async (senderId: string) => {
      setRemoveSenderError(null)
      try {
        await removeSender.mutateAsync({ workspaceId, senderId })
      } catch (error) {
        setRemoveSenderError(getErrorMessage(error, 'Failed to remove sender'))
      } finally {
        setRemovingSender(null)
      }
    },
    [workspaceId, removeSender.mutateAsync]
  )

  return (
    <>
      <div className='flex flex-col gap-8'>
        {config?.address && (
          <SettingsSection label="Sim's email">
            <div className='flex flex-col gap-1.5'>
              <div className='flex items-center justify-between'>
                <p className='text-caption text-[var(--text-muted)]'>
                  Send emails here to create tasks.
                </p>
                <div className='flex items-center gap-1.5'>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <button
                        type='button'
                        onClick={handleCopyAddress}
                        className='-my-1 flex size-5 items-center justify-center'
                        aria-label='Copy address'
                      >
                        {copiedAddress ? (
                          <Check className='size-[14px] text-[var(--text-success)]' />
                        ) : (
                          <Clipboard className='size-[14px] text-[var(--text-icon)]' />
                        )}
                      </button>
                    </Tooltip.Trigger>
                    <Tooltip.Content side='top'>
                      <p>{copiedAddress ? 'Copied!' : 'Copy'}</p>
                    </Tooltip.Content>
                  </Tooltip.Root>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <button
                        type='button'
                        onClick={() => {
                          setNewUsername('')
                          setEditAddressError(null)
                          setIsEditAddressOpen(true)
                        }}
                        className='-my-1 flex size-5 items-center justify-center'
                        aria-label='Edit address'
                      >
                        <Pencil className='size-[14px] text-[var(--text-icon)]' />
                      </button>
                    </Tooltip.Trigger>
                    <Tooltip.Content side='top'>
                      <p>Edit</p>
                    </Tooltip.Content>
                  </Tooltip.Root>
                </div>
              </div>
              <ChipInput
                value={config.address}
                readOnly
                inputClassName='cursor-default font-mono text-sm'
              />
            </div>
          </SettingsSection>
        )}

        <div className='flex flex-col gap-1.5'>
          <SettingsList
            title='Allowed senders'
            empty={sendersLoading ? 'Loading…' : 'No allowed senders configured.'}
            actions={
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
            }
          >
            {!sendersLoading &&
              sendersData?.workspaceMembers.map((member) => (
                <ActivityRow
                  key={member.email}
                  readOnly
                  title={member.email}
                  textMetadata={
                    <Badge variant='gray' size='sm'>
                      member
                    </Badge>
                  }
                />
              ))}
            {!sendersLoading &&
              sendersData?.senders.map((sender) => (
                <ActivityRow
                  key={sender.id}
                  readOnly
                  title={sender.email}
                  detail={sender.label || undefined}
                  actions={
                    <Chip
                      className={DESTRUCTIVE_HOVER_CLASS}
                      onClick={() => setRemovingSender({ id: sender.id, email: sender.email })}
                    >
                      Remove
                    </Chip>
                  }
                />
              ))}
          </SettingsList>
          <p className='text-caption text-[var(--text-muted)]'>
            Only emails from these addresses can create tasks.
          </p>
          {removeSenderError && (
            <p className='text-caption leading-tight text-[var(--text-error)]'>
              {removeSenderError}
            </p>
          )}
        </div>

        <SettingsSection label='Secrets'>
          <div className='flex flex-col gap-4'>
            <div className='flex items-center justify-between'>
              <Label>Secret access</Label>
              <div className={DROPDOWN_TRIGGER_CLASS}>
                <ChipSelect
                  aria-label='Secret access'
                  align='start'
                  fullWidth
                  dropdownWidth='trigger'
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
            </div>

            {secretScope === 'selected' && (
              <div className='flex items-center justify-between gap-4'>
                <Label>Secrets</Label>
                <div className={DROPDOWN_TRIGGER_CLASS}>
                  <ChipSelect
                    aria-label='Secrets'
                    align='start'
                    fullWidth
                    dropdownWidth='trigger'
                    multiSelect
                    searchable
                    searchPlaceholder='Search secrets'
                    placeholder='Select secrets'
                    options={secretOptions}
                    multiSelectValues={mountedSecrets}
                    onMultiSelectChange={(values) =>
                      updateSecretPolicy.mutate({
                        workspaceId,
                        secretScope: 'selected',
                        mountedSecrets: values,
                      })
                    }
                    disabled={secretOptionsPending || updateSecretPolicy.isPending}
                  />
                </div>
              </div>
            )}
            {updateSecretPolicy.error && (
              <p role='alert' className='text-caption text-[var(--text-error)]'>
                {getErrorMessage(updateSecretPolicy.error, 'Failed to update secret access')}
              </p>
            )}
          </div>
        </SettingsSection>
      </div>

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
            placeholder='e.g., John from Marketing'
          />
          <ChipModalError>{addSenderError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setIsAddSenderOpen(false)}
          primaryAction={{
            label: 'Add',
            onClick: handleAddSender,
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
          <p className='px-2 text-sm text-[var(--text-secondary)]'>
            Changing your email address will create a new inbox.{' '}
            <span className='text-[var(--text-primary)]'>
              The old address will stop receiving emails immediately.
            </span>
          </p>
          <ChipModalField
            type='input'
            title='New email prefix'
            value={newUsername}
            onChange={(value) => {
              setNewUsername(value)
              if (editAddressError) setEditAddressError(null)
            }}
            placeholder='e.g., new-acme'
            error={editAddressError}
          />
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setIsEditAddressOpen(false)}
          cancelDisabled={updateAddress.isPending}
          defaultAction='none'
          primaryAction={{
            label: updateAddress.isPending ? 'Updating...' : 'Change address',
            onClick: handleEditAddress,
            disabled: !newUsername.trim() || updateAddress.isPending,
            variant: 'destructive',
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={removingSender !== null}
        onOpenChange={(open) => {
          if (!open && !removeSender.isPending) setRemovingSender(null)
        }}
        srTitle='Remove sender'
        title='Remove sender'
        text={[
          'Remove ',
          { text: removingSender?.email ?? 'this sender', bold: true },
          '? Emails from this address stop creating tasks.',
        ]}
        confirm={{
          label: 'Remove',
          pending: removeSender.isPending,
          pendingLabel: 'Removing...',
          onClick: () => {
            if (removingSender) void handleRemoveSender(removingSender.id)
          },
        }}
      />
    </>
  )
}
