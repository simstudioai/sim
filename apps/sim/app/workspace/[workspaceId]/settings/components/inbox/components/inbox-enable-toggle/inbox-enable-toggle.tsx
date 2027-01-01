'use client'

import { useState } from 'react'
import {
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  Label,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { useInboxConfig, useToggleInbox } from '@/hooks/queries/inbox'

const INBOX_OPTIONS = [
  { value: 'enabled', label: 'On' },
  { value: 'disabled', label: 'Off' },
] as const

export function InboxEnableToggle() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const { data: config } = useInboxConfig(workspaceId)
  const toggleInbox = useToggleInbox()

  const [isEnableOpen, setIsEnableOpen] = useState(false)
  const [isDisableOpen, setIsDisableOpen] = useState(false)
  const [enableUsername, setEnableUsername] = useState('')

  function handleToggle(checked: boolean) {
    toggleInbox.reset()
    if (checked) {
      setIsEnableOpen(true)
    } else {
      setIsDisableOpen(true)
    }
  }

  function handleEnableOpenChange(open: boolean) {
    if (!toggleInbox.isPending) setIsEnableOpen(open)
  }

  function handleDisable() {
    toggleInbox.mutate(
      { workspaceId, enabled: false },
      { onSuccess: () => setIsDisableOpen(false) }
    )
  }

  function handleEnable() {
    toggleInbox.mutate(
      { workspaceId, enabled: true, username: enableUsername.trim() || undefined },
      {
        onSuccess: () => {
          setIsEnableOpen(false)
          setEnableUsername('')
        },
      }
    )
  }

  const error = toggleInbox.error
    ? getErrorMessage(toggleInbox.error, 'Failed to update Sim Mailer')
    : null

  return (
    <>
      <div className='flex items-center justify-between'>
        <div className='flex flex-col gap-1'>
          <Label>Enable Sim Mailer</Label>
        </div>
        <ChipSwitch
          aria-label='Enable Sim Mailer'
          options={INBOX_OPTIONS}
          value={config?.enabled ? 'enabled' : 'disabled'}
          onChange={(value) => handleToggle(value === 'enabled')}
          disabled={toggleInbox.isPending}
        />
      </div>

      <ChipModal
        open={isEnableOpen}
        onOpenChange={handleEnableOpenChange}
        srTitle='Enable Sim Mailer'
      >
        <ChipModalHeader onClose={() => handleEnableOpenChange(false)}>
          Enable Sim Mailer
        </ChipModalHeader>
        <ChipModalBody>
          <p className='px-2 text-sm text-[var(--text-secondary)]'>
            This creates an email address for the workspace. Allowed senders can email it to create
            tasks.
          </p>
          <ChipModalField
            type='input'
            title='Email prefix'
            value={enableUsername}
            onChange={setEnableUsername}
            placeholder='Leave blank to auto-generate'
          />
          <ChipModalError>{error}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => handleEnableOpenChange(false)}
          cancelDisabled={toggleInbox.isPending}
          primaryAction={{
            label: toggleInbox.isPending ? 'Enabling...' : 'Enable',
            onClick: handleEnable,
            disabled: toggleInbox.isPending,
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={isDisableOpen}
        onOpenChange={setIsDisableOpen}
        srTitle='Disable Sim Mailer'
        title='Disable Sim Mailer'
        text={[
          'Disabling deletes ',
          config?.address ? { text: config.address, bold: true } : 'the address',
          '. Email sent to it will not be delivered. This cannot be undone.',
        ]}
        confirm={{
          label: 'Disable',
          onClick: handleDisable,
          pending: toggleInbox.isPending,
          pendingLabel: 'Disabling...',
        }}
      >
        <p className='px-2 text-sm text-[var(--text-secondary)]'>
          Existing tasks and their chats are kept.
        </p>
        <ChipModalError>{error}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
