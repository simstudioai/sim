'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Banner, ChipTabs, EmptyLine } from '@sim/emcn'
import { Plus, RefreshCw, Search, Upload } from '@sim/emcn/icons'
import { useQueryState } from 'nuqs'
import { QueryLoadError, ResourceLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import {
  getUserFacingErrorMessage,
  isApiClientError,
  isBlockingQueryError,
  readableData,
} from '@/lib/api/client/errors'
import type {
  GleanImport as GleanImportState,
  StartGleanImportRunBody,
} from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  ChooseView,
  firstImportChoice,
} from '@/app/o/[organizationId]/settings/components/glean-import/choose-view'
import { ConnectModal } from '@/app/o/[organizationId]/settings/components/glean-import/connect-modal'
import { ConnectView } from '@/app/o/[organizationId]/settings/components/glean-import/connect-view'
import { describeRunError } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { DisconnectGlean } from '@/app/o/[organizationId]/settings/components/glean-import/disconnect-glean'
import {
  ImportingView,
  ScanningView,
} from '@/app/o/[organizationId]/settings/components/glean-import/progress-view'
import { RefreshFailed } from '@/app/o/[organizationId]/settings/components/glean-import/refresh-failed'
import { ReportView } from '@/app/o/[organizationId]/settings/components/glean-import/report-view'
import {
  gleanImportScreen,
  isSignInRefused,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { gleanImportViewParam } from '@/app/o/[organizationId]/settings/components/glean-import/search-params'
import { SetupView } from '@/app/o/[organizationId]/settings/components/glean-import/setup-view'
import {
  isRunGoing,
  itemsAsOf,
  useGleanImport,
  useGleanImportReport,
  useIsSavingGleanImportSelection,
  useRefreshGleanImport,
  useStartGleanImportRun,
} from '@/hooks/queries/glean-import'
import {
  useConnectOrganizationAccount,
  useOrganizationAccounts,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'

interface GleanImportProps {
  organizationId: string
}

const ADMIN_TABS = [
  { value: 'import', label: 'My import' },
  { value: 'setup', label: 'Setup' },
]

/** Importing from Glean: a person's own, and for admins the organization's setup beside it. */
export function GleanImport({ organizationId }: GleanImportProps) {
  const { viewer } = useOrganizationContext()
  const [view, setView] = useQueryState(gleanImportViewParam.key, gleanImportViewParam.parser)
  const isSetup = viewer.isAdmin && view === 'setup'
  const tabs = viewer.isAdmin && (
    <ChipTabs
      aria-label='Import'
      options={ADMIN_TABS}
      value={isSetup ? 'setup' : 'import'}
      onChange={(value) => void setView(value === 'setup' ? 'setup' : null)}
    />
  )
  return isSetup ? (
    <SetupView
      organizationId={organizationId}
      tabs={tabs}
      onOpenOwnImport={() => void setView(null)}
    />
  ) : (
    <OwnImport organizationId={organizationId} tabs={tabs} />
  )
}

interface OwnImportProps extends GleanImportProps {
  tabs: ReactNode
}

/** A person's import from Glean, from connecting to the report. */
function OwnImport({ organizationId, tabs }: OwnImportProps) {
  const query = useGleanImport(organizationId)
  const state = readableData(query)
  if (state) {
    return <LoadedImport organizationId={organizationId} query={query} state={state} tabs={tabs} />
  }
  return (
    <SettingsPanel tabs={tabs}>
      {query.isError ? <QueryLoadError query={query} fallback="Couldn't load import" /> : null}
    </SettingsPanel>
  )
}

interface LoadedImportProps extends OwnImportProps {
  query: ReturnType<typeof useGleanImport>
  state: GleanImportState
}

function LoadedImport({ organizationId, query, state, tabs }: LoadedImportProps) {
  const { latestRun: run } = state
  const asOf = itemsAsOf(run)
  const accounts = useOrganizationAccounts(organizationId)
  const refresh = useRefreshGleanImport(organizationId)
  const connectNew = useConnectOrganizationAccount()
  const reconnect = useReconnectPersonalOrganizationAccount()
  const start = useStartGleanImportRun(organizationId)
  const isSaving = useIsSavingGleanImportSelection(organizationId)
  const [isConnectOpen, setIsConnectOpen] = useState(false)
  /** Read when a sign-in ends, which can be minutes after the dialog was closed. */
  const isConnectOpenRef = useRef(false)
  /**
   * Goes up once they are signed in, cancel or leave. A sign-in from before that can still end, and
   * then changes nothing here.
   */
  const roundRef = useRef(0)
  const [connectError, setConnectError] = useState<string | null>(null)
  /** When they just signed in to Glean, until what that was for has started. */
  const [signedInAt, setSignedInAt] = useState<number | null>(null)
  /** The run they last signed in after, whose refusal of the sign-in before says nothing now. */
  const [signedInAfter, setSignedInAfter] = useState<string | null>(null)
  const changeConnectOpen = (open: boolean) => {
    isConnectOpenRef.current = open
    setIsConnectOpen(open)
  }

  const screen = gleanImportScreen(state)
  const sections = sectionsOf(state)
  const showsReport = screen === 'choose' || screen === 'importing' || screen === 'report'
  const reportQuery = useGleanImportReport(organizationId, asOf, { enabled: showsReport })
  /** A permission group can withhold accounts, which trying again would not change. */
  const isConnectingWithheld = isApiClientError(accounts.error) && accounts.error.status === 403
  const accountsData = readableData(accounts)
  const loads = [
    query,
    ...(isConnectingWithheld ? [] : [accounts]),
    ...(showsReport ? [reportQuery] : []),
  ]
  /** The page's whole content, so this is the one thing to say about what did not load. */
  const isReportMissing = showsReport && isBlockingQueryError(reportQuery)
  const report = readableData(reportQuery)
  const isGoing = isRunGoing(run)
  /** On, and registered: what is missing is at most the person's own sign-in. */
  const canConnect = state.enabled && state.connection !== 'not_registered'
  const canReadGlean = state.enabled && state.connection === 'connected' && !isGoing
  /**
   * Nothing starts before every choice is saved, or it would go by the ones before. Nor while the
   * counts are still those of the run before, which is not what would come over.
   */
  const canStart =
    canReadGlean && !isSaving && !start.isPending && !(showsReport && reportQuery.isPlaceholderData)
  const startBlockedReason = canStart
    ? undefined
    : isGoing
      ? 'An import is already running'
      : isSaving || start.isPending
        ? 'Wait for the current change to finish'
        : canReadGlean
          ? "Counts haven't loaded"
          : state.connection === 'needs_reauth'
            ? 'Reconnect Glean first'
            : 'Connect Glean first'
  const server = accountsData?.credentialGroup?.mcpServers.find(
    ({ managedConnectorId }) => managedConnectorId === 'glean'
  )
  const own = accountsData?.viewerMcpAccounts?.find(({ mcpServerId }) => mcpServerId === server?.id)
  const connectBlockedReason = server
    ? undefined
    : isConnectingWithheld
      ? "Your organization doesn't let you connect accounts"
      : accountsData
        ? 'Ask your admin to set up Glean'
        : "Accounts haven't loaded"

  const startRun = (body: StartGleanImportRunBody) =>
    start.mutate(body, {
      onError: (error) =>
        toastError(
          body.action === 'preview' ? "Couldn't preview Glean import" : "Couldn't start import",
          error
        ),
    })
  const lookThrough = () => startRun({ action: 'preview' })

  /** A lapsed account is signed in to again by name: Sim refuses a second one beside it. */
  const isConnecting = connectNew.isPending || reconnect.isPending
  const signIn = async () => {
    if (!server) return
    const round = roundRef.current
    const isOver = () => roundRef.current !== round
    setSignedInAt(null)
    setConnectError(null)
    try {
      if (own) await reconnect.mutateAsync(own.credentialId)
      else await connectNew.mutateAsync({ organizationId, mcpServerId: server.id })
    } catch (error) {
      // Glean may have let them in just before.
      if (isOver()) void refresh()
      else if (isConnectOpenRef.current)
        setConnectError(getUserFacingErrorMessage(error, "Couldn't connect Glean"))
      else toastError("Couldn't connect Glean", error)
      return
    }
    if (!isOver()) {
      roundRef.current += 1
      changeConnectOpen(false)
      setSignedInAt(Date.now())
      setSignedInAfter(run?.id ?? null)
    }
    await refresh()
  }

  const cancelSignIn = () => {
    roundRef.current += 1
    setSignedInAt(null)
    connectNew.cancel()
    reconnect.cancel()
    changeConnectOpen(false)
  }

  const openConnect = () => {
    setConnectError(null)
    changeConnectOpen(true)
  }

  /** Read since, and not only shown: a reading that failed leaves what was there before. */
  const isFresh =
    signedInAt !== null &&
    query.dataUpdatedAt >= signedInAt &&
    !query.isError &&
    query.fetchStatus === 'idle' &&
    state.connection === 'connected'
  const isSettling = isSaving || (showsReport && reportQuery.isPlaceholderData)
  // Carries on once the page has read that they are connected, and has saved what they chose while
  // signing in. Someone who has imported gets what was held back, unless they only sync by hand.
  useEffect(() => {
    if (!isFresh || (canReadGlean && isSettling)) return
    setSignedInAt(null)
    if (!canStart) return
    if (state.firstImportedAt === null) lookThrough()
    else if (state.keepImporting) startRun({ action: 'import' })
  }, [isFresh, canReadGlean, isSettling])
  useEffect(
    () => () => {
      roundRef.current += 1
    },
    []
  )

  const account = own && (
    <DisconnectGlean organizationId={organizationId} credentialId={own.credentialId} />
  )

  const runError = describeRunError(run)
  const isRefused = isSignInRefused(state) && run?.id !== signedInAfter
  const reconnects = isRefused || state.connection === 'needs_reauth'
  /** On the report, only another run finds out whether this is the right person now. */
  const canRetryRun = canStart && (run?.error !== 'different_glean_person' || screen === 'report')
  const notices = (
    <>
      {!isReportMissing && <RefreshFailed queries={loads} />}
      {runError && state.enabled && (
        <Banner
          role='status'
          variant='destructive'
          text={runError}
          actionLabel={canRetryRun ? 'Try again' : undefined}
          onAction={
            canRetryRun
              ? () => (run?.trigger === 'preview' ? lookThrough() : startRun({ action: 'import' }))
              : undefined
          }
        />
      )}
      {!state.enabled && screen !== 'off' && (
        <Banner
          role='status'
          text={
            isGoing
              ? 'Importing from Glean is turned off for your organization. Yours carries on from here if an admin turns it back on'
              : 'Importing from Glean is turned off for your organization, so nothing new comes over. What you imported stays in Sim'
          }
        />
      )}
      {canConnect && screen !== 'connect' && (isRefused || state.connection !== 'connected') && (
        <Banner
          role='status'
          text={
            isRefused
              ? "Glean didn't accept your sign-in last time, so nothing new came over. Reconnect Glean if you haven't since"
              : reconnects
                ? 'Your Glean sign-in ended, so nothing new is coming over'
                : 'Glean is disconnected, so nothing new is coming over'
          }
          actionLabel={reconnects ? 'Reconnect Glean' : 'Connect Glean'}
          onAction={openConnect}
          actionDisabled={!server}
          actionDisabledReason={connectBlockedReason}
        />
      )}
      {screen === 'report' && state.enabled && state.connection === 'not_registered' && (
        <Banner
          role='status'
          text="Glean isn't set up for your organization right now, so nothing new is coming over"
        />
      )}
      {isConnectingWithheld && canConnect && (
        <Banner
          role='status'
          text="Your organization doesn't let you connect accounts, so you can't connect or disconnect Glean. An admin can change this in Permission groups"
        />
      )}
      {accounts.isError &&
        !accountsData &&
        !isConnectingWithheld &&
        canConnect &&
        !isReportMissing && (
          <QueryLoadError query={accounts} fallback="Couldn't load Glean connection" />
        )}
    </>
  )

  const firstImport = screen === 'choose' && report ? firstImportChoice(state, report) : null
  const actions: SettingsAction[] = [
    ...(!canConnect
      ? []
      : screen === 'choose'
        ? [
            {
              id: 'look-again',
              label: 'Look again',
              icon: RefreshCw,
              onSelect: lookThrough,
              disabled: !canStart,
              disabledReason: startBlockedReason,
            },
          ]
        : screen === 'report'
          ? [
              {
                label: 'Sync',
                icon: RefreshCw,
                variant: 'primary' as const,
                onSelect: () => startRun({ action: 'import' }),
                disabled: !canStart,
                disabledReason: startBlockedReason,
              },
            ]
          : []),
    ...(screen === 'connect'
      ? [
          {
            id: 'connect',
            label: state.connection === 'needs_reauth' ? 'Reconnect Glean' : 'Connect Glean',
            icon: state.connection === 'needs_reauth' ? RefreshCw : Plus,
            variant: 'primary' as const,
            onSelect: openConnect,
            disabled: !server,
            disabledReason: connectBlockedReason,
          },
        ]
      : screen === 'start'
        ? [
            {
              id: 'look-through',
              label: 'Look through my Glean',
              icon: Search,
              variant: 'primary' as const,
              onSelect: lookThrough,
              disabled: !canStart,
              disabledReason: startBlockedReason,
            },
          ]
        : []),
    ...(firstImport
      ? [
          {
            id: 'import',
            label:
              start.isPending && start.variables.action === 'import'
                ? 'Starting…'
                : firstImport.total > 0
                  ? `Import ${countLabel(firstImport.total, 'item')}`
                  : firstImport.takesNew
                    ? 'Import only new items'
                    : 'Import',
            icon: Upload,
            variant: 'primary' as const,
            onSelect: () => startRun({ action: 'import' }),
            disabled: !canStart || (firstImport.total === 0 && !firstImport.takesNew),
            disabledReason:
              startBlockedReason ??
              (firstImport.total === 0 && !firstImport.takesNew ? 'Nothing to import' : undefined),
          },
        ]
      : []),
  ]

  const body = () => {
    if (screen === 'unavailable') {
      return <SettingsList empty="Importing from Glean isn't set up for your organization yet" />
    }
    if (screen === 'off') {
      const off = `Importing from Glean is off${tabs ? ' — turn it on in Setup' : ' — an admin can turn it on'}`
      return account ? (
        <SettingsSection label='Your import' actions={account}>
          <EmptyLine>{off}</EmptyLine>
        </SettingsSection>
      ) : (
        <SettingsList empty={off} />
      )
    }
    if (screen === 'connect' || screen === 'start') {
      return <ConnectView sections={sections} account={account} />
    }
    if (screen === 'scanning' && run)
      return <ScanningView run={run} sections={sections} account={account} />
    if (!report) {
      return reportQuery.isError ? (
        <ResourceLoadError
          message="Couldn't load items"
          isRetrying={loads.some(({ isFetching }) => isFetching)}
          onRetry={() => {
            for (const load of loads) if (load.isError) void load.refetch()
          }}
        />
      ) : null
    }
    if (screen === 'importing' && run) {
      return <ImportingView run={run} sections={sections} report={report} account={account} />
    }
    if (screen === 'choose') {
      return (
        <ChooseView
          organizationId={organizationId}
          state={state}
          report={report}
          asOf={asOf}
          account={account}
        />
      )
    }
    return (
      <ReportView
        organizationId={organizationId}
        state={state}
        report={report}
        asOf={asOf}
        account={account}
        onRetry={canReadGlean ? (ids) => startRun({ action: 'retry', itemIds: ids }) : null}
        retryBlockedReason={startBlockedReason}
      />
    )
  }

  return (
    <>
      <SettingsPanel actions={actions} tabs={tabs}>
        {notices}
        {body()}
      </SettingsPanel>
      <ConnectModal
        open={isConnectOpen}
        onOpenChange={changeConnectOpen}
        sections={sections}
        isConnecting={isConnecting}
        error={connectError}
        onConnect={() => void signIn()}
        onCancel={cancelSignIn}
      />
    </>
  )
}
