'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Chip, ChipModalTabs, toast } from '@sim/emcn'
import { CircleAlert, CirclePause } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError } from '@/lib/api/client/errors'
import type { GleanImport as GleanImportState } from '@/lib/api/contracts/glean-import'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ChooseView } from '@/app/o/[organizationId]/settings/components/glean-import/choose-view'
import { ConnectModal } from '@/app/o/[organizationId]/settings/components/glean-import/connect-modal'
import { ConnectView } from '@/app/o/[organizationId]/settings/components/glean-import/connect-view'
import { describeRunError } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { DisconnectGlean } from '@/app/o/[organizationId]/settings/components/glean-import/disconnect-glean'
import {
  LoadFailed,
  Notice,
  RefreshFailed,
} from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import {
  ImportingView,
  ScanningView,
} from '@/app/o/[organizationId]/settings/components/glean-import/progress-view'
import { ReportView } from '@/app/o/[organizationId]/settings/components/glean-import/report-view'
import {
  gleanImportScreen,
  isSignInRefused,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { gleanImportViewParam } from '@/app/o/[organizationId]/settings/components/glean-import/search-params'
import { SetupView } from '@/app/o/[organizationId]/settings/components/glean-import/setup-view'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  isRunGoing,
  itemsAsOf,
  useGleanImport,
  useGleanImportReport,
  useIsSavingGleanImportSelection,
  useRefreshGleanImport,
  useStartGleanImportPreview,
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
    <ChipModalTabs
      aria-label='Import'
      tabs={ADMIN_TABS}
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
  if (query.data) {
    return (
      <LoadedImport organizationId={organizationId} query={query} state={query.data} tabs={tabs} />
    )
  }
  return (
    <SettingsPanel>
      {tabs}
      {query.isError ? (
        <LoadFailed
          message="Couldn't load your import"
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SettingsEmptyState variant='inline'>Loading your import</SettingsEmptyState>
      )}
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
  const preview = useStartGleanImportPreview(organizationId)
  const start = useStartGleanImportRun(organizationId)
  const isSaving = useIsSavingGleanImportSelection(organizationId)
  const [isConnectOpen, setIsConnectOpen] = useState(false)
  /** Read when a sign-in ends, which can be minutes after the dialog was closed. */
  const isConnectOpenRef = useRef(false)
  /** Which sign-in counts. One that was canceled can still end, and then changes nothing here. */
  const attemptRef = useRef(0)
  /** They just signed in to Glean, and what that was for has yet to start. */
  const [isSignedInAnew, setIsSignedInAnew] = useState(false)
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
  const loads = [
    query,
    ...(isConnectingWithheld ? [] : [accounts]),
    ...(showsReport ? [reportQuery] : []),
  ]
  /** The page's whole content, so this is the one thing to say about what did not load. */
  const isReportMissing = showsReport && reportQuery.isError && !reportQuery.data
  const isGoing = isRunGoing(run)
  /** On, and registered: what is missing is at most the person's own sign-in. */
  const canConnect = state.enabled && state.connection !== 'not_registered'
  const canReadGlean = state.enabled && state.connection === 'connected' && !isGoing
  /**
   * Nothing starts before every tick is saved, or it would go by the ones before. Nor while the
   * counts are still those of the run before, which is not what would come over.
   */
  const canStart =
    canReadGlean &&
    !isSaving &&
    !start.isPending &&
    !preview.isPending &&
    !(showsReport && reportQuery.isPlaceholderData)
  const server = accounts.data?.credentialGroup?.mcpServers.find(
    ({ managedConnectorId }) => managedConnectorId === 'glean'
  )
  const own = accounts.data?.viewerMcpAccounts?.find(
    ({ mcpServerId }) => mcpServerId === server?.id
  )

  const lookThrough = () =>
    preview.mutate(undefined, {
      onError: (error) => toast.error(getErrorMessage(error, "Couldn't look through your Glean")),
    })

  /** A lapsed account is signed in to again by name: Sim refuses a second one beside it. */
  const isConnecting = connectNew.isPending || reconnect.isPending
  const connectError = connectNew.error ?? reconnect.error
  const signIn = async () => {
    if (!server) return
    attemptRef.current += 1
    const attempt = attemptRef.current
    const isCanceled = () => attemptRef.current !== attempt
    setIsSignedInAnew(false)
    connectNew.reset()
    reconnect.reset()
    try {
      if (own) await reconnect.mutateAsync(own.credentialId)
      else await connectNew.mutateAsync({ organizationId, mcpServerId: server.id })
    } catch (error) {
      /** Glean may have let them in just before. */
      if (isCanceled()) void refresh()
      else if (!isConnectOpenRef.current) {
        toast.error(getErrorMessage(error, "Glean didn't connect"))
      }
      return
    }
    if (!isCanceled()) {
      changeConnectOpen(false)
      setIsSignedInAnew(true)
      setSignedInAfter(run?.id ?? null)
    }
    await refresh()
  }

  const cancelSignIn = () => {
    attemptRef.current += 1
    setIsSignedInAnew(false)
    connectNew.cancel()
    reconnect.cancel()
    changeConnectOpen(false)
  }

  const openConnect = () => {
    if (!isConnecting) {
      connectNew.reset()
      reconnect.reset()
    }
    changeConnectOpen(true)
  }

  const startRun = (body: Parameters<typeof start.mutate>[0]) =>
    start.mutate(body, {
      onSuccess: ({ run: going }) => {
        /** The server answers with whatever is already going, which may not be what was asked. */
        if (going.trigger === 'preview' || (body.action === 'retry' && going.trigger !== 'retry')) {
          toast.info('Sim is already looking through your Glean. Try again when it finishes.')
        }
      },
      onError: (error) => toast.error(getErrorMessage(error, "Couldn't start the import")),
    })

  /** Read since, and not only shown: a reading that failed leaves what was there before. */
  const isFresh = !query.isError && query.fetchStatus === 'idle' && state.connection === 'connected'
  const isSettling = isSaving || (showsReport && reportQuery.isPlaceholderData)
  /**
   * Carries on once the page has read that they are connected, and has saved what they chose while
   * signing in. Someone who has imported gets what was held back, unless they only sync by hand.
   */
  useEffect(() => {
    if (!isSignedInAnew || !isFresh || (canReadGlean && isSettling)) return
    setIsSignedInAnew(false)
    if (!canStart) return
    if (state.firstImportedAt === null) lookThrough()
    else if (state.keepImporting) startRun({ action: 'import' })
  }, [isSignedInAnew, isFresh, canReadGlean, isSettling])

  const account = own && (
    <DisconnectGlean organizationId={organizationId} credentialId={own.credentialId} />
  )

  const runError = describeRunError(run)
  const isRefused = isSignInRefused(state) && run?.id !== signedInAfter
  const reconnects = isRefused || state.connection === 'needs_reauth'
  const notices = (
    <>
      {!isReportMissing && <RefreshFailed queries={loads} />}
      {!state.enabled && screen !== 'off' && (
        <Notice tone='neutral' icon={CirclePause}>
          {isGoing
            ? 'Importing from Glean is turned off for your organization. Yours carries on from here if an admin turns it back on.'
            : 'Importing from Glean is turned off for your organization, so nothing new comes over. What you imported stays in Sim.'}
        </Notice>
      )}
      {canConnect && screen !== 'connect' && (isRefused || state.connection !== 'connected') && (
        <Notice
          tone='warning'
          icon={CircleAlert}
          action={
            <Chip variant='border' onClick={openConnect} disabled={!server}>
              {reconnects ? 'Reconnect Glean' : 'Connect Glean'}
            </Chip>
          }
        >
          {isRefused
            ? "Glean didn't accept your sign-in last time, so nothing new came over. Reconnect Glean if you haven't since."
            : reconnects
              ? 'Your Glean sign-in ended, so nothing new is coming over.'
              : 'Glean is disconnected, so nothing new is coming over.'}
        </Notice>
      )}
      {runError && state.enabled && (
        <Notice
          tone='error'
          icon={CircleAlert}
          action={
            canStart &&
            /** On the report, only another run finds out whether this is the right person now. */
            (run?.error !== 'different_glean_person' || screen === 'report') && (
              <Chip
                variant='border'
                onClick={() =>
                  run?.trigger === 'preview' ? lookThrough() : startRun({ action: 'import' })
                }
              >
                Try again
              </Chip>
            )
          }
        >
          {runError}
        </Notice>
      )}
      {screen === 'report' && state.enabled && state.connection === 'not_registered' && (
        <Notice tone='warning' icon={CircleAlert}>
          Glean isn't set up for your organization right now, so nothing new is coming over.
        </Notice>
      )}
      {isConnectingWithheld && canConnect && (
        <Notice tone='warning' icon={CircleAlert}>
          Your organization doesn't let you connect accounts, so you can't connect or disconnect
          Glean. An admin can change this in Permission groups.
        </Notice>
      )}
      {accounts.isError &&
        !accounts.data &&
        !isConnectingWithheld &&
        canConnect &&
        !isReportMissing && (
          <Notice
            tone='error'
            icon={CircleAlert}
            action={
              <Chip
                variant='border'
                onClick={() => void accounts.refetch()}
                disabled={accounts.isFetching}
              >
                Try again
              </Chip>
            }
          >
            Couldn't load your Glean connection, so you can't connect or disconnect right now.
          </Notice>
        )}
    </>
  )

  const actions: SettingsAction[] = !canConnect
    ? []
    : screen === 'choose'
      ? [
          {
            id: 'look-again',
            text: 'Look again',
            onSelect: lookThrough,
            disabled: !canStart,
            tooltip: 'Check Glean for anything new to choose from',
          },
        ]
      : screen === 'report'
        ? [
            {
              text: 'Sync',
              variant: 'primary',
              onSelect: () => startRun({ action: 'import' }),
              disabled: !canStart,
            },
          ]
        : []

  const body = () => {
    if (screen === 'unavailable') {
      return (
        <SettingsEmptyState variant='inline'>
          Importing from Glean isn't set up for your organization yet.
        </SettingsEmptyState>
      )
    }
    if (screen === 'off') {
      return (
        <div className='flex items-start justify-between gap-4'>
          <p className='text-pretty text-[var(--text-muted)] text-sm'>
            Importing from Glean is turned off for your organization. An admin can turn it on.
          </p>
          {account}
        </div>
      )
    }
    if (screen === 'connect') {
      return (
        <ConnectView
          sections={sections}
          action={{
            label: state.connection === 'needs_reauth' ? 'Reconnect Glean' : 'Connect Glean',
            onSelect: openConnect,
            disabled: !server,
          }}
          account={account}
        />
      )
    }
    if (screen === 'start') {
      return (
        <ConnectView
          sections={sections}
          action={{
            label: 'Look through my Glean',
            onSelect: lookThrough,
            disabled: !canStart,
          }}
          account={account}
        />
      )
    }
    if (screen === 'scanning' && run)
      return <ScanningView run={run} sections={sections} account={account} />
    if (!reportQuery.data) {
      return reportQuery.isError ? (
        <LoadFailed
          message="Couldn't load your items"
          isRetrying={loads.some(({ isFetching }) => isFetching)}
          onRetry={() => {
            for (const load of loads) if (load.isError) void load.refetch()
          }}
        />
      ) : (
        <SettingsEmptyState variant='inline'>Loading your items</SettingsEmptyState>
      )
    }
    if (screen === 'importing' && run) {
      return (
        <ImportingView run={run} sections={sections} report={reportQuery.data} account={account} />
      )
    }
    if (screen === 'choose') {
      return (
        <ChooseView
          organizationId={organizationId}
          state={state}
          report={reportQuery.data}
          asOf={asOf}
          account={account}
          isStarting={start.isPending}
          canStart={canStart}
          onImport={() => startRun({ action: 'import' })}
        />
      )
    }
    return (
      <ReportView
        organizationId={organizationId}
        state={state}
        report={reportQuery.data}
        asOf={asOf}
        account={account}
        onRetry={canStart ? (ids) => startRun({ action: 'retry', ids }) : null}
      />
    )
  }

  return (
    <>
      <SettingsPanel actions={actions}>
        {tabs}
        {notices}
        {body()}
      </SettingsPanel>
      <ConnectModal
        open={isConnectOpen}
        onOpenChange={changeConnectOpen}
        sections={sections}
        isConnecting={isConnecting}
        error={connectError?.message}
        onConnect={() => void signIn()}
        onCancel={cancelSignIn}
      />
    </>
  )
}
