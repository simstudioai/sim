/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/emcn', () => ({ ...emcnMock, Chip: () => null, useInsideModal: () => false }))
vi.mock('@sim/emcn/icons', () => emcnIconsMock)

import { LoadFailureNotices, ResourceLoadError } from '@/components/resource-states'

const { mockToast } = emcnMockFns

let container: HTMLDivElement
let root: Root

function renderFailure(isRetrying: boolean, onRetry = () => {}) {
  act(() => {
    root.render(
      <LoadFailureNotices>
        <ResourceLoadError
          message="Couldn't load workflows"
          isRetrying={isRetrying}
          onRetry={onRetry}
        />
      </LoadFailureNotices>
    )
  })
}

/** The notice's `Try again`, as the toast renders it. */
function tryAgain() {
  const [, options] = mockToast.error.mock.lastCall ?? []
  act(() => (options as { action: { onClick: () => void } }).action.onClick())
}

beforeEach(() => {
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
})

describe('ResourceLoadError inside an app shell', () => {
  it('keeps the same notice up through a background refetch that fails again', () => {
    renderFailure(false)
    renderFailure(true)
    renderFailure(false)

    expect(mockToast.error).toHaveBeenCalledTimes(1)
    expect(mockToast.dismiss).not.toHaveBeenCalled()
  })

  it('raises the notice again when Try again fails', () => {
    const onRetry = vi.fn()
    renderFailure(false, onRetry)
    tryAgain()
    renderFailure(true, onRetry)
    renderFailure(false, onRetry)

    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(mockToast.error).toHaveBeenCalledTimes(2)
  })

  it('withdraws the notice once the read recovers', () => {
    renderFailure(false)
    act(() => root.render(<LoadFailureNotices>{null}</LoadFailureNotices>))

    expect(mockToast.dismiss).toHaveBeenCalledWith("load-failure:Couldn't load workflows")
  })
})
