'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import type { ReplyFile } from '@/app/(product)/_lib/data/models/chat'
import { replyFilePreview, useReplyDownloads } from '@/app/(product)/_lib/data/reply-files'

interface ReplyImageProps {
  file: ReplyFile
}

/** A returned picture, which leaves only its row when it cannot be shown. */
function ReplyImage({ file }: ReplyImageProps) {
  const src = replyFilePreview(file)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (failedSrc === src) return null
  return (
    <img
      src={src}
      alt={file.name}
      loading='lazy'
      className={styles.replyImage}
      onError={() => setFailedSrc(src)}
    />
  )
}

interface ReplyFilesProps {
  files: readonly ReplyFile[]
}

/** What a reply returned besides its words: its pictures, then each file with its download. */
export function ReplyFiles({ files }: ReplyFilesProps) {
  const { downloading, download, downloadAll } = useReplyDownloads()
  return (
    <div className={styles.replyFiles}>
      {files
        .filter((file) => file.type.startsWith('image/'))
        .map((file) => (
          <ReplyImage key={file.id} file={file} />
        ))}
      <PageOverflow>
        <ul className={styles.replyFileList} aria-label='Files'>
          {files.map((file) => (
            <ActivityRow
              key={file.id}
              readOnly
              density='compact'
              leading={<Icon name='I015' />}
              title={file.name}
              detail={file.detail}
              actions={
                <Button
                  label={`Download ${file.name}`}
                  iconLeft='I049'
                  disabled={downloading}
                  onClick={() => download(file)}
                />
              }
            />
          ))}
        </ul>
        {files.length > 1 && (
          <Button iconLeft='I049' disabled={downloading} onClick={() => downloadAll(files)}>
            Download all
          </Button>
        )}
      </PageOverflow>
    </div>
  )
}
