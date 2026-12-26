import { redirect } from 'next/navigation'

interface FileViewRedirectProps {
  params: Promise<{ workspaceId: string; fileId: string }>
}

/**
 * Old file links pointed here. The file page has the real viewer and the not-found state, and the
 * workspace layout above both routes applies the same sign-in and membership checks.
 */
export default async function FileViewRedirect({ params }: FileViewRedirectProps) {
  const { workspaceId, fileId } = await params
  redirect(`/workspace/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}`)
}
