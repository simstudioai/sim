'use client'

import { Button } from '@sim/emcn/button'
import { FileField } from '@sim/emcn/field/file-field'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { ActionRow, Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  type DiscoveryWait,
  GITLAB_CSV_FILES,
  GITLAB_TOKEN_TABS,
  type GitLabPermissionForm,
  useDiscoveryProgress,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { saveFile } from '@/app/(product)/_lib/data/search-sources'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

interface GitLabFieldsProps {
  form: GitLabPermissionForm
  disabled?: boolean
}

export function GitLabTokenTabs({ form, disabled }: GitLabFieldsProps) {
  return (
    <ToggleGroup
      label='GitLab token type'
      value={form.mode}
      options={GITLAB_TOKEN_TABS.map((tab) => ({ ...tab, disabled }))}
      onSelect={(value) => {
        if (!disabled) form.setMode(value)
      }}
    />
  )
}

interface GitLabDiscoveryProgressProps {
  wait: DiscoveryWait | null
}

interface DiscoveryStatusProps {
  wait: DiscoveryWait
}

/**
 * A GitLab group's projects are listed before the source saves, and the save waits while this page
 * stays open. Rendered outside the form's disabled fieldset so Stop waiting stays usable.
 */
export function GitLabDiscoveryProgress({ wait }: GitLabDiscoveryProgressProps) {
  return wait ? <DiscoveryStatus wait={wait} /> : null
}

function DiscoveryStatus({ wait }: DiscoveryStatusProps) {
  const progress = useDiscoveryProgress(wait)
  const listed = progress ? progress.projects.toLocaleString(LOCALE) : '0'
  const total = progress?.total !== undefined ? ` of ${progress.total.toLocaleString(LOCALE)}` : ''
  return (
    <ActionRow>
      <Button size='sm' onClick={() => wait.controller.abort()}>
        Stop waiting
      </Button>
      <div role='status'>
        <Muted>
          Discovering GitLab projects… {listed}
          {total} listed. Keep this page open to finish saving.
        </Muted>
      </div>
    </ActionRow>
  )
}

/** Uploaded mappings stay in the form's ephemeral state, never in a saved draft. */
export function GitLabCsvUploads({ form, disabled }: GitLabFieldsProps) {
  if (form.mode !== 'csv') return null
  return (
    <>
      <Muted>Update these files when access changes. Confidential issues are excluded.</Muted>
      {(['userMapping', 'projectPermissions'] as const).map((kind) => {
        const definition = GITLAB_CSV_FILES[kind]
        const selected = form.files[kind]
        const saved = form.saved?.[kind]
        const filename = selected?.upload?.filename ?? saved?.filename
        const count = selected?.rowCount ?? saved?.rowCount
        return (
          <div key={kind}>
            <FileField
              label={definition.title}
              accept='.csv,text/csv'
              disabled={disabled || selected?.loading}
              prompt={selected?.loading ? 'Validating…' : 'Drop CSV or click to upload'}
              selection={
                filename
                  ? {
                      name: filename,
                      detail:
                        count !== undefined &&
                        !selected?.loading &&
                        !(selected?.upload && form.uploadError)
                          ? `${count.toLocaleString(LOCALE)} ${count === 1 ? 'row' : 'rows'} · ${selected?.upload ? 'Ready to save' : 'Saved'}`
                          : undefined,
                    }
                  : undefined
              }
              error={
                selected?.error ?? (kind === 'projectPermissions' ? form.uploadError : undefined)
              }
              onFileChange={(file) => void form.selectFile(kind, file)}
            />
            <Button
              size='sm'
              onClick={() =>
                saveFile(
                  new Blob([definition.template], { type: 'text/csv;charset=utf-8' }),
                  definition.filename
                )
              }
            >
              Download template
            </Button>
          </div>
        )
      })}
    </>
  )
}
