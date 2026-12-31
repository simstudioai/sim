'use client'

import { useCallback } from 'react'
import { useReresolveFileRecord } from '@/hooks/queries/workspace-files'

interface UseStoredBytesProbeProps {
  workspaceId: string
  fileId: string
}

/**
 * Tells a fetch failure from bytes the browser cannot render, for an element that loads a file by
 * URL. Such an element reports only that it failed, not why, so the URL is asked directly for its
 * first byte, which opens storage. A 404 means the key was replaced; the record is re-resolved, and
 * a moved key re-renders the preview at the new URL. Resolves to whether the stored bytes are there
 * (an empty file answers 416 to any range).
 */
export function useStoredBytesProbe({ workspaceId, fileId }: UseStoredBytesProbeProps) {
  const reresolveRecord = useReresolveFileRecord(workspaceId, fileId)
  return useCallback(
    async (src: string): Promise<boolean> => {
      // boundary-raw-fetch: ranged probe of the binary serve path, which has no contract
      const probe = await fetch(src, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' }).catch(
        () => null
      )
      await probe?.body?.cancel()
      if (probe?.status === 404) await reresolveRecord()
      return probe?.ok === true || probe?.status === 416
    },
    [reresolveRecord]
  )
}
