/**
 * The integrations index and integration pages through the real compiler and search chunker: the
 * catalog and the FAQs must be authored-equivalent content, in the headings, the Markdown copy and
 * search, not render-only additions.
 */
import { describe, expect, it } from 'vitest'
import { compileDocument } from '@/lib/content/compile'
import type { DocsPage } from '@/lib/content/types'
import { getIntegrationSeo } from '@/lib/integrations/seo'
import { pageSearchChunks } from '@/lib/search/chunks'

/** The first compile loads MDX and builds the whole catalog, which exceeds the default 5s on a busy runner. */
const COMPILE_TIMEOUT_MS = 30_000

async function compilePage(url: string, body: string, integration?: DocsPage['integration']) {
  const faqs = getIntegrationSeo({ url, integration })?.faqs ?? []
  const result = await compileDocument(`${url.slice(1)}.mdx`, body, '', faqs)
  const page: DocsPage = {
    id: url,
    url,
    slugs: url.split('/').filter(Boolean),
    title: 'Integrations',
    description: '',
    section: 'docs',
    sourcePath: `${url.slice(1)}.mdx`,
    headings: result.headings,
    markdown: result.markdown,
    contentHash: 'test',
    ...(integration ? { integration } : {}),
  }
  return { result, page }
}

const INDEX_BODY = `Connect services.

## Token renewal and connection failures

Reconnect a revoked connection.

## Integrations for AI agents [#all-integrations]

<IntegrationCatalog />
`

describe('integrations index catalog', { timeout: COMPILE_TIMEOUT_MS }, () => {
  it('is in the headings, the Markdown copy and the link checks', async () => {
    const { result } = await compilePage('/integrations', INDEX_BODY)

    expect(result.headings.map((heading) => heading.id)).toEqual(
      expect.arrayContaining(['all-integrations', 'category-communication', 'faq'])
    )
    expect(result.markdown).toContain('[Slack](/integrations/slack)')
    expect(result.links).toContain('/integrations/slack')
  })

  it('is searched under its own sections, not the last authored one', async () => {
    const { page } = await compilePage('/integrations', INDEX_BODY)

    const slackChunk = [...pageSearchChunks(page)].find((chunk) =>
      chunk.text.includes('[Slack](/integrations/slack)')
    )

    expect(slackChunk?.headerText).toMatch(/^Communication \(\d+\)$/)
    expect(slackChunk?.sourceLink).toMatch(/#category-communication$/)
  })
})

describe('integration page FAQ', { timeout: COMPILE_TIMEOUT_MS }, () => {
  it('reaches the Markdown copy and search as its own section', async () => {
    const { result, page } = await compilePage('/integrations/slack', 'Send Slack messages.\n', {
      type: 'slack_v2',
      color: '#611f69',
    })

    expect(result.markdown).toContain('## Frequently asked questions')
    const faqChunk = [...pageSearchChunks(page)].find((chunk) => chunk.sourceLink.endsWith('#faq'))
    expect(faqChunk?.headerText).toBe('Frequently asked questions')
  })
})
