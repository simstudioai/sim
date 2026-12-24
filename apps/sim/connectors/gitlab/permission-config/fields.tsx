'use client'

import { Chip, ChipModalField, ChipSwitch } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { countLabel } from '@/lib/core/utils/count-label'
import type { GitLabCsvKind } from '@/connectors/gitlab/permission-config/types'
import type { GitLabPermissionForm } from '@/connectors/gitlab/permission-config/use-permission-form'
import { type DiscoveryWait, useDiscoveryProgress } from '@/hooks/queries/kb/connectors'

const TABS = [
  { value: 'administrator', label: 'Administrator token' },
  { value: 'csv', label: 'Non-admin token' },
] as const
const FILES = {
  userMapping: {
    title: 'User mapping',
    filename: 'gitlab-users.csv',
    template: 'user_id,email\n123,alice@example.com\n',
  },
  projectPermissions: {
    title: 'Project permissions',
    filename: 'gitlab-project-permissions.csv',
    template: 'project_path,user_id\ngroup/project,123\n',
  },
} as const

interface GitLabPermissionFieldsProps {
  form: GitLabPermissionForm
  disabled?: boolean
}

export function GitLabPermissionTabs({ form, disabled }: GitLabPermissionFieldsProps) {
  return (
    <fieldset disabled={disabled} className='mx-2 border-0 p-0'>
      <ChipSwitch
        className='shrink-0'
        options={TABS}
        value={form.mode}
        aria-label='GitLab token type'
        onChange={(value) => {
          if (!disabled && (value === 'administrator' || value === 'csv')) form.setMode(value)
        }}
      />
    </fieldset>
  )
}

interface DiscoveryProgressProps {
  wait: DiscoveryWait
}

function DiscoveryProgress({ wait }: DiscoveryProgressProps) {
  const progress = useDiscoveryProgress(wait)
  return (
    <div className='flex items-center gap-2 px-2'>
      <p role='status' className='text-caption text-[var(--text-muted)]'>
        Discovering GitLab projects… {progress && formatCount(progress.projects)}
        {progress?.total !== undefined ? ` of ${formatCount(progress.total)}` : ''} listed. Keep
        this page open to finish saving.
      </p>
      <Chip type='button' onClick={() => wait.controller.abort()}>
        Stop waiting
      </Chip>
    </div>
  )
}

export function GitLabPermissionUploads({ form, disabled }: GitLabPermissionFieldsProps) {
  if (form.mode !== 'csv' && !form.discovery) return null
  return (
    <>
      {form.discovery ? (
        <DiscoveryProgress wait={form.discovery} />
      ) : (
        <p className='px-2 text-caption text-[var(--text-muted)]'>
          Update these files when access changes. Confidential issues are excluded.
          {form.filesOptional &&
            ' Leave both empty to upload permissions later. Nobody gets access until then.'}
        </p>
      )}
      {form.mode === 'csv' &&
        (['userMapping', 'projectPermissions'] as const).map((kind) => (
          <GitLabCsvFile key={kind} kind={kind} form={form} disabled={disabled} />
        ))}
    </>
  )
}

interface GitLabCsvFileProps extends GitLabPermissionFieldsProps {
  kind: GitLabCsvKind
}

function GitLabCsvFile({ kind, form, disabled }: GitLabCsvFileProps) {
  const definition = FILES[kind]
  const selected = form.files[kind]
  const saved = form.saved?.[kind]
  const filename = selected?.upload?.filename ?? saved?.filename
  const count = selected?.rowCount ?? saved?.rowCount
  const downloadTemplate = () => {
    const link = document.createElement('a')
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(definition.template)}`
    link.download = definition.filename
    link.click()
  }
  return (
    <ChipModalField
      type='file'
      title={definition.title}
      titleActions={
        <Chip
          onClick={downloadTemplate}
          aria-label={`Download ${definition.title.toLowerCase()} template`}
        >
          Download template
        </Chip>
      }
      required={!form.filesOptional}
      accept='.csv,text/csv'
      disabled={disabled}
      loading={selected?.loading}
      label={selected?.loading ? 'Validating…' : (filename ?? 'Drop CSV or click to upload')}
      error={selected?.error ?? (kind === 'projectPermissions' ? form.uploadError : undefined)}
      description={
        filename &&
        count !== undefined &&
        !selected?.loading &&
        !(selected?.upload && form.uploadError)
          ? `${countLabel(count, 'row')} · ${selected?.upload ? 'Ready to save' : 'Saved'}`
          : undefined
      }
      onChange={(files) => {
        if (files[0]) void form.selectFile(kind, files[0])
      }}
    />
  )
}
