'use client'

import { useMemo } from 'react'
import { Chip } from '@sim/emcn'
import { Download } from '@sim/emcn/icons'
import { PublicPageHeader, PublicPageLogo, PublicPageTitle } from '@/components/public-page'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { buildProvenance } from '@/app/f/[token]/utils'
import {
  FileControlsProvider,
  FileControlsSlot,
  FileViewer,
  useHasFileControls,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer'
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
  provenance: string
  contentUrl: string
}

/** The page's one bar: whose file this is, the file's own page and zoom controls, and Download. */
function PublicFileHeader({ name, provenance, contentUrl }: PublicFileHeaderProps) {
  const hasControls = useHasFileControls()
  return (
    <PublicPageHeader
      controls={hasControls ? <FileControlsSlot /> : null}
      actions={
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
      }
    >
      <PublicPageLogo />
      <PublicPageTitle title={name} caption={provenance} />
    </PublicPageHeader>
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

        <main className='flex min-h-0 flex-1 flex-col'>
          <FileViewer
            file={file}
            workspaceId={token}
            contentSource={source}
            canEdit={false}
            readOnly
            autoFocus
            enableFind
          />
        </main>
      </div>
    </FileControlsProvider>
  )
}
