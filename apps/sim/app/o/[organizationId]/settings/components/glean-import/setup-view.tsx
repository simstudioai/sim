'use client'

import { type ReactNode, useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipModalError,
  Label,
  Switch,
  toast,
} from '@sim/emcn'
import { CircleAlert } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type {
  GleanImportSettings,
  UpdateGleanImportSettingsBody,
} from '@/lib/api/contracts/glean-import'
import {
  describeInterval,
  IMPORT_INTERVALS,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import {
  LoadFailed,
  Notice,
  RefreshFailed,
} from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import { OrganizationContent } from '@/app/o/[organizationId]/settings/components/glean-import/organization-content'
import { RegistrationModal } from '@/app/o/[organizationId]/settings/components/glean-import/registration-modal'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useGleanImportSettings,
  useGleanOrganizationImport,
  useRefreshGleanImport,
  useUpdateGleanImportSettings,
} from '@/hooks/queries/glean-import'
import { useRemoveOrganizationAccountMcpProvider } from '@/hooks/queries/organization-accounts'

interface SetupViewProps {
  organizationId: string
  tabs: ReactNode
  onOpenOwnImport: () => void
}

/** How an admin connects the organization's Glean, turns importing on and says how often it runs. */
export function SetupView({ organizationId, tabs, onOpenOwnImport }: SetupViewProps) {
  const query = useGleanImportSettings(organizationId)
  const organizationImport = useGleanOrganizationImport(organizationId)
  if (query.data) {
    return (
      <LoadedSetup
        organizationId={organizationId}
        settings={query.data}
        organizationImport={organizationImport}
        isOutdated={query.isError}
        onOpenOwnImport={onOpenOwnImport}
        tabs={
          <>
            {tabs}
            <RefreshFailed queries={[query, organizationImport]} />
          </>
        }
      />
    )
  }
  return (
    <SettingsPanel>
      {tabs}
      {query.isError ? (
        <LoadFailed
          message="Couldn't load the setup"
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SettingsEmptyState variant='inline'>Loading the setup</SettingsEmptyState>
      )}
    </SettingsPanel>
  )
}

interface SetupRowProps {
  title: string
  /** The control's ID, where pressing the title should work it. */
  htmlFor?: string
  detail: string
  children: ReactNode
}

/** One thing to set about Glean, with its control at the end. */
function SetupRow({ title, htmlFor, detail, children }: SetupRowProps) {
  return (
    <li className='flex items-center justify-between gap-4 border-[var(--border)] border-b px-3 py-3 last:border-b-0'>
      <div className='flex min-w-0 flex-col gap-1'>
        <Label htmlFor={htmlFor}>{title}</Label>
        <p className='text-pretty text-[var(--text-muted)] text-caption'>{detail}</p>
      </div>
      <div className='shrink-0'>{children}</div>
    </li>
  )
}

interface LoadedSetupProps extends SetupViewProps {
  organizationImport: ReturnType<typeof useGleanOrganizationImport>
  /** The settings shown are from before, since they could not be loaded again. */
  isOutdated: boolean
  settings: GleanImportSettings
}

function LoadedSetup({
  organizationId,
  settings,
  organizationImport,
  isOutdated,
  tabs,
  onOpenOwnImport,
}: LoadedSetupProps) {
  const router = useRouter()
  const update = useUpdateGleanImportSettings(organizationId)
  const remove = useRemoveOrganizationAccountMcpProvider()
  const refresh = useRefreshGleanImport(organizationId)
  const [dialog, setDialog] = useState<'register' | 'remove' | 'off' | null>(null)
  const { registered, enabled, syncIntervalMinutes, personalWorkspacesEnabled } = settings
  const interval = String(syncIntervalMinutes)
  const intervals = IMPORT_INTERVALS.map(({ minutes, label }) => ({
    value: String(minutes),
    label,
  }))
  const isOffered = intervals.some(({ value }) => value === interval)

  const save = (body: UpdateGleanImportSettingsBody) =>
    update.mutate(body, {
      onSuccess: () => {
        setDialog(null)
        /** The server decides who sees this page in their settings by whether it was set up. */
        if (body.enabled !== undefined) router.refresh()
      },
      onError: (error) => {
        /** The dialog that turns importing off shows its own error. */
        if (body.enabled !== false) toast.error(getErrorMessage(error, "Couldn't save the setup"))
      },
    })

  const describeImporting = () => {
    if (enabled && !registered) {
      return "On, but Glean isn't set up, so nobody can sign in or import yet."
    }
    if (enabled) return 'On. Each member chooses what to bring over from their own Glean.'
    return registered
      ? 'Off. Nobody can import, and what came over before stays in Sim.'
      : 'Off. Set up Glean first.'
  }

  const closeDialog = () => {
    if (!update.isPending && !remove.isPending) setDialog(null)
  }

  return (
    <>
      <SettingsPanel>
        {tabs}
        <SettingsSection label='Glean'>
          <ul className='rounded-lg border border-[var(--border)]'>
            <SetupRow
              title='Connection'
              detail={
                registered
                  ? 'Glean is set up. Members can sign in with their own account.'
                  : "Add the details your Glean admin created for Sim. Members can't sign in until you do."
              }
            >
              {registered ? (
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
                  Set up Glean
                </Chip>
              )}
            </SetupRow>
            <SetupRow
              title='Import into Sim'
              htmlFor='glean-import-enabled'
              detail={describeImporting()}
            >
              <Switch
                id='glean-import-enabled'
                checked={enabled}
                disabled={update.isPending || (!registered && !enabled)}
                onCheckedChange={(checked) => {
                  if (checked) return save({ enabled: true })
                  update.reset()
                  setDialog('off')
                }}
              />
            </SetupRow>
            <SetupRow
              title='How often'
              detail='New and changed items come over by themselves. Members can also sync when they want to.'
            >
              <ChipDropdown
                matchTriggerWidth={false}
                align='end'
                options={
                  isOffered
                    ? intervals
                    : [
                        { value: interval, label: describeInterval(syncIntervalMinutes) },
                        ...intervals,
                      ]
                }
                value={interval}
                disabled={update.isPending}
                onChange={(value) => save({ syncIntervalMinutes: Number(value) })}
                aria-label='How often to import'
              />
            </SetupRow>
          </ul>
          {enabled && !personalWorkspacesEnabled && (
            <div className='mt-3'>
              <Notice tone='warning' icon={CircleAlert}>
                Personal workspaces are turned off for your organization, so documents, project
                files, agents, chats and projects only come over for members who already have one.
                Ask Sim to turn them on. Everything else comes over for everyone.
              </Notice>
            </div>
          )}
        </SettingsSection>
        {/* Otherwise the notice above already says that the page did not load. */}
        {!(isOutdated && organizationImport.isLoadingError) && (
          <OrganizationContent
            organizationId={organizationId}
            query={organizationImport}
            onOpenOwnImport={onOpenOwnImport}
          />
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
        text='Everyone is signed out of Glean, and importing stops until you set it up again and they reconnect. What they imported stays.'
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
        open={dialog === 'off'}
        onOpenChange={closeDialog}
        title='Turn off importing'
        text='Every import stops where it is, and nobody can start one. What came over stays in Sim, and imports carry on if you turn it back on. Nobody is signed out of Glean. To sign everyone out, remove the Glean connection.'
        confirm={{
          label: 'Turn off',
          pendingLabel: 'Turning off',
          pending: update.isPending,
          variant: 'primary',
          onClick: () => save({ enabled: false }),
        }}
      >
        <ChipModalError>{update.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
