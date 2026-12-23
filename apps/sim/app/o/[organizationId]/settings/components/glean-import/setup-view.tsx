'use client'

import { type ReactNode, useState } from 'react'
import { Chip, ChipConfirmModal, ChipDropdown, Switch } from '@sim/emcn'
import { CircleAlert, Trash } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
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
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useGleanImportSettings,
  useGleanOrganizationImport,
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
  const settings = readableData(query)
  if (settings) {
    return (
      <LoadedSetup
        organizationId={organizationId}
        settings={settings}
        organizationImport={organizationImport}
        query={query}
        onOpenOwnImport={onOpenOwnImport}
        tabs={tabs}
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
      ) : null}
    </SettingsPanel>
  )
}

interface LoadedSetupProps extends SetupViewProps {
  query: ReturnType<typeof useGleanImportSettings>
  organizationImport: ReturnType<typeof useGleanOrganizationImport>
  settings: GleanImportSettings
}

function LoadedSetup({
  organizationId,
  query,
  settings,
  organizationImport,
  tabs,
  onOpenOwnImport,
}: LoadedSetupProps) {
  const router = useRouter()
  const update = useUpdateGleanImportSettings(organizationId)
  const remove = useRemoveOrganizationAccountMcpProvider()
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
      // The server decides who sees this page in their settings by whether it was set up.
      onSuccess: () => {
        if (body.enabled !== undefined) router.refresh()
      },
      onError: (error) => toastError("Couldn't save the setup", error),
    })

  const describeImporting = () => {
    if (enabled && !registered) {
      return "Glean isn't set up, so nobody can sign in or import yet"
    }
    if (!enabled && !registered) return 'Set up Glean first'
    return undefined
  }

  const closeDialog = () => setDialog(null)

  return (
    <>
      <SettingsPanel>
        {tabs}
        <RefreshFailed queries={[query, organizationImport]} />
        <SettingsSection label='Glean'>
          <SettingsRow
            label='Connection'
            description={registered ? undefined : "Members can't sign in until Glean is set up"}
          >
            {registered ? (
              <Chip
                variant='border-shadow'
                leftIcon={Trash}
                destructiveHover
                onClick={() => setDialog('remove')}
              >
                Remove
              </Chip>
            ) : (
              <Chip variant='border-shadow' onClick={() => setDialog('register')}>
                Set up Glean
              </Chip>
            )}
          </SettingsRow>
          <SettingsRow
            label='Import into Sim'
            htmlFor='glean-import-enabled'
            description={describeImporting()}
          >
            <Switch
              id='glean-import-enabled'
              checked={enabled}
              disabled={update.isPending || (!registered && !enabled)}
              onCheckedChange={(checked) => {
                if (checked) return save({ enabled: true })
                setDialog('off')
              }}
            />
          </SettingsRow>
          <SettingsRow label='How often'>
            <div className='w-45'>
              <ChipDropdown
                align='start'
                fullWidth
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
            </div>
          </SettingsRow>
        </SettingsSection>
        {enabled && !personalWorkspacesEnabled && (
          <Notice icon={CircleAlert}>
            Personal workspaces are turned off for your organization, so documents, project files,
            agents, chats and projects only come over for members who already have one. Contact
            support to turn them on. Everything else comes over for everyone.
          </Notice>
        )}
        {/* Otherwise the notice above already says that the page did not load. */}
        {!(query.isError && organizationImport.isLoadingError) && (
          <OrganizationContent
            organizationId={organizationId}
            query={organizationImport}
            onOpenOwnImport={onOpenOwnImport}
          />
        )}
      </SettingsPanel>
      {dialog === 'register' && (
        <RegistrationModal organizationId={organizationId} onClose={() => setDialog(null)} />
      )}
      <ChipConfirmModal
        open={dialog === 'remove'}
        onOpenChange={closeDialog}
        title='Remove Glean connection'
        text='Everyone is signed out of Glean, and importing stops until you set it up again and they reconnect. What they imported stays'
        confirm={{
          label: 'Remove',
          pendingLabel: 'Removing…',
          onClick: () => remove.mutateAsync({ organizationId, connectorId: 'glean' }),
        }}
      />
      <ChipConfirmModal
        open={dialog === 'off'}
        onOpenChange={closeDialog}
        title='Turn off importing'
        text='Every import stops, and nobody can start one. What came over stays in Sim, and imports resume when you turn it back on. Members stay signed in to Glean; remove the Glean connection to sign them out'
        confirm={{
          label: 'Turn off',
          pendingLabel: 'Turning off…',
          variant: 'primary',
          onClick: async () => {
            await update.mutateAsync({ enabled: false })
            router.refresh()
          },
        }}
      />
    </>
  )
}
