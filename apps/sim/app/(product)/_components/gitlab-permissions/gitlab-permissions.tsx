'use client'

import { Button } from '@sim/emcn/button'
import { DetailsField } from '@sim/emcn/field/details-field'
import { FileField } from '@sim/emcn/field/file-field'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import styles from '@/app/(product)/_components/gitlab-permissions/gitlab-permissions.module.css'
import {
  type DiscoveryWait,
  GITLAB_CSV_FILES,
  GITLAB_TOKEN_TABS,
  type GitLabPermissionForm,
  saveFile,
  useDiscoveryProgress,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

const KINDS = ['userMapping', 'projectPermissions'] as const

interface GitLabPermissionsProps {
  form: GitLabPermissionForm
  disabled?: boolean
}

/** Which GitLab token mirrors permissions: an administrator's, or a member's with uploaded CSVs. */
export function GitLabTokenChoice({ form, disabled }: GitLabPermissionsProps) {
  return (
    <DetailsField label='GitLab token'>
      <ToggleGroup
        label='GitLab token type'
        value={form.mode}
        holdOnReselect
        options={GITLAB_TOKEN_TABS.map((tab) => ({ ...tab, disabled }))}
        onSelect={(mode) => {
          if (!disabled) form.setMode(mode)
        }}
      />
    </DetailsField>
  )
}

/**
 * With a member's token, the user mapping and project permissions come from CSV files, each read
 * and validated in the browser before it is saved, and never kept in a saved draft. A template
 * shows each file's columns.
 */
export function GitLabPermissionUploads({ form, disabled }: GitLabPermissionsProps) {
  if (form.mode !== 'csv') return null
  return (
    <>
      <p className={styles.note} data-type='T052'>
        Update these files when access changes. Confidential issues are excluded.
      </p>
      {KINDS.map((kind) => {
        const definition = GITLAB_CSV_FILES[kind]
        const selected = form.files[kind]
        const saved = form.saved?.[kind]
        const filename = selected?.upload?.filename ?? saved?.filename
        const count = selected?.rowCount ?? saved?.rowCount
        const rejected = Boolean(selected?.upload && form.uploadError)
        return (
          <div key={kind} className={styles.file}>
            <FileField
              label={definition.title}
              accept='.csv,text/csv'
              disabled={disabled || selected?.loading}
              prompt={selected?.loading ? 'Validating…' : 'Choose a CSV or drag it here'}
              selection={
                filename && !selected?.loading
                  ? {
                      name: filename,
                      detail:
                        count === undefined || rejected
                          ? undefined
                          : `${count.toLocaleString(LOCALE)} ${count === 1 ? 'row' : 'rows'} · ${selected?.upload ? 'Ready to save' : 'Saved'}`,
                    }
                  : undefined
              }
              error={
                selected?.error ?? (kind === 'projectPermissions' ? form.uploadError : undefined)
              }
              onFileChange={(file) => void form.selectFile(kind, file)}
            />
            <span className={styles.template}>
              <Button
                size='sm'
                iconLeft='I049'
                aria-label={`Download ${definition.title.toLowerCase()} template`}
                onClick={() =>
                  saveFile(
                    new Blob([definition.template], { type: 'text/csv;charset=utf-8' }),
                    definition.filename
                  )
                }
              >
                Download template
              </Button>
            </span>
          </div>
        )
      })}
    </>
  )
}

interface GitLabDiscoveryProgressProps {
  wait: DiscoveryWait | null
}

/**
 * An organization's GitLab group lists its projects before the source saves, and the save waits
 * while the page stays open. Rendered outside a disabled form so Stop waiting stays usable.
 */
export function GitLabDiscoveryProgress({ wait }: GitLabDiscoveryProgressProps) {
  return wait ? <DiscoveryStatus wait={wait} /> : null
}

function DiscoveryStatus({ wait }: { wait: DiscoveryWait }) {
  const progress = useDiscoveryProgress(wait)
  const listed = progress ? progress.projects.toLocaleString(LOCALE) : '0'
  const total = progress?.total !== undefined ? ` of ${progress.total.toLocaleString(LOCALE)}` : ''
  return (
    <div className={styles.discovery}>
      <Button size='sm' onClick={() => wait.controller.abort()}>
        Stop waiting
      </Button>
      <p role='status' className={styles.note} data-type='T052'>
        Discovering GitLab projects… {listed}
        {total} listed. Keep this page open to finish saving.
      </p>
    </div>
  )
}
