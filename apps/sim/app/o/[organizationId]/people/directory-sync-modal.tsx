import { useState } from 'react'
import {
  activityListClass,
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { PeopleSyncConfig, PeopleSyncStatus } from '@/lib/api/contracts/people-sync'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { countLabel } from '@/lib/core/utils/count-label'
import { DirectorySyncForm } from '@/app/o/[organizationId]/people/directory-sync-form'
import { DirectorySyncWarnings } from '@/app/o/[organizationId]/people/directory-sync-warnings'
import { IMPORT_SOURCES } from '@/app/o/[organizationId]/people/import-source'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { usePeopleSyncActions, usePeopleSyncStatus } from '@/hooks/queries/people-sync'

const SOURCES = {
  okta: IMPORT_SOURCES.okta,
  entra: IMPORT_SOURCES.entra,
  scim: IMPORT_SOURCES.directory,
} as const
const STATES = {
  scheduled: { label: 'Connected', variant: 'green' },
  syncing: { label: 'Syncing', variant: 'amber' },
  queued: { label: 'Queued', variant: 'amber' },
  failed: { label: 'Sync failed', variant: 'red' },
  paused: { label: 'Paused', variant: 'orange' },
} as const
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const PHASE_LABELS = {
  users: 'Reading people',
  relationships: 'Reading reporting lines',
  publish: 'Finishing up',
} as const

interface DirectorySyncModalProps {
  organizationId: string
  onClose: () => void
}

/**
 * "Synced 1,204 people · 12 without a manager · 3 managers not found", then what the last publish
 * kept from before or skipped, as the warnings list them.
 */
function syncSummary({
  peopleCount,
  peopleWithoutManager,
  unmatchedManagers,
  issueCounts,
}: PeopleSyncStatus) {
  const issues = [
    issueCounts.kept > 0 &&
      countLabel(
        issueCounts.kept,
        'account frozen since last sync',
        'accounts frozen since last sync'
      ),
    issueCounts.skipped > 0 &&
      countLabel(issueCounts.skipped, 'account skipped', 'accounts skipped'),
  ].filter((part): part is string => Boolean(part))
  return {
    title: [
      `Synced ${countLabel(peopleCount, 'person', 'people')}`,
      peopleWithoutManager > 0 &&
        countLabel(peopleWithoutManager, 'without a manager', 'without a manager'),
      unmatchedManagers > 0 &&
        countLabel(unmatchedManagers, 'manager not found', 'managers not found'),
    ]
      .filter(Boolean)
      .join(' · '),
    issues:
      issues.length || !(issueCounts.resolved || issueCounts.changed)
        ? issues
        : ['Other warnings in the CSV export'],
  }
}

interface SyncStatusProps {
  sync: PeopleSyncStatus
  onOpenWarnings: () => void
}
function SyncStatus({ sync, onOpenWarnings }: SyncStatusProps) {
  const paused = sync.state === 'paused'
  const { label, variant } =
    !paused && sync.retryBlocked && sync.state !== 'syncing'
      ? { label: 'Waiting to retry', variant: 'amber' as const }
      : sync.progress && sync.state === 'queued'
        ? { label: 'Refresh in progress', variant: 'blue' as const }
        : STATES[sync.state]
  const { progress } = sync
  const dates = [
    ['Last attempted', sync.lastAttemptAt],
    ['Last successful sync', sync.lastSuccessAt],
    ...(sync.lastFailedAt ? [['Last failed sync', sync.lastFailedAt]] : []),
    ...(!paused
      ? [sync.retryAt ? ['Next retry', sync.retryAt] : ['Next scheduled sync', sync.nextSyncAt]]
      : []),
  ] as const
  const summary = syncSummary(sync)
  return (
    <>
      <ChipModalField type='custom' title='Connection'>
        {() => (
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <span className='min-w-0 text-sm break-words text-[var(--text-primary)]'>
              {SOURCES[sync.source].name}
              {sync.domain && ` · ${sync.domain}`}
            </span>
            <span aria-live='polite'>
              <Badge variant={variant} dot>
                {label}
              </Badge>
            </span>
          </div>
        )}
      </ChipModalField>
      {sync.lastSuccessAt && (
        <ChipModalField type='custom' title='Last sync'>
          {() =>
            summary.issues.length ? (
              <ul className={activityListClass}>
                <ActivityRow
                  title={summary.title}
                  detail={summary.issues.join(' · ')}
                  onOpen={onOpenWarnings}
                  aria-label='Review sync warnings'
                />
              </ul>
            ) : (
              <p className='text-sm text-[var(--text-primary)]'>{summary.title}</p>
            )
          }
        </ChipModalField>
      )}
      {progress && !paused && (
        <ChipModalField type='custom' title='Current refresh'>
          {() => (
            <div aria-live='polite' className='flex flex-col gap-1 text-sm'>
              <p className='text-[var(--text-primary)]'>
                {PHASE_LABELS[progress.phase]} · {progress.usersRead.toLocaleString()} users read
              </p>
              <p className='text-[var(--text-muted)]'>The chart updates when the sync finishes</p>
            </div>
          )}
        </ChipModalField>
      )}
      <ChipModalField type='custom' title='Activity'>
        {() => (
          <dl className='flex flex-col gap-2 text-sm'>
            {dates.map(([label, value]) => (
              <div className='flex flex-wrap justify-between gap-x-3 gap-y-1' key={label}>
                <dt className='text-[var(--text-muted)]'>{label}</dt>
                <dd className='text-[var(--text-primary)]'>
                  {value ? <time dateTime={value}>{dateFormat.format(new Date(value))}</time> : '—'}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </ChipModalField>
      {sync.lastError &&
        (paused ? (
          <ChipModalDescription>Last sync error: {sync.lastError}</ChipModalDescription>
        ) : (
          <ChipModalError>{sync.lastError}</ChipModalError>
        ))}
    </>
  )
}

export function DirectorySyncModal({ organizationId, onClose }: DirectorySyncModalProps) {
  const { settingsFeatures } = useOrganizationContext()
  const { features, hosted } = useDeploymentShape()
  const canProvision = features.scim && (!hosted || settingsFeatures.hasEnterprisePlan)
  const query = usePeopleSyncStatus(organizationId)
  const actions = usePeopleSyncActions(organizationId)
  const [mode, setMode] = useState<PeopleSyncConfig['source'] | 'disconnect' | 'warnings' | null>(
    null
  )
  const status = isBlockingQueryError(query) ? undefined : query.data
  const sync = status?.sync ?? null
  const activeMode = status ? mode : null
  const goBack = () => {
    setMode(null)
    actions.reset()
  }
  if (activeMode === 'disconnect')
    return (
      <ChipConfirmModal
        open
        onOpenChange={(open) => !open && goBack()}
        title='Disconnect directory'
        text='Disconnecting removes the profile details and reporting lines supplied by this directory. Organization memberships and manually recorded profiles are kept'
        confirm={{
          label: 'Disconnect',
          pending: actions.pending,
          pendingLabel: 'Disconnecting…',
          onClick: () => actions.disconnect(goBack),
        }}
      >
        <ChipModalError>{actions.error?.message}</ChipModalError>
      </ChipConfirmModal>
    )
  if (activeMode === 'warnings' && sync)
    return (
      <DirectorySyncWarnings
        organizationId={organizationId}
        sync={sync}
        onBack={goBack}
        onClose={onClose}
      />
    )
  if (activeMode && activeMode !== 'warnings')
    return (
      <DirectorySyncForm
        key={activeMode}
        organizationId={organizationId}
        source={activeMode}
        name={SOURCES[activeMode].name}
        current={sync}
        actions={actions}
        onBack={goBack}
        onClose={onClose}
      />
    )
  const title = 'Directory sync'
  const syncing = sync?.state === 'syncing' || actions.pending
  const paused = sync?.state === 'paused'
  const waitingToRetry = Boolean(sync?.retryBlocked)
  return (
    <ChipModal open onOpenChange={(open) => !open && onClose()} srTitle={title}>
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {query.error && (
          <div className='px-2'>
            <ResourceLoadError
              message={getUserFacingErrorMessage(query.error, "Couldn't load directory connection")}
              isRetrying={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          </div>
        )}
        {query.isPending ? (
          <LoadingStatus>Loading directory connection…</LoadingStatus>
        ) : !status ? null : sync ? (
          <>
            {paused && (
              <ChipModalDescription>
                SCIM provisioning is disabled. Re-enable it in organization settings to resume
                updates.
              </ChipModalDescription>
            )}
            <SyncStatus sync={sync} onOpenWarnings={() => setMode('warnings')} />
            <div className='flex flex-wrap gap-1 px-2'>
              {sync.source !== 'scim' && (
                <Chip
                  disabled={syncing}
                  onClick={() => {
                    actions.reset()
                    setMode(sync.source)
                  }}
                >
                  Update credentials
                </Chip>
              )}
              <Chip
                disabled={actions.pending}
                onClick={() => {
                  actions.reset()
                  setMode('disconnect')
                }}
              >
                Disconnect
              </Chip>
            </div>
            {actions.action === 'run' && !paused && (
              <ChipModalDescription>
                Sync is running; you can close this window
              </ChipModalDescription>
            )}
            <ChipModalError>{actions.error?.message}</ChipModalError>
          </>
        ) : (
          <>
            <ChipModalField type='custom' title='Source'>
              {() => (
                <ul className={activityListClass}>
                  {(['okta', 'entra', 'scim'] as const).map((source) => {
                    if (source === 'scim' && !canProvision) return null
                    const { name, icon: Icon } = SOURCES[source]
                    return (
                      <ActivityRow
                        key={source}
                        title={name}
                        detail={
                          source === 'okta'
                            ? 'Connect with an API token'
                            : source === 'entra'
                              ? 'Connect with an app registration'
                              : 'Use your active provisioning connection'
                        }
                        leading={<Icon aria-hidden />}
                        onOpen={() => setMode(source)}
                        aria-label={`Connect ${name}`}
                      />
                    )
                  })}
                </ul>
              )}
            </ChipModalField>
          </>
        )}
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel='Close'
        defaultAction='none'
        primaryAction={
          sync
            ? {
                label: paused
                  ? 'Sync paused'
                  : syncing
                    ? 'Syncing…'
                    : waitingToRetry
                      ? 'Waiting to retry'
                      : sync.state === 'failed'
                        ? 'Retry sync'
                        : sync.progress
                          ? 'Continue sync'
                          : 'Sync now',
                disabled: paused || syncing || waitingToRetry,
                onClick: actions.run,
              }
            : undefined
        }
      />
    </ChipModal>
  )
}
