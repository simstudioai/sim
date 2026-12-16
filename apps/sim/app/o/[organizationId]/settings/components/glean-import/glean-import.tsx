'use client'

import { type ReactNode, useRef, useState } from 'react'
import { Chip, ChipModalTabs, toast } from '@sim/emcn'
import { CircleAlert, CirclePause } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { GleanImport as GleanImportState } from '@/lib/api/contracts/glean-import'
import { formatDay } from '@/lib/core/utils/date-display'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ChooseView } from '@/app/o/[organizationId]/settings/components/glean-import/choose-view'
import { ConnectModal } from '@/app/o/[organizationId]/settings/components/glean-import/connect-modal'
import { ConnectView } from '@/app/o/[organizationId]/settings/components/glean-import/connect-view'
import { describeRunError } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { DisconnectGlean } from '@/app/o/[organizationId]/settings/components/glean-import/disconnect-glean'
import {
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
  hasShutOff,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { gleanImportViewParam } from '@/app/o/[organizationId]/settings/components/glean-import/search-params'
import { SetupView } from '@/app/o/[organizationId]/settings/components/glean-import/setup-view'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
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
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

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
  const requestLeave = useSettingsDirtyStore((store) => store.requestLeave)
  const isSetup = viewer.isAdmin && view === 'setup'
  const tabs = viewer.isAdmin && (
    <ChipModalTabs
      aria-label='Import from Glean'
      tabs={ADMIN_TABS}
      value={isSetup ? 'setup' : 'import'}
      onChange={(value) => requestLeave(() => void setView(value === 'setup' ? 'setup' : null))}
    />
  )
  return isSetup ? (
    <SetupView organizationId={organizationId} tabs={tabs} />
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
        <SettingsQueryErrorState
          variant='inline'
          error={query.error}
          fallback="Couldn't load your import"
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
  const changeConnectOpen = (open: boolean) => {
    isConnectOpenRef.current = open
    setIsConnectOpen(open)
  }

  const now = new Date()
  const screen = gleanImportScreen(state, now)
  const showsReport = screen === 'choose' || screen === 'importing' || screen === 'report'
  const reportQuery = useGleanImportReport(organizationId, asOf, { enabled: showsReport })
  const isOver = hasShutOff(state, now)
  const isGoing = isRunGoing(run)
  /** What needs Glean works only for someone signed in to a Glean that is on and not paused. */
  const canReadGlean =
    state.available && !isOver && !state.paused && state.connection === 'connected' && !isGoing
  /** Nothing starts before every tick is saved, or it would go by the ones before. */
  const canStart = canReadGlean && !isSaving && !start.isPending && !preview.isPending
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
    connectNew.reset()
    reconnect.reset()
    try {
      if (own) await reconnect.mutateAsync(own.credentialId)
      else await connectNew.mutateAsync({ organizationId, mcpServerId: server.id })
    } catch (error) {
      if (!isConnectOpenRef.current) {
        toast.error(getErrorMessage(error, "Glean didn't connect"))
      }
      return
    }
    changeConnectOpen(false)
    await refresh()
    if (state.firstImportedAt === null) lookThrough()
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

  const account = own && !isOver && (
    <DisconnectGlean organizationId={organizationId} credentialId={own.credentialId} />
  )

  const runError = describeRunError(run)
  const notices = (
    <>
      <RefreshFailed queries={showsReport ? [query, accounts, reportQuery] : [query, accounts]} />
      {state.paused && !isOver && (
        <Notice tone='neutral' icon={CirclePause}>
          An admin has paused importing from Glean. Yours goes on by itself when they resume it.
        </Notice>
      )}
      {screen !== 'connect' && !isOver && state.available && state.connection !== 'connected' && (
        <Notice
          tone='warning'
          icon={CircleAlert}
          action={
            <Chip variant='border' onClick={openConnect} disabled={!server}>
              {state.connection === 'needs_reauth' ? 'Reconnect Glean' : 'Connect Glean'}
            </Chip>
          }
        >
          {state.connection === 'needs_reauth'
            ? 'Your Glean sign-in ended, so nothing new is coming over.'
            : 'Glean is disconnected, so nothing new is coming over.'}
        </Notice>
      )}
      {runError && !isOver && (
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
      {screen === 'report' && !state.available && !isOver && (
        <Notice tone='warning' icon={CircleAlert}>
          Glean isn't set up for your organization right now, so nothing new is coming over.
        </Notice>
      )}
      {accounts.isError && !accounts.data && state.available && !isOver && (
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
      {isOver && screen === 'report' && state.shutoffAt && (
        <Notice tone='neutral' icon={CircleAlert}>
          Glean shut off on {formatDay(state.shutoffAt)}. What you imported isn't affected.
        </Notice>
      )}
    </>
  )

  const actions: SettingsAction[] =
    isOver || !state.available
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
    if (screen === 'closed') {
      return (
        <SettingsEmptyState variant='inline'>
          Glean has shut off, so nothing more can be imported.
        </SettingsEmptyState>
      )
    }
    if (screen === 'connect') {
      return (
        <ConnectView
          shutoffAt={state.shutoffAt}
          action={{
            label: state.connection === 'needs_reauth' ? 'Reconnect Glean' : 'Connect Glean',
            onSelect: openConnect,
            disabled: !server || state.paused,
          }}
          account={account}
        />
      )
    }
    if (screen === 'start') {
      return (
        <ConnectView
          shutoffAt={state.shutoffAt}
          action={{
            label: 'Look through my Glean',
            onSelect: lookThrough,
            disabled: !canStart,
          }}
          account={account}
        />
      )
    }
    if (screen === 'scanning' && run) return <ScanningView run={run} account={account} />
    if (!reportQuery.data) {
      return reportQuery.isError ? (
        <SettingsQueryErrorState
          variant='inline'
          error={reportQuery.error}
          fallback="Couldn't load your items"
          isRetrying={reportQuery.isFetching}
          onRetry={() => void reportQuery.refetch()}
        />
      ) : (
        <SettingsEmptyState variant='inline'>Loading your items</SettingsEmptyState>
      )
    }
    if (screen === 'importing' && run) {
      return <ImportingView run={run} report={reportQuery.data} account={account} />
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
        isOver={isOver}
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
        shutoffAt={state.shutoffAt}
        isConnecting={isConnecting}
        error={connectError?.message}
        onConnect={() => void signIn()}
      />
    </>
  )
}
