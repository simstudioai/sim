'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type {
  GitLabPermissionData,
  GitLabPermissionUploadInput,
} from '@/lib/api/contracts/knowledge/gitlab-permissions'
import { parseGitLabCsv } from '@/connectors/gitlab/permission-config/parser'
import { getGitLabUploadSizeError } from '@/connectors/gitlab/permission-config/request-size'
import {
  GITLAB_CSV_MAX_BYTES,
  gitLabCsvFilesOptional,
  type GitLabCsvKind,
} from '@/connectors/gitlab/permission-config/types'
import type { DiscoveryWait } from '@/hooks/queries/kb/connectors'

const kinds = ['userMapping', 'projectPermissions'] as const

interface SelectedFile {
  upload?: { filename: string; content: string }
  rowCount?: number
  error?: string
  loading?: boolean
}

/** PATs and uploaded content stay in ephemeral component state, never in persisted setup drafts. */
export function useGitLabPermissionForm(initial?: GitLabPermissionData) {
  const [discovery, setDiscovery] = useState<DiscoveryWait | null>(null)
  const generations = useRef({ userMapping: 0, projectPermissions: 0 })
  const [saved, setSaved] = useState(initial)
  const [mode, setMode] = useState<GitLabPermissionUploadInput['mode']>(
    initial?.mode ?? 'administrator'
  )
  const [files, setFiles] = useState<Partial<Record<GitLabCsvKind, SelectedFile>>>({})
  const [apiKey, setApiKey] = useState('')
  const filesOptional = gitLabCsvFilesOptional(saved)
  const provided = kinds.filter((kind) => files[kind]?.upload || saved?.[kind]).length
  const complete =
    mode === 'administrator' ||
    (kinds.every((kind) => !files[kind]?.error && !files[kind]?.loading) &&
      (provided === kinds.length || (filesOptional && provided === 0)))
  const dirty =
    mode !== (saved?.mode ?? 'administrator') ||
    Boolean(apiKey) ||
    (mode === 'csv' &&
      Object.values(files).some((file) => file.upload || file.error || file.loading))
  const input = useMemo<GitLabPermissionUploadInput>(
    () => ({
      provider: 'gitlab',
      mode,
      ...(saved ? { expectedRevision: saved.revision } : {}),
      ...(mode === 'csv'
        ? {
            userMapping: files.userMapping?.upload,
            projectPermissions: files.projectPermissions?.upload,
          }
        : {}),
    }),
    [files, mode, saved]
  )
  const uploadError = useMemo(
    () =>
      input.mode === 'csv' ? getGitLabUploadSizeError({ permissionConfig: input }) : undefined,
    [input]
  )
  const selectFile = useCallback(async (kind: GitLabCsvKind, file: File) => {
    const generation = ++generations.current[kind]
    setFiles((previous) => ({ ...previous, [kind]: { loading: true } }))
    let selected: SelectedFile
    try {
      if (file.size > GITLAB_CSV_MAX_BYTES) throw new Error('The file must be 8 MiB or smaller.')
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      const upload = { filename: file.name, content }
      const rows = parseGitLabCsv(upload, kind)
      selected = { upload, rowCount: rows.length }
    } catch (error) {
      selected = {
        error: getUserFacingErrorMessage(
          error,
          "Couldn't read this CSV. Save it as UTF-8 and try again"
        ),
      }
    }
    if (generation === generations.current[kind])
      setFiles((previous) => ({ ...previous, [kind]: selected }))
  }, [])
  const reset = useCallback((next?: GitLabPermissionData) => {
    generations.current.userMapping++
    generations.current.projectPermissions++
    setDiscovery(null)
    setFiles({})
    setApiKey('')
    setSaved(next)
    setMode(next?.mode ?? 'administrator')
  }, [])
  return {
    mode,
    setMode,
    discovery,
    setDiscovery,
    saved,
    filesOptional,
    files,
    apiKey,
    setApiKey,
    input,
    complete: complete && !uploadError,
    uploadError,
    dirty,
    selectFile,
    reset,
  }
}

export type GitLabPermissionForm = ReturnType<typeof useGitLabPermissionForm>
