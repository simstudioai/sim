'use client'

import { useState } from 'react'
import { Badge, ChipConfirmModal, EmptyLine, Switch, toast } from '@sim/emcn'
import { Play, Zap } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { DataDrain } from '@/lib/api/contracts/data-drains'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
  const {
    data: runs,
    isPending: runsPending,
    isPlaceholderData: runsArePlaceholder,
  } = useDataDrainRuns(organizationId, drain.id, RECENT_RUN_LIMIT)
  // Defensive: the runs query keeps previous data, which would read as another
  // drain's history if this view ever renders without a per-drain key.
  const runsLoading = runsPending || runsArePlaceholder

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
      toast.error("Couldn't update drain", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  const handleRunNow = async () => {
    try {
      await runDrain.mutateAsync({ organizationId, drainId: drain.id })
      toast.success('Run queued')
    } catch (error) {
      toast.error("Couldn't run drain", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  const handleTest = async () => {
    try {
      await testDrain.mutateAsync({ organizationId, drainId: drain.id })
      toast.success('Connection test passed')
    } catch (error) {
      toast.error("Couldn't connect to the destination", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  const handleConfirmDelete = async () => {
    await deleteDrain.mutateAsync({ organizationId, drainId: drain.id })
    onBack()
  }

  const actions: SettingsAction[] = [
    {
      label: 'Run now',
      icon: Play,
      onSelect: handleRunNow,
      disabled: !drain.enabled || runDrain.isPending,
      disabledReason: drain.enabled ? undefined : 'Enable the drain to run it',
    },
    {
      label: 'Test connection',
      icon: Zap,
      onSelect: handleTest,
      disabled: testDrain.isPending,
    },
    deleteAction(() => setShowDeleteConfirm(true), { disabled: deleteDrain.isPending }),
  ]

  return (
    <>
      <SettingsPanel back={{ onSelect: onBack }} title={drain.name} actions={actions}>
        <div className='flex flex-col gap-6'>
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

          {!runsLoading && (
            <SettingsSection label='Recent runs'>
              <ActivityLog
                entries={(runs ?? []).map((run) => ({
                  id: run.id,
                  timestamp: formatDateTime(new Date(run.startedAt)),
                  event: (
                    <Badge variant={RUN_STATUS_VARIANT[run.status]} dot>
                      {RUN_STATUS_LABELS[run.status]}
                    </Badge>
                  ),
                  description: RUN_TRIGGER_LABELS[run.trigger],
                  actor: `${run.rowsExported.toLocaleString()} rows · ${formatFileSize(run.bytesWritten)}`,
                  details: run.error ? (
                    <span className='break-words text-[var(--text-error)]'>{run.error}</span>
                  ) : undefined,
                }))}
                emptyState={<EmptyLine>No runs yet</EmptyLine>}
              />
            </SettingsSection>
          )}
        </div>
      </SettingsPanel>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title='Delete drain'
        text={['This permanently deletes ', { text: drain.name, bold: true }]}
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
