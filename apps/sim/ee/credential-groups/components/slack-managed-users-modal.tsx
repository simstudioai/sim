'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { useQueryClient } from '@tanstack/react-query'
import { SlackIcon } from '@/components/icons'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { toastError } from '@/lib/api/client/error-toast'
import {
  hasSlackSearchUserScopes,
  SLACK_SEARCH_USER_SCOPES,
} from '@/lib/credential-groups/slack-managed-user-scopes'
import { isDesktopApp } from '@/lib/desktop'
import { connectDesktopSource } from '@/lib/desktop/source-connect'
import { SlackSearchSetupWizard } from '@/ee/slack-search/components/slack-search-setup-wizard'
import { useSlackSearchInstallations } from '@/ee/slack-search/hooks/slack-search'
import { useStartSlackCredentialGroupConfiguration } from '@/hooks/queries/credential-groups'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'
import { slackSearchKeys } from '@/hooks/queries/utils/slack-search-keys'

const CHANNEL_NAME = 'slack-managed-users'
const AUTHORIZATION_TIMEOUT_MS = 10 * 60 * 1000

interface SlackManagedUsersModalProps {
  credentialGroupId: string
  onOpenChange: (open: boolean) => void
  open: boolean
  organizationId: string
}

interface SlackManagedUsersMessage {
  type: typeof CHANNEL_NAME
  ok: boolean
  reason?: string
  state?: string
  credentialGroupId?: string
}

function getSlackManagedUsersFailureNotification(reason?: string): {
  message: string
  variant: 'error' | 'warning'
} {
  return reason === 'provider_error'
    ? { message: 'Slack authorization canceled', variant: 'warning' }
    : { message: "Couldn't verify the Slack app", variant: 'error' }
}

/** `optionActive` is undefined until the organization has a Slack sign-in option. */
function memberAccountsMessage(previousAppSetup: boolean, optionActive: boolean | undefined) {
  if (previousAppSetup)
    return 'Remove app setup on the Slack source to clear the previous Slack app first'
  if (optionActive === undefined) return 'Verify member permissions in your Slack workspace'
  if (!optionActive) return 'Enable Slack in credential groups first'
  return 'Verify member permissions. Members must reconnect if the app or permissions change'
}

function isSlackManagedUsersMessage(value: unknown): value is SlackManagedUsersMessage {
  if (!value || typeof value !== 'object') return false
  const message = value as Record<string, unknown>
  return (
    message.type === CHANNEL_NAME &&
    typeof message.ok === 'boolean' &&
    (message.reason === undefined || typeof message.reason === 'string') &&
    (message.state === undefined || typeof message.state === 'string') &&
    (message.credentialGroupId === undefined || typeof message.credentialGroupId === 'string')
  )
}

/** Sets up the organization's Slack app for member accounts and Sim Search. */
export function SlackManagedUsersModal({
  credentialGroupId,
  onOpenChange,
  open,
  organizationId,
}: SlackManagedUsersModalProps) {
  const queryClient = useQueryClient()
  const startAuthorization = useStartSlackCredentialGroupConfiguration()
  const [appSetupOpen, setAppSetupOpen] = useState(false)
  const [appId, setAppId] = useState('')
  const apps = useSlackSearchInstallations(open ? organizationId : undefined)
  const availableApps = apps.data?.installations ?? []
  const selectedApp =
    availableApps.find((app) => app.appId === appId) ??
    (availableApps.length === 1 && !appId ? availableApps[0] : undefined)
  const sharedAppInstalled = selectedApp?.appKind === 'shared'
  const noInstalledApp = apps.isSuccess && availableApps.length === 0
  /** The shared app connects member accounts without a Search bot installation. */
  const sharedAppWithoutBot = noInstalledApp && Boolean(apps.data?.sharedAppAvailable)
  const previousAppSetup = sharedAppWithoutBot && apps.data?.memberAppKind === 'custom'
  const sharedSetup = sharedAppInstalled || sharedAppWithoutBot
  const searchPolicies = useSearchIntegrations(organizationId, {
    enabled: open && sharedSetup,
  })
  const searchApproved = searchPolicies.data?.some(
    (policy) => policy.connectorType === 'slack' && policy.approved
  )
  const accounts = useOrganizationAccounts(open && sharedSetup ? organizationId : undefined)
  const memberGroup = accounts.data?.credentialGroup
  const memberOption = memberGroup?.options.find((option) => option.provider === 'slack')
  const memberSetupSettled =
    accounts.isSuccess &&
    !accounts.isFetching &&
    !accounts.error &&
    searchPolicies.isSuccess &&
    !searchPolicies.isFetching &&
    !searchPolicies.error &&
    memberGroup?.id === credentialGroupId
  const sharedAppCanAuthorize = Boolean(
    sharedAppInstalled &&
    apps.isSuccess &&
    !apps.isFetching &&
    !apps.error &&
    apps.data?.sharedAppAvailable &&
    selectedApp.enabled &&
    !selectedApp.needsValidation &&
    memberSetupSettled &&
    memberOption?.status === 'active'
  )
  const memberOnlyCanAuthorize =
    sharedAppWithoutBot &&
    !previousAppSetup &&
    !apps.isFetching &&
    memberSetupSettled &&
    (!memberOption || memberOption.status === 'active')
  const searchPermissionsMissing =
    searchApproved && !hasSlackSearchUserScopes(memberOption?.requiredScopes)
  const sharedAppReady =
    (sharedAppCanAuthorize || memberOnlyCanAuthorize) &&
    memberOption?.configurationStatus === 'ready' &&
    !searchPermissionsMissing
  const sharedAppNeedsUpdate =
    sharedAppCanAuthorize &&
    (memberOption?.configurationStatus === 'needs_update' ||
      (memberOption?.configurationStatus === 'ready' && searchPermissionsMissing))
  const [pending, setPending] = useState(false)
  const expectedState = useRef<string | null>(null)
  const popup = useRef<Window | null>(null)
  const nativeAbort = useRef<AbortController | null>(null)
  const authorizationTimeout = useRef<number | null>(null)

  const requiredScopes = selectedApp || sharedAppWithoutBot ? [...SLACK_SEARCH_USER_SCOPES] : []

  const reset = () => {
    nativeAbort.current?.abort()
    nativeAbort.current = null
    popup.current?.close()
    popup.current = null
    if (authorizationTimeout.current !== null) window.clearTimeout(authorizationTimeout.current)
    authorizationTimeout.current = null
    expectedState.current = null
    setAppSetupOpen(false)
    setAppId('')
    setPending(false)
    startAuthorization.reset()
  }

  const handleAuthorizationMessage = (message: SlackManagedUsersMessage) => {
    if (!expectedState.current || message.state !== expectedState.current) return
    expectedState.current = null
    if (authorizationTimeout.current !== null) window.clearTimeout(authorizationTimeout.current)
    authorizationTimeout.current = null
    popup.current?.close()
    popup.current = null
    setPending(false)
    if (!message.ok) {
      const notification = getSlackManagedUsersFailureNotification(message.reason)
      if (notification.variant === 'warning') toast.warning(notification.message)
      else toast.error(notification.message)
      return
    }
    if (message.credentialGroupId !== credentialGroupId) {
      toast.error("Couldn't verify the Slack app")
      return
    }
    void queryClient.invalidateQueries({
      queryKey: organizationAccountsKeys.detail(organizationId),
    })
    void queryClient.invalidateQueries({ queryKey: slackSearchKeys.list(organizationId) })
    toast.success('Slack configured')
    onOpenChange(false)
    reset()
  }

  /**
   * Routing the handler through a ref keeps a query refetch from reopening the
   * channel mid-flow and dropping an already-queued authorization message.
   */
  const messageHandler = useRef(handleAuthorizationMessage)
  useEffect(() => {
    messageHandler.current = handleAuthorizationMessage
  })

  useEffect(() => {
    if (!open || sharedAppReady) return
    const channel = new BroadcastChannel(CHANNEL_NAME)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isSlackManagedUsersMessage(event.data)) return
      messageHandler.current(event.data)
    }
    return () => channel.close()
  }, [open, sharedAppReady])

  useEffect(() => {
    if (open && sharedAppReady && !appSetupOpen) onOpenChange(false)
  }, [open, sharedAppReady, appSetupOpen, onOpenChange])

  useEffect(
    () => () => {
      nativeAbort.current?.abort()
      if (authorizationTimeout.current !== null) window.clearTimeout(authorizationTimeout.current)
      popup.current?.close()
      popup.current = null
      authorizationTimeout.current = null
      expectedState.current = null
    },
    []
  )

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen)
    if (!nextOpen) reset()
  }

  const handleSubmit = async () => {
    if (
      pending ||
      (sharedAppInstalled && !sharedAppNeedsUpdate) ||
      (sharedAppWithoutBot && !memberOnlyCanAuthorize) ||
      !requiredScopes.length
    )
      return
    const body = {
      ...(selectedApp ? { appId: selectedApp.appId, teamId: selectedApp.teamId } : {}),
      requiredScopes,
    }

    if (isDesktopApp()) {
      const controller = new AbortController()
      nativeAbort.current = controller
      setPending(true)
      try {
        await connectDesktopSource(
          {
            kind: 'slack-managed-users',
            owner: { organizationId },
            credentialGroupId,
            body,
          },
          controller.signal
        )
        controller.signal.throwIfAborted()
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: organizationAccountsKeys.detail(organizationId),
          }),
          queryClient.invalidateQueries({ queryKey: slackSearchKeys.list(organizationId) }),
        ])
        controller.signal.throwIfAborted()
        toast.success('Slack configured')
        onOpenChange(false)
        reset()
      } catch (failure) {
        if (!controller.signal.aborted) toastError("Couldn't connect Slack", failure)
      } finally {
        if (nativeAbort.current === controller) {
          nativeAbort.current = null
          setPending(false)
        }
      }
      return
    }
    const opened = window.open('about:blank', 'slack-managed-users', 'width=720,height=760')
    if (!opened) {
      toast.error("Couldn't verify the Slack app", { description: 'Allow pop-ups for Sim' })
      return
    }
    popup.current = opened
    setPending(true)
    try {
      const result = await startAuthorization.mutateAsync({
        organizationId,
        credentialGroupId,
        body,
      })
      if (popup.current !== opened) return
      expectedState.current = result.state
      opened.location.href = result.authorizationUrl
      /** COOP can report a live OAuth popup as closed; only the deadline expires its state. */
      authorizationTimeout.current = window.setTimeout(() => {
        if (popup.current !== opened) return
        authorizationTimeout.current = null
        opened.close()
        popup.current = null
        expectedState.current = null
        setPending(false)
        toast.error("Couldn't verify the Slack app", { description: 'Authorization expired' })
      }, AUTHORIZATION_TIMEOUT_MS)
    } catch (authorizationError) {
      if (popup.current !== opened) return
      opened.close()
      popup.current = null
      setPending(false)
      toastError("Couldn't start Slack authorization", authorizationError)
    }
  }

  if (sharedAppReady && !appSetupOpen) return null

  const needsApp = noInstalledApp && !sharedAppWithoutBot
  const checkingSetup =
    apps.isPending ||
    (sharedSetup &&
      (apps.isFetching ||
        accounts.isPending ||
        accounts.isFetching ||
        searchPolicies.isPending ||
        searchPolicies.isFetching))
  const failedSetup = apps.error
    ? apps
    : sharedSetup && searchPolicies.error
      ? searchPolicies
      : sharedSetup && accounts.error
        ? accounts
        : null
  const title = 'Set up Slack app'
  const primaryLabel = pending
    ? 'Waiting for Slack…'
    : sharedAppNeedsUpdate || (sharedAppWithoutBot && memberOption)
      ? 'Update member access'
      : 'Verify and add'
  const primaryDisabled =
    pending ||
    checkingSetup ||
    Boolean(failedSetup) ||
    (sharedAppWithoutBot && !memberOnlyCanAuthorize) ||
    !requiredScopes.length

  return (
    <>
      <ChipModal
        open={open && !appSetupOpen}
        onOpenChange={handleOpenChange}
        srTitle={title}
        size='md'
      >
        <ChipModalHeader icon={SlackIcon} onClose={() => handleOpenChange(false)}>
          {title}
        </ChipModalHeader>
        <ChipModalBody>
          {checkingSetup ? (
            <ChipModalField type='custom' title='Sim Search app'>
              <LoadingStatus>Checking the installed Slack app…</LoadingStatus>
            </ChipModalField>
          ) : failedSetup ? (
            <QueryLoadError query={failedSetup} fallback="Couldn't check the installed Slack app" />
          ) : sharedAppWithoutBot ? (
            <ChipModalField type='custom' title='Member accounts'>
              <p className='text-sm text-[var(--text-muted)]'>
                {memberAccountsMessage(
                  previousAppSetup,
                  memberOption && memberOption.status === 'active'
                )}
              </p>
            </ChipModalField>
          ) : needsApp ? (
            <ChipModalField type='custom' title='Sim Search app'>
              <p className='text-sm text-[var(--text-muted)]'>
                Not installed in your Slack workspace
              </p>
            </ChipModalField>
          ) : (
            <>
              {availableApps.length > 1 ? (
                <ChipModalField
                  type='dropdown'
                  title='Sim Search app'
                  value={selectedApp?.appId}
                  onChange={setAppId}
                  disabled={pending}
                  options={availableApps.map((app) => ({
                    value: app.appId,
                    label: app.teamName,
                    icon: SlackIcon,
                  }))}
                  placeholder='Select Slack workspace'
                  required
                />
              ) : (
                <ChipModalField type='custom' title='Sim Search app'>
                  <p className='text-sm text-[var(--text-primary)]'>
                    Installed in {selectedApp?.teamName}
                  </p>
                </ChipModalField>
              )}
              <ChipModalField type='custom' title='Member accounts'>
                <p className='text-sm text-[var(--text-muted)]'>
                  {sharedAppInstalled
                    ? sharedAppNeedsUpdate
                      ? 'Verify member permissions. Members must reconnect if the app or permissions change.'
                      : 'The Sim Search installation needs attention. Manage the app to finish setup.'
                    : 'Verify member permissions. Members must reconnect if the app or permissions change.'}
                </p>
                {selectedApp && (
                  <Chip onClick={() => setAppSetupOpen(true)} disabled={pending}>
                    Manage Sim Search app
                  </Chip>
                )}
              </ChipModalField>
            </>
          )}
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => handleOpenChange(false)}
          {...(needsApp
            ? {
                primaryAction: {
                  label: 'Install Sim Search',
                  onClick: () => setAppSetupOpen(true),
                },
              }
            : sharedAppInstalled && !sharedAppNeedsUpdate
              ? { defaultAction: 'dismiss' as const }
              : {
                  primaryAction: {
                    label: primaryLabel,
                    onClick: () => void handleSubmit(),
                    disabled: primaryDisabled,
                  },
                })}
        />
      </ChipModal>
      {open && appSetupOpen && (
        <SlackSearchSetupWizard
          organizationId={organizationId}
          installationId={selectedApp?.id}
          appId={selectedApp?.appId}
          initialName={
            apps.data?.bots.find((bot) => bot.id === selectedApp?.credentialId)?.displayName
          }
          onClose={() => setAppSetupOpen(false)}
        />
      )}
    </>
  )
}
