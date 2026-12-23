'use client'

import { useEffect, useRef, useState } from 'react'
import { ActivityRow, Badge, ChipConfirmModal, useToast } from '@sim/emcn'
import { Plus, RefreshCw, Unlink } from '@sim/emcn/icons'
import { useQueryState } from 'nuqs'
import { SlackIcon } from '@/components/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { slackSetupResultParam } from '@/app/o/[organizationId]/settings/components/search-params'
import {
  openLinkAction,
  toggleEnabledAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SlackSearchSetupWizard } from '@/ee/slack-search/components/slack-search-setup-wizard'
import {
  useConfigureSlackSearch,
  useRemoveSlackSearch,
  useSlackSearchInstallations,
} from '@/ee/slack-search/hooks/slack-search'

/** Organization-owned Search bots are installed through the dedicated OAuth wizard. */
export function OrganizationSearchSlack() {
  const setupToastShown = useRef<boolean>(false)
  const { toast } = useToast()
  const { organization, viewer } = useOrganizationContext()
  const installations = useSlackSearchInstallations(viewer.isAdmin ? organization.id : undefined)
  const installationsData = isBlockingQueryError(installations) ? undefined : installations.data
  const configure = useConfigureSlackSearch()
  const remove = useRemoveSlackSearch()
  const [setupResult, setSetupResult] = useQueryState(
    slackSetupResultParam.key,
    slackSetupResultParam.parser
  )
  const [wizard, setWizard] = useState<{
    mode?: 'custom' | 'shared'
    installationId?: string
    appId?: string
    initialName?: string
  } | null>(null)
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null)

  useEffect(() => {
    if (!viewer.isAdmin || setupResult !== 'complete' || setupToastShown.current) return
    setupToastShown.current = true
    toast.success('Slack connected')
    void setSetupResult(null)
  }, [viewer.isAdmin, setupResult, setSetupResult, toast])

  if (!viewer.isAdmin) return null
  const busy = configure.isPending || remove.isPending
  const bots = installationsData?.bots ?? []
  const canInstallSharedApp = !installations.error && installationsData?.sharedAppAvailable
  const sharedTeams = new Set(
    installationsData?.installations
      .filter((installation) => installation.appKind === 'shared')
      .map((installation) => installation.teamId)
  )

  const canSetUp = installationsData !== undefined && installationsData.installations.length === 0

  return (
    <SettingsPanel
      actions={
        canSetUp
          ? [
              {
                label: installationsData?.sharedAppAvailable ? 'Install Sim Search' : 'Set up',
                icon: Plus,
                variant: 'primary',
                onSelect: () => setWizard(canInstallSharedApp ? { mode: 'shared' } : {}),
              },
            ]
          : []
      }
    >
      {installations.error && (
        <SettingsQueryErrorState
          error={installations.error}
          fallback="Couldn't load Slack connections"
          isRetrying={installations.isFetching}
          onRetry={() => void installations.refetch()}
        />
      )}
      {!installationsData ? null : (
        <SettingsList title='Connection' empty='No Slack workspace connected yet'>
          {installationsData.installations.map((installation) => {
            const custom = installation.appKind === 'custom'
            const name = custom ? 'Sim Search (custom bot)' : 'Sim Search'
            const needsInstall =
              canInstallSharedApp && custom && !sharedTeams.has(installation.teamId)
            const connectionError = needsInstall
              ? null
              : installation.needsValidation
                ? "Reconnect to verify the app's credentials and permissions"
                : ['delivery_failed', 'assistant_or_delivery_failed'].includes(
                      installation.lastOutcome ?? ''
                    )
                  ? 'The last reply failed. Check the Slack connection.'
                  : installation.lastOutcome === 'missing_history_permission'
                    ? "Reconnect to update the app's permissions and answer channel mentions"
                    : null
            const slackUrl = `https://slack.com/app_redirect?app=${encodeURIComponent(installation.appId)}&team=${encodeURIComponent(installation.teamId)}`
            return (
              <ActivityRow
                key={installation.id}
                readOnly
                leading={<SlackIcon />}
                title={name}
                detail={
                  connectionError ? (
                    <span className='text-[var(--text-error)]'>{connectionError}</span>
                  ) : (
                    installation.teamName
                  )
                }
                textMetadata={
                  needsInstall || installation.needsValidation ? (
                    <Badge variant='amber' dot>
                      Reconnect required
                    </Badge>
                  ) : installation.enabled ? (
                    <Badge variant='green' dot>
                      Enabled
                    </Badge>
                  ) : (
                    <Badge>Disabled</Badge>
                  )
                }
                actions={
                  <SettingsRowActions
                    subject={name}
                    actions={[
                      openLinkAction(slackUrl, 'Open in Slack'),
                      {
                        label: needsInstall ? 'Install Sim Search' : 'Reconnect',
                        icon: needsInstall ? Plus : RefreshCw,
                        primary: needsInstall || installation.needsValidation,
                        disabled: busy,
                        onSelect: () =>
                          setWizard({
                            mode: needsInstall ? 'shared' : installation.appKind,
                            installationId: installation.id,
                            appId: installation.appId,
                            initialName:
                              custom && !needsInstall
                                ? bots.find((bot) => bot.id === installation.credentialId)
                                    ?.displayName
                                : undefined,
                          }),
                      },
                      toggleEnabledAction(
                        installation.enabled ? 'Disable' : 'Enable',
                        () =>
                          configure.mutate(
                            {
                              organizationId: organization.id,
                              credentialId: installation.credentialId,
                              enabled: !installation.enabled,
                            },
                            {
                              onError: (error) =>
                                toast.error("Couldn't update the Slack connection", {
                                  description: getUserFacingErrorMessage(error, ''),
                                }),
                            }
                          ),
                        {
                          disabled: busy || (!installation.enabled && installation.needsValidation),
                          disabledReason:
                            installation.needsValidation && !installation.enabled
                              ? 'Reconnect before enabling Search'
                              : undefined,
                        }
                      ),
                      {
                        label: 'Disconnect',
                        icon: Unlink,
                        destructive: true,
                        disabled: busy,
                        onSelect: () => setRemoveTarget({ id: installation.id, name }),
                      },
                    ]}
                  />
                }
              />
            )
          })}
        </SettingsList>
      )}
      {removeTarget && (
        <ChipConfirmModal
          open
          onOpenChange={(open) => {
            if (!open) setRemoveTarget(null)
          }}
          title={`Disconnect ${removeTarget.name}`}
          text='Pending replies are canceled'
          confirm={{
            label: 'Disconnect',
            pendingLabel: 'Disconnecting…',
            onClick: () =>
              remove.mutateAsync({
                organizationId: organization.id,
                installationId: removeTarget.id,
              }),
          }}
        />
      )}
      {wizard && (
        <SlackSearchSetupWizard
          key={wizard.installationId ?? 'new'}
          organizationId={organization.id}
          {...wizard}
          onClose={() => setWizard(null)}
        />
      )}
    </SettingsPanel>
  )
}
