'use client'

import { useState } from 'react'
import {
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Switch,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useInboxConfig, useToggleInbox } from '@/hooks/queries/inbox'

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
      <SettingsSection label='General'>
        <SettingsRow label='Enable Sim Mailer'>
          <Switch
            aria-label='Enable Sim Mailer'
            checked={Boolean(config?.enabled)}
            onCheckedChange={handleToggle}
            disabled={toggleInbox.isPending}
          />
        </SettingsRow>
      </SettingsSection>

      <ChipModal
        open={isEnableOpen}
        onOpenChange={handleEnableOpenChange}
        srTitle='Enable Sim Mailer'
      >
        <ChipModalHeader onClose={() => handleEnableOpenChange(false)}>
          Enable Sim Mailer
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalDescription>
            This creates an email address for the workspace. Allowed senders can email it to create
            tasks.
          </ChipModalDescription>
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
            label: toggleInbox.isPending ? 'Enabling…' : 'Enable',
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
          pendingLabel: 'Disabling…',
        }}
      >
        <ChipModalDescription>Existing tasks and their chats are kept.</ChipModalDescription>
        <ChipModalError>{error}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
