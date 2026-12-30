/** @vitest-environment jsdom */

import { act, useEffect } from 'react'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useResourcePanelController } from '@/app/workspace/[workspaceId]/home/hooks/use-resource-panel'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('useResourcePanelController', () => {
  const committed: Array<string | null> = []
  let select!: (resourceId: string) => void
  function Panel({ ownsUrl }: { ownsUrl: boolean }) {
    const { activeResourceParam, setActiveResourceUrl } = useResourcePanelController({ ownsUrl })
    select = setActiveResourceUrl
    useEffect(() => {
      committed.push(activeResourceParam)
    })
    return null
  }
  const render = (ownsUrl: boolean) =>
    root.render(
      <NuqsTestingAdapter searchParams='?resource=other-conversation-file' hasMemory>
        <Panel ownsUrl={ownsUrl} />
      </NuqsTestingAdapter>
    )
  beforeEach(() => {
    committed.length = 0
  })

  it("never shows the other conversation's resource while taking the URL back", async () => {
    await act(async () => render(false))
    await act(async () => select('own-file'))
    committed.length = 0

    await act(async () => render(true))

    expect(committed.length).toBeGreaterThan(0)
    expect(committed.every((resourceId) => resourceId === 'own-file')).toBe(true)
  })

  it("does not adopt the other conversation's resource when it mounts out of view", async () => {
    await act(async () => render(false))
    await act(async () => render(true))

    expect(committed.length).toBeGreaterThan(0)
    expect(committed.every((resourceId) => resourceId === null)).toBe(true)
  })
})
