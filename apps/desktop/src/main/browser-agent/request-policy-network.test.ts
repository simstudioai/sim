import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

const { mockLookup } = vi.hoisted(() => ({ mockLookup: vi.fn() }))
vi.mock('node:dns/promises', () => ({ default: { lookup: mockLookup } }))

import { allowBrowserRequest as allowRequest } from '@/main/browser-agent/request-policy'
import { clearHostVerdictCache } from '@/main/browser-agent/url-guard'

/** A session that reaches every host directly, as most networks do. */
const DIRECT_SESSION = { resolveProxy: async () => 'DIRECT' }
const allowBrowserRequest = (details: Parameters<typeof allowRequest>[0]) =>
  allowRequest(details, DIRECT_SESSION)

type ResourceType = Parameters<typeof allowBrowserRequest>[0]['resourceType']

describe('browser requests with the network guards', () => {
  beforeEach(() => {
    clearHostVerdictCache()
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  })

  it.each<[string, ResourceType]>([
    ['http://example.com/', 'mainFrame'],
    ['https://example.com/frame', 'subFrame'],
    ['https://example.com/app.js', 'script'],
    ['https://example.com/image.png', 'image'],
    ['https://example.com/font.woff2', 'font'],
    ['ws://example.com/socket', 'webSocket'],
    ['wss://example.com/socket', 'webSocket'],
    ['data:image/png;base64,aGVsbG8=', 'image'],
    ['blob:https://example.com/image-id', 'image'],
    ['chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 'subFrame'],
    ['chrome://resources/js/assert.js', 'script'],
  ])('preserves %s as a %s', async (url, resourceType) => {
    expect(await allowBrowserRequest({ url, method: 'GET', resourceType })).toBe(true)
  })

  it('lets only a page on this machine reach it', async () => {
    const fromPage = (documentUrl: string, url: string, resourceType: ResourceType) =>
      allowBrowserRequest({ url, method: 'GET', resourceType, initiatorOrigin: documentUrl })
    for (const [url, resourceType] of [
      ['http://localhost:3000/app.js', 'script'],
      ['http://127.0.0.1:3000/app.css', 'stylesheet'],
      ['ws://localhost:3000/hmr', 'webSocket'],
      ['http://127.0.0.1:3000/embed', 'subFrame'],
    ] as const) {
      expect(await fromPage('http://localhost:3000', url, resourceType)).toBe(true)
      expect(await fromPage('https://example.com', url, resourceType)).toBe(false)
    }
    expect(
      await allowBrowserRequest({
        url: 'http://localhost:3000/',
        method: 'GET',
        resourceType: 'mainFrame',
      })
    ).toBe(true)

    // A public frame inside a local page is still a public page.
    const localTab = { isDestroyed: () => false, getURL: () => 'http://localhost:3000/' }
    const inLocalTab = (initiatorOrigin?: string) =>
      allowBrowserRequest({
        url: 'http://127.0.0.1:9222/json',
        method: 'GET',
        resourceType: 'xhr',
        initiatorOrigin,
        webContents: localTab as unknown as WebContents,
      })
    expect(await inLocalTab('https://ads.example')).toBe(false)
    expect(await inLocalTab()).toBe(true)
  })

  it.each(['mainFrame', 'subFrame'] as const)(
    'keeps data, blob, and websocket URLs out of %s navigations',
    async (resourceType) => {
      for (const url of [
        'data:text/html,hello',
        'blob:https://example.com/id',
        'ws://example.com',
      ]) {
        expect(await allowBrowserRequest({ url, method: 'GET', resourceType })).toBe(false)
      }
      expect(mockLookup).not.toHaveBeenCalled()
    }
  )

  it.each<[string, ResourceType]>([
    ['http://169.254.169.254/latest/meta-data', 'xhr'],
    ['http://169.254.169.254/font.woff2', 'font'],
    ['http://[fd00::1]/image.png', 'image'],
    ['ws://10.0.0.1/socket', 'webSocket'],
    ['wss://internal.example/socket', 'webSocket'],
    ['https://internal.example/app.js', 'script'],
  ])('still blocks private network request %s', async (url, resourceType) => {
    mockLookup.mockResolvedValue([{ address: '10.0.0.1', family: 4 }])
    expect(await allowBrowserRequest({ url, method: 'GET', resourceType })).toBe(false)
  })
})
