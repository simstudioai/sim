'use client'

import styles from '#emcn/components/attachments/attachments.module.css'
import { useFileUrl } from '#emcn/components/attachments/use-file-url'

interface FileThumbnailProps {
  src?: string
  file?: File
  alt: string
}

/** An attached image, from its stored address or read from the local file before it uploads. */
export function FileThumbnail({ src, file, alt }: FileThumbnailProps) {
  const local = useFileUrl(file)
  const image = src ?? local
  return image ? <img className={styles.thumbnail} src={image} loading='lazy' alt={alt} /> : null
}
