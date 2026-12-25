/**
 * @vitest-environment jsdom
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SIDEBAR_WIDTH } from '@/stores/constants'
import { readCollapsedCookie, useSidebarStore } from '@/stores/sidebar/store'

function setCookie(value: string) {
  document.cookie = `sidebar_collapsed=${value}; path=/`
}

function widthVars() {
  const style = document.documentElement.style
  return {
    width: style.getPropertyValue('--sidebar-width'),
    expanded: style.getPropertyValue('--sidebar-expanded-width'),
  }
}

afterEach(() => {
  document.cookie = 'sidebar_collapsed=; path=/; max-age=0'
})

describe('readCollapsedCookie', () => {
  it('does not treat a substring value like 10 as collapsed', () => {
    setCookie('10')
    expect(readCollapsedCookie()).toBe(false)
  })
})

/** jsdom evaluates no media queries: answer a `(Apx <= width < Bpx)` range from `innerWidth`. */
function matchWidthRange(query: string): MediaQueryList {
  const range = /^\((\d+)px <= width < (\d+)px\)$/.exec(query)
  const width = window.innerWidth
  const matches = range ? width >= Number(range[1]) && width < Number(range[2]) : false
  return { matches, media: query } as MediaQueryList
}

describe('sidebar width CSS variables', () => {
  const originalMatchMedia = window.matchMedia
  beforeAll(() => {
    window.matchMedia = matchWidthRange
  })
  afterAll(() => {
    window.matchMedia = originalMatchMedia
  })

  beforeEach(() => {
    document.documentElement.style.removeProperty('--sidebar-width')
    document.documentElement.style.removeProperty('--sidebar-expanded-width')
    useSidebarStore.setState({
      isCollapsed: false,
      tabletSidebarOpen: false,
      sidebarWidth: SIDEBAR_WIDTH.DEFAULT,
    })
  })

  it('occupies nothing at a tablet width until the sidebar is opened there', () => {
    const innerWidth = window.innerWidth
    try {
      window.innerWidth = 1200
      useSidebarStore.getState().setSidebarWidth(300)
      window.innerWidth = 900
      useSidebarStore.getState().syncWidth()
      expect(widthVars()).toEqual({ width: '0px', expanded: '280px' })

      useSidebarStore.getState().toggleTabletSidebar()
      expect(widthVars()).toEqual({ width: '280px', expanded: '280px' })

      window.innerWidth = 1200
      useSidebarStore.getState().syncWidth()
      expect(widthVars()).toEqual({ width: '300px', expanded: '300px' })
    } finally {
      window.innerWidth = innerWidth
    }
  })

  it('preserves the restore width when the viewport narrows while collapsed', () => {
    const innerWidth = window.innerWidth
    try {
      window.innerWidth = 1200
      useSidebarStore.getState().setSidebarWidth(300)
      useSidebarStore.getState().toggleCollapsed()
      window.innerWidth = 800
      useSidebarStore.getState().syncWidth()

      expect(widthVars().expanded).toBe('280px')
      expect(useSidebarStore.getState().sidebarWidth).toBe(300)

      window.innerWidth = 1200
      useSidebarStore.getState().syncWidth()
      useSidebarStore.getState().toggleCollapsed()
      expect(widthVars()).toEqual({ width: '300px', expanded: '300px' })
    } finally {
      window.innerWidth = innerWidth
    }
  })
})
