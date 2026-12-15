'use client'

import { createContext, useContext } from 'react'
import type { ShellActions, ShellData } from '@/app/(product)/_lib/data/models/shell'

export interface ShellSession {
  data: ShellData
  actions: ShellActions
}

/**
 * The shell's data and actions: a live session's from `LiveProviders`, example data's from its
 * session. The shell reads this one source either way.
 */
export const ShellContext = createContext<ShellSession | null>(null)

export function useShell(): ShellSession {
  const shell = useContext(ShellContext)
  if (!shell) throw new Error('useShell must be used within a session that provides the shell')
  return shell
}

