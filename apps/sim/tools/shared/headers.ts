/**
 * The file name a `Content-Disposition` header gives, from `filename` or `filename*`, decoded when
 * it is percent-encoded. Null when the header names none.
 */
export function contentDispositionFileName(header: string | null | undefined): string | null {
  const raw = header ? /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(header)?.[1] : undefined
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}
