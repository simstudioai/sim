'use client'

import { type ReactNode, useState } from 'react'
import { Chip, ChipConfirmModal, ChipDatePicker, ChipModalError, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { getBrowserTimezone, zonedWallClock } from '@sim/utils/timezone'
import { useRouter } from 'next/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type { GleanImportSettings } from '@/lib/api/contracts/glean-import'
import { formatDay, formatDaysLeft, formatMoment } from '@/lib/core/utils/date-display'
import { RefreshFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import { RegistrationModal } from '@/app/o/[organizationId]/settings/components/glean-import/registration-modal'
import { hasShutOff } from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useGleanImportSettings,
  useRefreshGleanImport,
  useUpdateGleanImportSettings,
} from '@/hooks/queries/glean-import'
import { useRemoveOrganizationAccountMcpProvider } from '@/hooks/queries/organization-accounts'

/** A day picked without a time lasts to its end: Glean is still on for most of it. */
const END_OF_DAY = 'T23:59'

interface SetupViewProps {
  organizationId: string
  tabs: ReactNode
}

/** How an admin turns the import on for everyone, says when it ends, and stops it. */
export function SetupView({ organizationId, tabs }: SetupViewProps) {
  const query = useGleanImportSettings(organizationId)
  if (query.data) {
    return (
      <LoadedSetup
        organizationId={organizationId}
        settings={query.data}
        tabs={
          <>
            {tabs}
            <RefreshFailed queries={[query]} />
          </>
        }
      />
    )
  }
  return (
    <SettingsPanel>
      {tabs}
      {query.isError ? (
        <SettingsQueryErrorState
          variant='inline'
          error={query.error}
          fallback="Couldn't load the setup"
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SettingsEmptyState variant='inline'>Loading the setup</SettingsEmptyState>
      )}
    </SettingsPanel>
  )
}

interface LoadedSetupProps extends SetupViewProps {
  settings: GleanImportSettings
}

function LoadedSetup({ organizationId, settings, tabs }: LoadedSetupProps) {
  const router = useRouter()
  const update = useUpdateGleanImportSettings(organizationId)
  const remove = useRemoveOrganizationAccountMcpProvider()
  const refresh = useRefreshGleanImport(organizationId)
  const [draft, setDraft] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'register' | 'remove' | 'pause' | null>(null)
  const saved = settings.shutoffAt
    ? zonedWallClock(new Date(settings.shutoffAt), getBrowserTimezone())
    : ''
  const shutoff = draft ?? saved
  const isDirty = draft !== null && draft !== saved
  const isPast = isDirty && new Date(shutoff) <= new Date()
  const isOver = !isDirty && hasShutOff(settings, new Date())
  useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked: update.isPending,
    onDiscard: () => setDraft(null),
  })

  const saveShutoff = () =>
    update.mutate(
      { shutoffAt: new Date(shutoff).toISOString() },
      {
        onSuccess: () => {
          setDraft(null)
          /** The first date is what makes the server show members this page. */
          if (!settings.shutoffAt) router.refresh()
        },
        onError: (error) => toast.error(getErrorMessage(error, "Couldn't save the date")),
      }
    )

  const describeShutoff = () => {
    if (shutoff === '') return 'In your time zone.'
    if (isPast) return 'That time has passed.'
    if (isOver) return `Glean shut off on ${formatMoment(shutoff)} your time.`
    return `${formatMoment(shutoff)} your time, ${formatDaysLeft(shutoff)}. The last daily import starts 4 hours before this time.`
  }

  const closeDialog = () => {
    if (!update.isPending && !remove.isPending) setDialog(null)
  }

  return (
    <>
      <SettingsPanel
        actions={saveDiscardActions({
          dirty: isDirty,
          saving: update.isPending && isDirty,
          onSave: saveShutoff,
          onDiscard: () => setDraft(null),
          saveDisabled: isPast,
          saveTooltip: isPast ? 'Choose a time that has not passed' : undefined,
        })}
      >
        {tabs}
        <SettingsSection label='Glean connection'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <p className='min-w-0 flex-1 basis-[260px] text-pretty text-[var(--text-body)] text-sm'>
              {settings.registered
                ? 'Registered. Members can sign in to Glean from here.'
                : "Register the OAuth client your Glean admin made for Sim. Members can't connect until you do."}
            </p>
            {settings.registered ? (
              <Chip
                onClick={() => {
                  remove.reset()
                  setDialog('remove')
                }}
              >
                Remove
              </Chip>
            ) : (
              <Chip variant='primary' onClick={() => setDialog('register')}>
                Register Glean
              </Chip>
            )}
          </div>
        </SettingsSection>
        <SettingsSection label='Glean shuts off'>
          <div
            role='group'
            aria-label='Glean shuts off'
            className='flex flex-wrap items-center gap-x-4 gap-y-2'
          >
            <ChipDatePicker
              value={shutoff}
              onChange={(value) => setDraft(value.includes('T') ? value : `${value}${END_OF_DAY}`)}
              showTime
              placeholder='Choose the date and time'
              disabled={update.isPending}
            />
            <p className='min-w-0 flex-1 basis-[260px] text-pretty text-[var(--text-muted)] text-caption'>
              {describeShutoff()}
            </p>
          </div>
        </SettingsSection>
        {settings.shutoffAt && !isOver && (settings.registered || settings.paused) && (
          <SettingsSection label='Importing'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <p className='min-w-0 flex-1 basis-[260px] text-pretty text-[var(--text-body)] text-sm'>
                {settings.paused
                  ? `Paused for everyone${settings.pausedAt ? ` since ${formatDay(settings.pausedAt)}` : ''}. If no admin paused it, Glean rejected the registration: remove it, register it again, then resume.`
                  : 'On for everyone.'}
              </p>
              {settings.paused ? (
                <Chip
                  variant='primary'
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(
                      { paused: false },
                      {
                        onError: (error) =>
                          toast.error(getErrorMessage(error, "Couldn't resume importing")),
                      }
                    )
                  }
                >
                  Resume importing
                </Chip>
              ) : (
                <Chip
                  onClick={() => {
                    update.reset()
                    setDialog('pause')
                  }}
                >
                  Pause importing
                </Chip>
              )}
            </div>
          </SettingsSection>
        )}
      </SettingsPanel>
      {dialog === 'register' && (
        <RegistrationModal
          organizationId={organizationId}
          onClose={() => setDialog(null)}
          onRegistered={() => void refresh()}
        />
      )}
      <ChipConfirmModal
        open={dialog === 'remove'}
        onOpenChange={closeDialog}
        title='Remove the Glean connection'
        text='Everyone is signed out of Glean, and importing stops until you register it again and they reconnect. What they imported stays.'
        confirm={{
          label: 'Remove',
          pendingLabel: 'Removing',
          pending: remove.isPending,
          onClick: () =>
            remove.mutate(
              { organizationId, connectorId: 'glean' },
              {
                onSuccess: () => {
                  setDialog(null)
                  void refresh()
                },
              }
            ),
        }}
      >
        <ChipModalError>{remove.error?.message}</ChipModalError>
      </ChipConfirmModal>
      <ChipConfirmModal
        open={dialog === 'pause'}
        onOpenChange={closeDialog}
        title='Pause importing'
        text='Every import in your organization stops where it is, and nobody can start one. They carry on when you resume.'
        confirm={{
          label: 'Pause',
          pendingLabel: 'Pausing',
          pending: update.isPending,
          variant: 'primary',
          onClick: () => update.mutate({ paused: true }, { onSuccess: () => setDialog(null) }),
        }}
      >
        <ChipModalError>{update.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
