'use client'

import { type ReactNode, useState } from 'react'
import { Chip, ChipConfirmModal, ChipModalError, ChipModalTabs, toast } from '@sim/emcn'
import { ArrowLeft, CircleAlert, CirclePause } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { GleanImport as GleanImportState } from '@/lib/api/contracts/glean-import'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ChooseView } from '@/app/o/[organizationId]/settings/components/glean-import/choose-view'
import { ConnectModal } from '@/app/o/[organizationId]/settings/components/glean-import/connect-modal'
import { ConnectView } from '@/app/o/[organizationId]/settings/components/glean-import/connect-view'
import {
  describeRunError,
  formatDay,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { Notice } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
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
  useRefreshGleanImport,
  useStartGleanImportPreview,
  useStartGleanImportRun,
} from '@/hooks/queries/glean-import'
import {
  useConnectOrganizationAccount,
  useDisconnectPersonalOrganizationAccount,
  useOrganizationAccounts,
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
      aria-label='Import from Glean'
      tabs={ADMIN_TABS}
      value={isSetup ? 'setup' : 'import'}
      onChange={(value) => void setView(value === 'setup' ? 'setup' : null)}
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
    return <LoadedImport organizationId={organizationId} state={query.data} tabs={tabs} />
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
  state: GleanImportState
}

function LoadedImport({ organizationId, state, tabs }: LoadedImportProps) {
  const [view, setView] = useQueryState(gleanImportViewParam.key, gleanImportViewParam.parser)
  const { latestRun: run } = state
  const asOf = itemsAsOf(run)
  const reportQuery = useGleanImportReport(organizationId, asOf)
  const accounts = useOrganizationAccounts(organizationId)
  const refresh = useRefreshGleanImport(organizationId)
  const connect = useConnectOrganizationAccount()
  const disconnect = useDisconnectPersonalOrganizationAccount()
  const preview = useStartGleanImportPreview(organizationId)
  const start = useStartGleanImportRun(organizationId)
  const [isConnectOpen, setIsConnectOpen] = useState(false)
  const [isDisconnectOpen, setIsDisconnectOpen] = useState(false)

  const now = new Date()
  const screen = gleanImportScreen(state, now)
  const isOver = hasShutOff(state, now)
  const isGoing = isRunGoing(run)
  /** What needs Glean works only for someone signed in to a Glean that is on and not paused. */
  const canReadGlean =
    state.available && !isOver && !state.paused && state.connection === 'connected' && !isGoing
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

  const signIn = async () => {
    if (!server) return
    try {
      await connect.mutateAsync({ organizationId, mcpServerId: server.id })
    } catch {
      return
    }
    setIsConnectOpen(false)
    await refresh()
    if (state.firstImportedAt === null) lookThrough()
  }

  const openConnect = () => {
    connect.reset()
    setIsConnectOpen(true)
  }

  const startRun = (body: Parameters<typeof start.mutate>[0]) =>
    start.mutate(body, {
      onSuccess: ({ run: going }) => {
        /** The server answers with whatever is already going, which may not be what was asked. */
        if (going.trigger === 'preview' || (body.action === 'retry' && going.trigger !== 'retry')) {
          toast.info('Sim is already looking through your Glean. Try again when it finishes.')
          return
        }
        void setView(null, { history: 'replace' })
      },
      onError: (error) => toast.error(getErrorMessage(error, "Couldn't start the import")),
    })

  const account = own && !isOver && (
    <div className='flex min-w-0 items-center gap-2'>
      <span className='truncate text-[var(--text-muted)] text-caption max-sm:hidden'>
        {own.displayName}
      </span>
      <Chip
        onClick={() => {
          disconnect.reset()
          setIsDisconnectOpen(true)
        }}
      >
        Disconnect
      </Chip>
    </div>
  )

  const isChoosing = screen === 'choose' || (screen === 'report' && view === 'choose' && !isOver)
  const runError = describeRunError(run)
  const needsSignIn = screen !== 'connect' && screen !== 'unavailable' && screen !== 'closed'
  const notices = (
    <>
      {state.paused && !isOver && (
        <Notice tone='neutral' icon={CirclePause}>
          An admin has paused importing from Glean. Yours goes on by itself when they resume it.
        </Notice>
      )}
      {needsSignIn && !isOver && state.connection !== 'connected' && state.available && (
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
            canReadGlean && (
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
      {isOver && screen === 'report' && state.shutoffAt && (
        <Notice tone='neutral' icon={CircleAlert}>
          Glean shut off on {formatDay(state.shutoffAt)}. What you imported stays in Sim.
        </Notice>
      )}
    </>
  )

  const actions: SettingsAction[] =
    isOver || !state.available
      ? []
      : isChoosing
        ? [
            {
              id: 'look-again',
              text: 'Look again',
              onSelect: lookThrough,
              disabled: !canReadGlean || preview.isPending,
              tooltip: 'Check Glean for anything new to choose from',
            },
          ]
        : screen === 'report'
          ? [
              { text: 'Choose what comes over', onSelect: () => void setView('choose') },
              {
                text: 'Check now',
                variant: 'primary',
                onSelect: () => startRun({ action: 'import' }),
                disabled: !canReadGlean || start.isPending,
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
            disabled: !canReadGlean || preview.isPending,
          }}
        />
      )
    }
    if (screen === 'scanning' && run) return <ScanningView run={run} />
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
      return <ImportingView run={run} report={reportQuery.data} />
    }
    if (isChoosing) {
      return (
        <ChooseView
          organizationId={organizationId}
          state={state}
          report={reportQuery.data}
          asOf={asOf}
          account={account}
          isStarting={start.isPending || isGoing}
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
        onRetry={
          canReadGlean && !start.isPending ? (ids) => startRun({ action: 'retry', ids }) : null
        }
      />
    )
  }

  const content = (
    <>
      {notices}
      {body()}
    </>
  )

  return (
    <>
      {screen === 'report' && isChoosing ? (
        <SettingsPanel
          back={{
            text: 'Import from Glean',
            icon: ArrowLeft,
            onSelect: () => void setView(null, { history: 'replace' }),
          }}
          title='Choose what comes over'
          actions={actions}
        >
          {content}
        </SettingsPanel>
      ) : (
        <SettingsPanel actions={actions}>
          {tabs}
          {content}
        </SettingsPanel>
      )}
      <ConnectModal
        open={isConnectOpen}
        onOpenChange={setIsConnectOpen}
        shutoffAt={state.shutoffAt}
        isConnecting={connect.isPending}
        error={connect.error?.message}
        onConnect={() => void signIn()}
      />
      {own && (
        <ChipConfirmModal
          open={isDisconnectOpen}
          onOpenChange={(open) => {
            if (!disconnect.isPending) setIsDisconnectOpen(open)
          }}
          title='Disconnect Glean'
          text='Sim signs out of your Glean and stops importing from it. Everything already imported stays in Sim.'
          confirm={{
            label: 'Disconnect',
            pendingLabel: 'Disconnecting',
            pending: disconnect.isPending,
            onClick: () =>
              disconnect.mutate(
                { credentialId: own.credentialId, organizationId },
                {
                  onSuccess: () => {
                    setIsDisconnectOpen(false)
                    void refresh()
                  },
                }
              ),
          }}
        >
          <ChipModalError>{disconnect.error?.message}</ChipModalError>
        </ChipConfirmModal>
      )}
    </>
  )
}
