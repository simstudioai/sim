'use client'

import type { LocalFilesystemMount, LocalFilesystemRequest } from '@sim/desktop-bridge'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getDesktopBridge } from '@/lib/desktop'

const desktopLocalFolderKeys = {
  all: ['desktop-local-folders'] as const,
}

/**
 * Always re-read on mount: a chat's Grant access chip and an agent's consent dialog add folders
 * outside this list's actions, and the shell answers from memory, so the read is cheap.
 */
const LOCAL_FOLDERS_STALE_TIME = 0

interface AllowedFolders {
  available: LocalFilesystemMount[]
  /** Remembered folders the shell cannot open right now; they can only be forgotten. */
  unavailable: LocalFilesystemMount[]
}

async function fetchAllowedFolders(): Promise<AllowedFolders> {
  const bridge = getDesktopBridge()
  if (!bridge) throw new Error('The desktop app is not available')
  const response = await bridge.localFilesystem({ operation: 'list_mounts' })
  if (!response.ok || !('mounts' in response.data)) throw new Error('Invalid mount list')
  return { available: response.data.mounts, unavailable: response.data.unavailableMounts ?? [] }
}

/** The folders the desktop app may read on this computer. */
export function useAllowedFolders() {
  return useQuery({
    queryKey: desktopLocalFolderKeys.all,
    queryFn: fetchAllowedFolders,
    staleTime: LOCAL_FOLDERS_STALE_TIME,
    // Each read retries unreachable shares and can wait on them, so focusing the window doesn't.
    refetchOnWindowFocus: false,
  })
}

/**
 * Adds, reveals or forgets an allowed folder. Resolves with the shell's reason when it refused the
 * request (null when it ran), and rejects when the shell could not be reached; the list is read
 * again either way.
 */
export function useAllowedFolderAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: LocalFilesystemRequest): Promise<string | null> => {
      const bridge = getDesktopBridge()
      if (!bridge) return null
      const response = await bridge.localFilesystem(request)
      return response.ok ? null : response.error
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopLocalFolderKeys.all }),
  })
}
