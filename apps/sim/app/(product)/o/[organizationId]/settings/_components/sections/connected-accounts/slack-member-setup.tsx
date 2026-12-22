'use client'

import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { FailureNotice } from '@sim/emcn/status'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import { useSlackMemberSetup } from '@/app/(product)/_lib/data/slack-member-setup'
import { LiveSlackSetup } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/live-slack-setup'

interface SlackMemberSetupProps {
  organizationId: string
  credentialGroupId: string
  onClose: () => void
}

/**
 * Verifies member Slack access for the organization's Sim Search app, as legacy's Credential Groups
 * did. Installing or managing the app opens Slack Settings' setup dialog over this one, which picks
 * up the new installation once it closes.
 */
export function SlackMemberSetup({
  organizationId,
  credentialGroupId,
  onClose,
}: SlackMemberSetupProps) {
  const setup = useSlackMemberSetup({
    organizationId,
    credentialGroupId,
    onOpenChange: (open) => {
      if (!open) onClose()
    },
  })
  const { appSetup, dismissOnly, needsApp, selectedApp } = setup

  if (setup.hidden) return null

  const showsAppPicker =
    !setup.checkingSetup && !setup.failure && !setup.sharedAppWithoutBot && !needsApp

  return (
    <>
      <Dialog
        open
        onOpenChange={setup.handleOpenChange}
        title='Set up Slack app'
        leading={<Icon providerId='slack' />}
        footerStartAction={
          showsAppPicker && selectedApp
            ? {
                label: 'Manage Sim Search app',
                disabled: setup.pending,
                onClick: setup.openAppSetup,
              }
            : undefined
        }
        cancelLabel={dismissOnly ? 'Close' : undefined}
        confirmLabel={needsApp ? 'Install Sim Search' : dismissOnly ? 'Done' : setup.primaryLabel}
        confirmDisabled={needsApp || dismissOnly ? false : setup.primaryDisabled}
        onConfirm={
          needsApp
            ? () => {
                setup.openAppSetup()
                return false
              }
            : dismissOnly
              ? undefined
              : () => {
                  void setup.handleSubmit()
                  return false
                }
        }
      >
        {setup.checkingSetup ? null : setup.failure ? (
          <FailureNotice
            title='Sim Search app'
            message={setup.failure.message}
            retrying={setup.failure.retrying}
            onRetry={setup.failure.retry}
          />
        ) : setup.sharedAppWithoutBot ? (
          <FieldFrame label='Member accounts'>
            <Muted>{setup.memberAccountsCopy}</Muted>
          </FieldFrame>
        ) : needsApp ? (
          <FieldFrame label='Install Sim Search first'>
            <Muted>
              Install the Sim Search app in your Slack workspace to use the bot and connect Slack
              accounts.
            </Muted>
          </FieldFrame>
        ) : (
          <>
            {setup.appOptions.length > 1 ? (
              <Combobox
                label='Sim Search app'
                searchLabel='Search Slack workspaces'
                placeholder='Select the Slack workspace'
                value={selectedApp?.appId ?? null}
                onValueChange={(value) => setup.setAppId(value ?? '')}
                disabled={setup.pending}
                options={setup.appOptions}
              />
            ) : (
              <FieldFrame label='Sim Search app'>
                <Muted>Installed in {selectedApp?.teamName ?? ''}</Muted>
              </FieldFrame>
            )}
            <FieldFrame label='Member accounts'>
              <Muted>
                {dismissOnly
                  ? 'The Sim Search installation needs attention. Manage the app to finish setup.'
                  : 'Verify member permissions. Members will need to reconnect if their app or permissions change.'}
              </Muted>
            </FieldFrame>
          </>
        )}
      </Dialog>
      {appSetup && (
        <LiveSlackSetup
          key={appSetup.target.previous?.id ?? 'new'}
          organizationId={organizationId}
          target={appSetup.target}
          botName={appSetup.botName}
          close={appSetup.close}
        />
      )}
    </>
  )
}
