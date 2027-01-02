import { beforeEach, vi } from 'vitest'

declare global {
  /** React reads this to decide whether `act` is supported; it is not an ambient global. */
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** jsdom has no `ResizeObserver`, which measured components construct on mount. */
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})
