import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

describe('Next.js server dependency packaging', () => {
  it('keeps pdfjs external to the production server bundle', () => {
    expect(nextConfig.serverExternalPackages).toContain('pdfjs-dist')
    expect(nextConfig.serverExternalPackages).toContain('@napi-rs/canvas')
  })
})

describe('integration redirects', () => {
  it('sends every former integration page to a docs page that exists', async () => {
    const { INTEGRATION_DOCS_PATHS } = await import('@sim/deployment-config/integration-docs')
    const docsContent = path.resolve(process.cwd(), '../docs/content/docs')
    const missing = [...INTEGRATION_DOCS_PATHS].filter(
      ([, docsPath]) => !existsSync(path.join(docsContent, `${docsPath}.mdx`))
    )
    expect(INTEGRATION_DOCS_PATHS.size).toBeGreaterThan(250)
    expect(missing).toEqual([])
  })

  it('redirects each catalog slug, and the hyphenated Google Maps address, to its docs page', async () => {
    const redirects = await nextConfig.redirects?.()
    const destination = (source: string) =>
      redirects?.find((redirect) => redirect.source === source)?.destination
    expect(destination('/integrations/google-maps')).toBe(
      'https://docs.sim.ai/integrations/google_maps'
    )
    expect(destination('/integrations/github')).toBe('https://docs.sim.ai/integrations/github')
  })
})
