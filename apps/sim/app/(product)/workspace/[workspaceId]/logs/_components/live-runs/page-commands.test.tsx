/**
 * @vitest-environment jsdom
 *
 * Search's "This page" group on Logs. Failure modes: legacy's Export missing from search, and Export
 * offered to a viewer who may not export.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type PageCommand,
  PageCommandsProvider,
  useRegisteredPageCommands,
} from '@/app/(product)/_components/command-menu/page-commands'
import { useRunPageCommands } from '@/app/(product)/workspace/[workspaceId]/logs/_components/live-runs/page-commands'

const mounted: Root[] = []

function renderCommands(canExport: boolean) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.createElement('div'))
  mounted.push(root)
  let offered: readonly PageCommand[] = []
  function Page() {
    useRunPageCommands({ exportHref: '/api/logs/export?workspaceId=ws-1', canExport })
    return null
  }
  function Search() {
    offered = useRegisteredPageCommands()
    return null
  }
  act(() =>
    root.render(
      <PageCommandsProvider>
        <Page />
        <Search />
      </PageCommandsProvider>
    )
  )
  return { labels: () => offered.map((command) => command.label) }
}

describe('useRunPageCommands', () => {
  afterEach(() => {
    for (const root of mounted.splice(0)) act(() => root.unmount())
  })

  it('offers Export to a viewer who may export', () => {
    expect(renderCommands(true).labels()).toEqual(['Export'])
  })

  it('withholds Export from a viewer who may not export', () => {
    expect(renderCommands(false).labels()).toEqual([])
  })
})
