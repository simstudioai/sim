import { PreviewNotice } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'

/** Tells an editor why a file they could otherwise change is read-only. */
export function FileEncodingNotice() {
  return (
    <PreviewNotice>
      This file isn't UTF-8, so it's read-only here. Download it to edit.
    </PreviewNotice>
  )
}
