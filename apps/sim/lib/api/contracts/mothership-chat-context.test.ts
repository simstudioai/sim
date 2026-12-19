/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { chatContextSchema } from '@/lib/api/contracts/mothership-chat-context'
import { CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH } from '@/lib/mothership/chat/selection-context'

const browserTab = (fields: Record<string, unknown>) =>
  chatContextSchema.safeParse({ kind: 'browser_tab', label: 'Browser', tabId: 'tab-1', ...fields })

/** A browser selection's title or address after parsing; undefined when it was dropped. */
function selectionField(parsed: ReturnType<typeof browserTab>, field: 'title' | 'url') {
  const selection = parsed.data?.selection
  return selection && field in selection ? (selection as Record<string, string>)[field] : undefined
}

describe('browser_tab chat context', () => {
  it('shortens an overlong selection title from an installed shell instead of refusing it', () => {
    const parsed = browserTab({ selection: { text: 'quote', title: 'T'.repeat(5_000) } })

    expect(parsed.success).toBe(true)
    const title = selectionField(parsed, 'title') ?? ''
    expect(title.length).toBeLessThanOrEqual(CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH)
    expect(title.startsWith('TTT')).toBe(true)
  })

  it('never leaves half of an emoji at the cut', () => {
    const title = `${'a'.repeat(CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH - 4)}😀${'b'.repeat(40)}`
    const parsed = browserTab({ selection: { text: 'quote', title } })

    expect(selectionField(parsed, 'title')).toBe(
      `${'a'.repeat(CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH - 4)}...`
    )
  })

  it.each([
    ['javascript:alert(1)', undefined],
    ['file:///etc/passwd', undefined],
    ['https://user:secret@example.com/', undefined],
    ['not a url', undefined],
    [`https://example.com/${'a'.repeat(8_200)}`, undefined],
    ['https://example.com/report?q=1', 'https://example.com/report?q=1'],
    ['http://localhost:3000/page', 'http://localhost:3000/page'],
  ])('keeps only a public web address for the page (%s)', (url, kept) => {
    const page = browserTab({ url })
    const selection = browserTab({ selection: { text: 'quote', url } })

    expect(page.success).toBe(true)
    expect(page.data?.url).toBe(kept)
    expect(selection.success).toBe(true)
    expect(selectionField(selection, 'url')).toBe(kept)
  })

  it('refuses a page address on any other kind of context', () => {
    const parsed = chatContextSchema.safeParse({
      kind: 'workflow',
      label: 'Workflow',
      workflowId: 'wf-1',
      url: 'https://example.com/',
    })

    expect(parsed.success).toBe(false)
  })

  it('refuses a URL that is not a string', () => {
    expect(browserTab({ url: 42 }).success).toBe(false)
  })
})
