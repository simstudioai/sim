import { describe, expect, it } from 'vitest'
import { staticBoxCheckPageTool } from '@/tools/staticbox/check_page'

const input = {
  accessToken: 'example-key',
  allowedHost: 'staticbox.co',
  pageUrl: 'https://staticbox.co/staging/demo',
  expectedText: 'Page loaded',
}

const page = {
  url: input.pageUrl,
  status: 200,
  content: 'Page loaded. Other visible page text.',
}

describe('StaticBox staging check', () => {
  it('requests visible page text and keeps the expected marker local', () => {
    expect(staticBoxCheckPageTool.request.body?.(input)).toEqual({
      url: input.pageUrl,
      format: 'text',
      max_chars: 50000,
    })
  })

  it('returns only the page status on success', async () => {
    await expect(
      staticBoxCheckPageTool.transformResponse?.(Response.json(page), input)
    ).resolves.toEqual({ success: true, output: { httpStatus: 200 } })
  })

  it('rejects a destination outside the configured host before requesting it', () => {
    expect(() =>
      staticBoxCheckPageTool.request.body?.({
        ...input,
        pageUrl: 'https://staticbox.co.example.net/staging',
      })
    ).toThrow(/allowed hostname/)
  })

  it('rejects redirects outside the configured host', async () => {
    await expect(
      staticBoxCheckPageTool.transformResponse?.(
        Response.json({ ...page, url: 'https://example.net/staging' }),
        input
      )
    ).rejects.toThrow(/allowed hostname/)
  })

  it('rejects a failed page response', async () => {
    await expect(
      staticBoxCheckPageTool.transformResponse?.(Response.json({ ...page, status: 503 }), input)
    ).rejects.toThrow(/HTTP 503/)
  })

  it('requires the case-sensitive release marker', async () => {
    await expect(
      staticBoxCheckPageTool.transformResponse?.(
        Response.json({ ...page, content: 'page loaded' }),
        input
      )
    ).rejects.toThrow(/expected release marker/)
  })
})
