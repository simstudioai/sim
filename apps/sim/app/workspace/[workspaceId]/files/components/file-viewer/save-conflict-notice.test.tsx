/** @vitest-environment jsdom */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SaveConflictNotice } from '@/app/workspace/[workspaceId]/files/components/file-viewer/save-conflict-notice'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('SaveConflictNotice', () => {
  it('cannot be closed while saving is paused, so Download draft and Discard draft stay reachable', async () => {
    const render = (paused: boolean) =>
      root.render(
        <ToastProvider>
          {paused && (
            <SaveConflictNotice
              fileId='file-1'
              fileName='notes.md'
              isReloading={false}
              reloadLatestContent={async () => {}}
              downloadDraft={() => {}}
            />
          )}
        </ToastProvider>
      )
    await act(async () => render(false))
    await act(async () => render(true))

    const buttons = () => [...document.body.querySelectorAll('button')]
    await act(() =>
      vi.waitFor(() =>
        expect(buttons().some((button) => button.textContent === 'Download draft')).toBe(true)
      )
    )
    expect(
      buttons().some((button) => button.getAttribute('aria-label') === 'Dismiss notification')
    ).toBe(false)
  })
})
