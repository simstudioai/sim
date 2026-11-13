'use client'

import { usePageCommands } from '@/app/(product)/_components/command-menu/page-commands'

interface RunPageCommandsInput {
  /** The CSV download for the current period and filters. */
  exportHref: string
  canExport: boolean
}

/**
 * What the Logs page offers in search, as legacy's logs page did: Export for a viewer who may
 * export. The Dashboard view is gone (docs/platform-brief.md L599), and its switch with it.
 */
export function useRunPageCommands({ exportHref, canExport }: RunPageCommandsInput) {
  usePageCommands(
    canExport
      ? [
          {
            id: 'logs-export',
            label: 'Export',
            run: () => {
              const link = document.createElement('a')
              link.href = exportHref
              link.download = ''
              link.click()
            },
          },
        ]
      : []
  )
}
