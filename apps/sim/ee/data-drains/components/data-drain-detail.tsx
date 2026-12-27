'use client'

import { useState } from 'react'
import { Badge, ChipConfirmModal, EmptyLine, Switch, toast } from '@sim/emcn'
import { PlayOutline, Zap } from '@sim/emcn/icons'
import { formatCount, formatDateTime } from '@sim/utils/formatting'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsField } from '@/components/settings/settings-field'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type { DataDrain } from '@/lib/api/contracts/data-drains'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import {
  useDataDrainRuns,
  useDeleteDataDrain,
  useRunDataDrainNow,
  useTestDataDrain,
  useUpdateDataDrain,
} from '@/ee/data-drains/hooks/data-drains'
import { CADENCE_LABELS, DESTINATION_LABELS, SOURCE_LABELS } from '@/ee/data-drains/labels'

const RECENT_RUN_LIMIT = 10

/** Rendered generically so a new destination's config needs no formatter. */
function formatConfigValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

/** Config keys carrying these read as initialisms, not words. */
const CONFIG_KEY_ACRONYMS: Record<string, string> = {
  id: 'ID',
  url: 'URL',
  json: 'JSON',
  api: 'API',
}

/**
 * `forcePathStyle` → `Force path style`, `accessKeyId` → `Access key ID`. Sentence
 * case so a new destination field needs no per-key label map.
 */
function humanizeConfigKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((word) => CONFIG_KEY_ACRONYMS[word] ?? word)
  const [first = '', ...rest] = words
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ')
}

interface DataDrainDetailProps {
  organizationId: string
  drain: DataDrain
  onBack: () => void
}

/**
 * Full-page data drain detail rendered as a settings detail sub-view: a back
 * chip, the drain's actions (Run now / Test connection / Delete), its resolved
 * configuration, and recent run history. Only the enabled toggle is editable —
 * destination credentials are never returned, so changing one means recreating
 * the drain.
 */
export function DataDrainDetail({ organizationId, drain, onBack }: DataDrainDetailProps) {
  const updateDrain = useUpdateDataDrain()
  const deleteDrain = useDeleteDataDrain()
  const runDrain = useRunDataDrainNow()
  const testDrain = useTestDataDrain()
  const runsQuery = useDataDrainRuns(organizationId, drain.id, RECENT_RUN_LIMIT)
  // Defensive: the runs query keeps previous data, which would read as another
  // drain's history if this view ever renders without a per-drain key.
  const runs = runsQuery.isPlaceholderData ? undefined : readableData(runsQuery)

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  const handleToggleEnabled = async () => {
    try {
      await updateDrain.mutateAsync({
        organizationId,
        drainId: drain.id,
        body: { enabled: !drain.enabled },
      })
      toast.success(drain.enabled ? 'Drain disabled' : 'Drain enabled')
    } catch (error) {
      toastError("Couldn't update drain", error)
    }
  }

  const handleRunNow = async () => {
    try {
      await runDrain.mutateAsync({ organizationId, drainId: drain.id })
      toast.success('Run queued')
    } catch (error) {
      toastError("Couldn't run drain", error)
    }
  }

  const handleTest = async () => {
    try {
      await testDrain.mutateAsync({ organizationId, drainId: drain.id })
      toast.success('Connection test passed')
    } catch (error) {
      toastError("Couldn't connect to the destination", error)
    }
  }

  const handleConfirmDelete = async () => {
    await deleteDrain.mutateAsync({ organizationId, drainId: drain.id })
    onBack()
    toast.success('Drain deleted')
  }

  const actions: SettingsAction[] = [
    {
      label: 'Run now',
      icon: PlayOutline,
      onSelect: handleRunNow,
      disabled: !drain.enabled || runDrain.isPending,
      disabledReason: !drain.enabled
        ? 'Enable the drain to run it'
        : runDrain.isPending
          ? 'The drain is running'
          : undefined,
    },
    {
      label: 'Test connection',
      icon: Zap,
      onSelect: handleTest,
      disabled: testDrain.isPending,
      disabledReason: testDrain.isPending ? 'Testing the connection' : undefined,
    },
    deleteAction(() => setShowDeleteConfirm(true), {
      disabled: deleteDrain.isPending,
      disabledReason: deleteDrain.isPending ? 'Deleting the drain' : undefined,
    }),
  ]

  return (
    <>
      <SettingsPanel back={{ onSelect: onBack }} title={drain.name} actions={actions}>
        <SettingsSection label='Status'>
          <SettingsRow label='Enabled' htmlFor='data-drain-enabled'>
            <Switch
              id='data-drain-enabled'
              checked={drain.enabled}
              onCheckedChange={handleToggleEnabled}
              disabled={updateDrain.isPending}
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection label='Schedule'>
          <SettingsField label='Source'>{SOURCE_LABELS[drain.source]}</SettingsField>
          <SettingsField label='Cadence'>{CADENCE_LABELS[drain.scheduleCadence]}</SettingsField>
          <SettingsField label='Last run'>
            {drain.lastRunAt ? formatDateTime(new Date(drain.lastRunAt)) : 'Never'}
          </SettingsField>
          <SettingsField label='Last success'>
            {drain.lastSuccessAt ? formatDateTime(new Date(drain.lastSuccessAt)) : 'Never'}
          </SettingsField>
        </SettingsSection>

        <SettingsSection label='Destination'>
          <SettingsField label='Type'>{DESTINATION_LABELS[drain.destinationType]}</SettingsField>
          {Object.entries(drain.destinationConfig).map(([key, value]) => (
            <SettingsField key={key} label={humanizeConfigKey(key)} breakAll>
              {formatConfigValue(value)}
            </SettingsField>
          ))}
        </SettingsSection>

        {runsQuery.error && (
          <QueryLoadError query={runsQuery} fallback="Couldn't load recent runs" />
        )}
        {runs && (
          <SettingsSection label='Recent runs'>
            <ActivityLog
              entries={runs.map((run) => ({
                id: run.id,
                timestamp: formatDateTime(new Date(run.startedAt)),
                event: (
                  <Badge variant={RUN_STATUS_VARIANT[run.status]} dot>
                    {RUN_STATUS_LABELS[run.status]}
                  </Badge>
                ),
                description: RUN_TRIGGER_LABELS[run.trigger],
                actor: `${formatCount(run.rowsExported)} rows · ${formatFileSize(run.bytesWritten)}`,
                details: run.error ? (
                  <span className='break-words text-[var(--text-error)]'>{run.error}</span>
                ) : undefined,
              }))}
              emptyState={<EmptyLine>No runs yet</EmptyLine>}
            />
          </SettingsSection>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title={`Delete ${drain.name}`}
        text='This cannot be undone'
        confirm={{ label: 'Delete', pendingLabel: 'Deleting…', onClick: handleConfirmDelete }}
      />
    </>
  )
}

const RUN_STATUS_LABELS = {
  success: 'Success',
  failed: 'Failed',
  running: 'Running',
} as const

const RUN_TRIGGER_LABELS = {
  cron: 'Scheduled',
  manual: 'Manual',
} as const

const RUN_STATUS_VARIANT = {
  success: 'green',
  failed: 'red',
  running: 'blue',
} as const
