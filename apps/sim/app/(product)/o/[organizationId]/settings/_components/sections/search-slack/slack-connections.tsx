'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import type { SlackSearchInstallationView } from '@/app/(product)/_lib/data/settings-slack'
import {
  needsSharedInstall,
  type SetupTarget,
  type SlackSearchConsole,
  slackSetupFor,
} from '@/app/(product)/_lib/data/slack-search-model'

interface SlackConnectionsProps {
  connections: SlackSearchConsole
  /** The setup dialog for a target, with the bot's saved name when reconnecting a custom app. */
  renderSetup: (target: SetupTarget, botName: string | undefined, close: () => void) => ReactNode
}

function botName(bot: SlackSearchInstallationView) {
  return bot.appKind === 'shared' ? 'Sim Search' : 'Sim Search (custom bot)'
}

export function SlackConnections({ connections, renderSetup }: SlackConnectionsProps) {
  const { list, busy, canSetUp } = connections
  const [setup, setSetup] = useState<{ target: SetupTarget; botName?: string }>()
  const [removing, setRemoving] = useState<SlackSearchInstallationView>()
  const rows = list?.installations ?? []
  const shared = list?.sharedAppAvailable === true
  return (
    <>
      {list === null ? (
        <FailureNotice message='Failed to load Slack connections' onRetry={connections.retry} />
      ) : list === undefined ? null : (
        <>
          {rows.length === 0 && (
            <SettingsHeaderActions>
              <Button
                iconLeft='I074'
                disabled={!canSetUp}
                onClick={() => setSetup(slackSetupFor(list))}
              >
                {shared ? 'Install Sim Search' : 'Set up'}
              </Button>
            </SettingsHeaderActions>
          )}
          <SettingsList title='Connection' empty='No Slack connections yet'>
            {rows.map((bot) => {
              const needsInstall = needsSharedInstall(list, bot)
              const reconnect = needsInstall || bot.needsValidation
              const description = needsInstall
                ? bot.teamName
                : bot.needsValidation
                  ? 'Reconnect to verify the app’s credentials and permissions'
                  : bot.lastOutcome === 'delivery_failed' ||
                      bot.lastOutcome === 'assistant_or_delivery_failed'
                    ? 'The last reply failed. Check the Slack connection'
                    : bot.teamName
              return (
                <ActivityRow
                  key={bot.id}
                  density='comfortable'
                  leading={<Icon providerId='slack' />}
                  title={botName(bot)}
                  detail={description}
                  textMetadata={
                    reconnect ? 'Reconnect required' : bot.enabled ? 'Enabled' : 'Disabled'
                  }
                  href={`https://slack.com/app_redirect?app=${encodeURIComponent(bot.appId)}&team=${encodeURIComponent(bot.teamId)}`}
                  options={
                    <Menu
                      icon='I108'
                      label='Connection actions'
                      actions={[
                        {
                          id: 'connect',
                          label: needsInstall ? 'Install Sim Search' : 'Reconnect',
                          icon: needsInstall ? ('I074' as const) : ('I065' as const),
                          disabled: busy || !canSetUp,
                          onSelect: () => setSetup(slackSetupFor(list, bot)),
                        },
                        {
                          id: 'toggle',
                          label: bot.enabled ? 'Disable' : 'Enable',
                          icon: bot.enabled ? ('disable' as const) : ('enable' as const),
                          disabled: busy || (!bot.enabled && bot.needsValidation),
                          onSelect: () => connections.toggle(bot),
                        },
                        {
                          id: 'remove',
                          label: 'Remove from Search',
                          icon: 'I105',
                          destructive: true,
                          separatorBefore: true,
                          disabled: busy,
                          onSelect: () => setRemoving(bot),
                        },
                      ]}
                    />
                  }
                />
              )
            })}
          </SettingsList>
        </>
      )}
      {connections.updateError && <FailureNotice message={connections.updateError} />}
      {setup && renderSetup(setup.target, setup.botName, () => setSetup(undefined))}
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(undefined)}
        title={(bot) => `Remove ${botName(bot)}`}
        description='It stops answering in Slack and pending replies are cancelled'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={(bot) => connections.remove(bot)}
      />
    </>
  )
}
