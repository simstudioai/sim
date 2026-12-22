'use client'

import { FileControlsProvider } from '@/components/file-viewer/file-controls'
import { FileViewer } from '@/components/file-viewer/file-viewer'
import styles from '@/app/(product)/_components/chat/panel/workspace-resource/workspace-resource.module.css'
import { FileControlBar } from '@/app/(product)/_components/workspace/files/file-view/file-control-bar'
import type { FileStream } from '@/app/(product)/_lib/data/models/chat'

interface StreamingFileProps {
  file: NonNullable<FileStream['unsaved']>
  stream: FileStream
}

/** A file the agent is still creating, read-only in its preview as the text arrives. */
export function StreamingFile({ file, stream }: StreamingFileProps) {
  return (
    <FileControlsProvider>
      <div className={styles.resource}>
        <div className={styles.controls}>
          <FileControlBar />
        </div>
        <FileViewer
          file={file}
          workspaceId={file.workspaceId}
          canEdit={false}
          gutter='compact'
          previewMode='preview'
          streamingContent={stream.streamingContent}
          isAgentEditing={stream.isAgentEditing}
          streamIsIncremental={stream.streamIsIncremental}
          streamOperation={stream.streamOperation}
          disableStreamingAutoScroll={stream.disableStreamingAutoScroll}
          previewContextKey={stream.previewContextKey}
        />
      </div>
    </FileControlsProvider>
  )
}
