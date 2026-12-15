import { workspacePath } from '@/lib/navigation/paths'

/** A file's page in its workspace. */
export function filePath(workspaceId: string, fileId: string) {
  return `${workspacePath(workspaceId, 'files')}/${encodeURIComponent(fileId)}`
}

/** A file's page as a full URL, which Copy link puts on the clipboard. */
export function fileAbsoluteHref(workspaceId: string, fileId: string) {
  return new URL(filePath(workspaceId, fileId), window.location.origin).href
}
