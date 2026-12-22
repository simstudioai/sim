'use client'

import { useMemo } from 'react'
import { Chip, OverflowText, SimWordmark } from '@sim/emcn-legacy'
import { Download } from '@sim/emcn-legacy/icons'
import '@sim/emcn/styles/global.css'
import Link from 'next/link'
import {
  FileControlsProvider,
  FileControlsSlot,
  useHasStartControls,
} from '@/components/file-viewer/file-controls'
import { FileViewer } from '@/components/file-viewer/file-viewer'
import { SITE_URL } from '@/lib/core/utils/urls'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { buildProvenance } from '@/app/(site)/f/[token]/utils'
import { createPublicFileContentSource } from '@/hooks/use-file-content-source'

interface PublicFileViewProps {
  token: string
  owner: EditableFileOwner
  name: string
  type: string
  size: number
  /** Content version (the file's `updatedAt`, epoch ms) — busts the viewer's caches when the file changes. */
  version: number
  workspaceName: string | null
  ownerName: string | null
}

interface PublicFileHeaderProps {
  name: string
  provenance: string | null
  contentUrl: string
}

/** The page's one bar: whose file this is, the file's own page and zoom controls, and Download. */
function PublicFileHeader({ name, provenance, contentUrl }: PublicFileHeaderProps) {
  const hasControls = useHasStartControls()
  return (
    <header className='z-10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-[var(--border)] border-b bg-[var(--bg)] px-4 py-3'>
      <div className='flex min-w-0 flex-1 items-center gap-3'>
        <Link
          href={SITE_URL}
          target='_blank'
          rel='noopener noreferrer'
          aria-label='Sim home'
          className='flex shrink-0 items-center'
        >
          <SimWordmark />
        </Link>
        <div className='h-5 w-px shrink-0 bg-[var(--border)]' />
        <div className='flex min-w-0 flex-col'>
          <OverflowText label={name} className='text-[var(--text-body)] text-sm' />
          {provenance ? (
            <span className='truncate text-[var(--text-muted)] text-caption'>{provenance}</span>
          ) : null}
        </div>
      </div>
      {/* The file's own controls: beside Download, or on a line of their own on a phone, so the
          name keeps its room. */}
      {hasControls ? (
        <div
          data-emcn=''
          data-theme='light'
          className='flex max-w-full shrink-0 flex-wrap items-center max-sm:order-1 max-sm:w-full'
        >
          <FileControlsSlot side='start' />
        </div>
      ) : null}
      <Chip
        variant='primary'
        leftIcon={Download}
        onClick={() => {
          const anchor = document.createElement('a')
          anchor.href = contentUrl
          anchor.download = name
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
        }}
      >
        Download
      </Chip>
    </header>
  )
}

export function PublicFileView({
  token,
  owner,
  name,
  type,
  size,
  version,
  workspaceName,
  ownerName,
}: PublicFileViewProps) {
  const contentUrl = `/api/files/public/${token}/content`
  const provenance = buildProvenance(workspaceName, ownerName)

  // The public viewer reuses the in-app FileViewer; the content source seam swaps
  // the auth-gated workspace serve URL for the token-scoped public endpoint, and a
  // synthetic record carries the metadata the renderers/query keys need. `key` and
  // `updatedAt` fold in the content version so the React Query caches (keyed on the
  // storage key + `updatedAt`) refetch when the shared file changes — even when its
  // size is unchanged.
  // Embedded images route through the token-scoped cascade endpoint, which serves them only when the
  // shared document actually references them and they have the same canonical owner.
  const source = useMemo(
    () => createPublicFileContentSource(token, contentUrl, owner),
    [token, contentUrl, owner]
  )
  const file = useMemo<WorkspaceFileRecord>(
    () => ({
      id: token,
      workspaceId: token,
      name,
      key: `${token}@${version}`,
      path: contentUrl,
      size,
      type,
      uploadedBy: '',
      folderId: null,
      uploadedAt: new Date(version),
      updatedAt: new Date(version),
    }),
    [token, name, type, size, version, contentUrl]
  )

  return (
    <FileControlsProvider>
      <div className='light desktop-title-bar-page flex h-screen flex-col overflow-hidden bg-[var(--bg)]'>
        <DesktopTitleBarLane />
        <PublicFileHeader name={name} provenance={provenance} contentUrl={contentUrl} />

        {/* The viewer is drawn by the design system, inside its own scoped, light surface. */}
        <main data-emcn='' data-theme='light' className='flex min-h-0 flex-1 flex-col'>
          <FileViewer
            file={file}
            workspaceId={token}
            contentSource={source}
            canEdit={false}
            gutter='compact'
            readOnly
            enableFind
          />
        </main>
      </div>
    </FileControlsProvider>
  )
}
