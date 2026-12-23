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
  Switch,
} from '@sim/emcn'
import { useParams } from 'next/navigation'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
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
    ? getUserFacingErrorMessage(toggleInbox.error, "Couldn't update Sim Mailer. Try again.")
    : null

  return (
    <>
      <SettingsSection label='Status'>
        <SettingsRow
          label='Email tasks'
          htmlFor='inbox-enabled'
          description="Accept tasks sent to this workspace's address"
        >
          <Switch
            id='inbox-enabled'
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
        title='Disable Sim Mailer'
        text={[
          'Disabling deletes ',
          config?.address ? { text: config.address, bold: true } : 'the address',
          '. Email sent to it is not delivered, and existing tasks and their chats are kept. This cannot be undone',
        ]}
        confirm={{
          label: 'Disable',
          onClick: () => toggleInbox.mutateAsync({ workspaceId, enabled: false }),
          pendingLabel: 'Disabling…',
        }}
      />
    </>
  )
}
