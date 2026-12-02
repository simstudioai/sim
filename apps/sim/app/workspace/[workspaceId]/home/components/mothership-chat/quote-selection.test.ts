/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { resolveQuoteSelection } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/quote-selection'

function renderTranscript(): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = [
    '<div data-quote-source="user-1" data-quote-role="user"><p id="ask">Which index?</p></div>',
    '<div data-quote-source="assistant-1" data-quote-role="assistant">',
    '<p id="first">Use a partial index.</p><p id="second">It keeps writes cheap.</p>',
    '</div>',
    '<div><p id="automated">Background task finished</p></div>',
    '<div data-quote-source="assistant-2" data-quote-role="assistant"><p id="later">Done.</p></div>',
  ].join('')
  document.body.appendChild(root)
  return root
}

function select(start: Node, startOffset: number, end: Node, endOffset: number) {
  const range = document.createRange()
  range.setStart(start, startOffset)
  range.setEnd(end, endOffset)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom has no selection')
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

/** jsdom serializes a selection with its unselectable text, as some browsers do. */
function replyChip(): HTMLButtonElement {
  const chip = document.createElement('button')
  chip.textContent = 'Reply'
  return chip
}

function textOf(root: HTMLElement, id: string): Text {
  const node = root.querySelector(`#${id}`)?.firstChild
  if (!(node instanceof Text)) throw new Error(`Missing text in #${id}`)
  return node
}

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

describe('resolveQuoteSelection', () => {
  it('quotes a passage across paragraphs of one message with its source id and role', () => {
    const root = renderTranscript()
    const selection = select(textOf(root, 'first'), 4, textOf(root, 'second'), 8)

    expect(resolveQuoteSelection(selection, root)?.quote).toEqual({
      sourceMessageId: 'assistant-1',
      sourceRole: 'assistant',
      text: expect.stringMatching(/^a partial index\.\s*It keeps$/),
    })
  })

  it('keeps a selection that overshoots into the next message only by whitespace', () => {
    const root = renderTranscript()
    const next = root.querySelector('[data-quote-source="assistant-1"]')
    if (!next) throw new Error('Missing assistant-1 row')
    next.prepend('\n')
    const selection = select(textOf(root, 'ask'), 0, next.firstChild as Text, 1)

    expect(resolveQuoteSelection(selection, root)?.quote).toEqual({
      sourceMessageId: 'user-1',
      sourceRole: 'user',
      text: 'Which index?',
    })
  })

  it('quotes a triple-click that runs on past the Reply chip, measuring only the quoted text', () => {
    const root = renderTranscript()
    const last = root.querySelector('[data-quote-source="assistant-2"]')
    if (!last) throw new Error('Missing assistant-2 row')
    last.append('\n  ')
    const chip = replyChip()
    root.appendChild(chip)
    const composer = document.createElement('p')
    composer.textContent = 'Composer draft'
    document.body.appendChild(composer)
    const selection = select(textOf(root, 'later'), 0, composer.firstChild as Text, 0)

    const resolved = resolveQuoteSelection(selection, root, chip)
    expect(resolved?.quote).toEqual({
      sourceMessageId: 'assistant-2',
      sourceRole: 'assistant',
      text: 'Done.',
    })
    expect(resolved?.range.toString()).toBe('Done.')
    expect(resolveQuoteSelection(selection, root)).toBeNull()
  })

  it('leaves the Reply chip out of the quote when the selection starts before it', () => {
    const root = renderTranscript()
    const chip = replyChip()
    root.prepend(chip)
    const selection = select(root, 0, textOf(root, 'ask'), 12)

    expect(resolveQuoteSelection(selection, root, chip)?.quote.text).toBe('Which index?')
  })

  it.each([
    ['spans two messages', 'ask', 6, 'first', 3],
    ['takes text from an unquotable automated row', 'automated', 0, 'later', 5],
  ])('offers no quote when the selection %s', (_name, startId, startOffset, endId, endOffset) => {
    const root = renderTranscript()
    const selection = select(textOf(root, startId), startOffset, textOf(root, endId), endOffset)

    expect(resolveQuoteSelection(selection, root)).toBeNull()
  })

  it('offers no quote for a collapsed caret, whitespace, or a selection that runs out of the transcript', () => {
    const root = renderTranscript()
    const outside = document.createElement('p')
    outside.textContent = 'Composer draft'
    document.body.appendChild(outside)
    const whitespace = document.createElement('p')
    whitespace.textContent = '   '
    root.querySelector('[data-quote-source="assistant-2"]')?.appendChild(whitespace)

    const ask = textOf(root, 'ask')
    expect(resolveQuoteSelection(select(ask, 2, ask, 2), root)).toBeNull()
    const blank = whitespace.firstChild as Text
    expect(resolveQuoteSelection(select(blank, 0, blank, 3), root)).toBeNull()
    const draft = outside.firstChild as Text
    expect(resolveQuoteSelection(select(textOf(root, 'later'), 0, draft, 8), root)).toBeNull()
  })
})
