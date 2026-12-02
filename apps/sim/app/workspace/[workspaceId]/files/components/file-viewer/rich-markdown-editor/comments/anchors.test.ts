/**
 * @vitest-environment jsdom
 */
import { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { afterEach, describe, expect, it } from 'vitest'
import { FILE_COMMENT_QUOTE_MAX_CHARS } from '@/lib/workspace-files/comments/format'
import {
  captureCommentAnchor,
  flattenDocument,
  resolveCommentAnchor,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'
import { createMarkdownContentExtensions } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/extensions'
import { findMatches } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/find/find-matches'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

/** Parses markdown through the editor's real schema, so positions are real document positions. */
function docFor(markdown: string): ProseMirrorNode {
  const editor = new Editor({ extensions: createMarkdownContentExtensions() })
  editor.commands.setContent(markdown, { contentType: 'markdown' })
  editors.push(editor)
  return editor.state.doc
}

/** The range of the `index`th case-insensitive occurrence of `text`. */
function rangeOf(doc: ProseMirrorNode, text: string, index = 0) {
  const match = findMatches(doc, text).matches[index]
  if (!match) throw new Error(`"${text}" occurrence ${index} is not in the document`)
  return match
}

/** Captures a passage in `source` and returns what it resolves to in `target`. */
function reanchor(source: ProseMirrorNode, from: number, to: number, target: ProseMirrorNode) {
  const captured = captureCommentAnchor(source, from, to)
  if (captured.status !== 'ok') throw new Error(`capture failed: ${captured.status}`)
  const range = resolveCommentAnchor(flattenDocument(target), captured.anchor)
  return range ? target.textBetween(range.from, range.to, '\n') : null
}

describe('comment anchors', () => {
  it('reattaches to the repeated passage its context points at, not the first one', () => {
    const markdown = 'We ship it on Monday.\n\nIf QA passes we ship it on Friday instead.'
    const doc = docFor(markdown)
    const second = rangeOf(doc, 'ship it', 1)

    const moved = docFor(`A new opening line.\n\n${markdown}`)
    const captured = captureCommentAnchor(doc, second.from, second.to)
    if (captured.status !== 'ok') throw new Error('capture failed')
    const range = resolveCommentAnchor(flattenDocument(moved), captured.anchor)

    expect(range && moved.textBetween(range.from, range.to)).toBe('ship it')
    expect(range?.from).toBe(rangeOf(moved, 'ship it', 1).from)
  })

  it('detaches instead of moving to another copy of the quote whose surroundings do not match', () => {
    const markdown = 'We ship it on Monday.\n\nIf QA passes we ship it on Friday instead.'
    const doc = docFor(markdown)
    const second = rangeOf(doc, 'ship it', 1)
    const captured = captureCommentAnchor(doc, second.from, second.to)
    if (captured.status !== 'ok') throw new Error('capture failed')

    const rewritten = docFor('We ship it on Monday.\n\nThe Friday plan is cancelled.')

    expect(resolveCommentAnchor(flattenDocument(rewritten), captured.anchor)).toBeNull()
  })

  it('detaches when only whitespace is left between the passage context', () => {
    const doc = docFor('The rollout plan keeps the beta group small and steady for two weeks.')
    const passage = rangeOf(doc, 'small and steady')
    const captured = captureCommentAnchor(doc, passage.from, passage.to)
    if (captured.status !== 'ok') throw new Error('capture failed')

    const emptied = docFor('The rollout plan keeps the beta group   for two weeks.')

    expect(resolveCommentAnchor(flattenDocument(emptied), captured.anchor)).toBeNull()
  })

  it('anchors a passage that runs across two paragraphs', () => {
    const doc = docFor('The first paragraph ends here.\n\nThe second one starts here.')
    const from = rangeOf(doc, 'ends here').from
    const to = rangeOf(doc, 'The second').to

    expect(captureCommentAnchor(doc, from, to)).toMatchObject({
      status: 'ok',
      anchor: { exact: 'ends here.\nThe second' },
    })
    expect(reanchor(doc, from, to, doc)).toBe('ends here.\nThe second')
  })

  it('follows a passage that crosses a formatting mark after text is added before it', () => {
    const doc = docFor('Budget review.\n\nWe need the **final** numbers by Tuesday.')
    const { from } = rangeOf(doc, 'final numbers')
    const { to } = rangeOf(doc, 'by Tuesday')
    const edited = docFor(
      '# Notes\n\nBudget review, moved up.\n\nWe need the **final** numbers by Tuesday.'
    )

    expect(reanchor(doc, from, to, edited)).toBe('final numbers by Tuesday')
  })

  it('stays on a passage after a word inside it is corrected', () => {
    const doc = docFor('Billing migrations are risky. We should run them in smal batches first.')
    const { from, to } = rangeOf(doc, 'run them in smal batches')
    const corrected = docFor(
      'Billing migrations are risky. We should run them in small batches first.'
    )

    expect(reanchor(doc, from, to, corrected)).toBe('run them in small batches')
  })

  it('follows a corrected word in a passage that opens or closes the file', () => {
    const body = 'Launch moves to March. Marketing needs the copy reviewed before then.'
    const source = docFor(body)
    const opening = rangeOf(source, 'Launch moves')
    const closing = rangeOf(source, 'before then.')

    expect(
      reanchor(source, opening.from, opening.to, docFor(body.replace('Launch', 'Lanuch')))
    ).toBe('Lanuch moves')
    expect(
      reanchor(
        source,
        closing.from,
        closing.to,
        docFor(body.replace('before then.', 'befor then.'))
      )
    ).toBe('befor then.')
  })

  it('follows an edited passage rather than another copy of its old words', () => {
    const body =
      'On Monday we ship it to everyone in the beta group today. Notes follow. On Monday we ship it again.'
    const source = docFor(body)
    const passage = rangeOf(source, 'ship it')
    const edited = docFor(body.replace('ship it to', 'ship this to'))

    expect(reanchor(source, passage.from, passage.to, edited)).toBe('ship this')
  })

  it('keeps the original words when new ones are typed right beside them', () => {
    const body = 'We should review the budget carefully before Tuesday.'
    const source = docFor(body)
    const passage = rangeOf(source, 'budget')

    expect(
      reanchor(
        source,
        passage.from,
        passage.to,
        docFor(body.replace('the budget', 'the final budget'))
      )
    ).toBe('budget')
  })

  it('finds the right repeat even past hundreds of earlier occurrences', () => {
    const filler = Array.from({ length: 260 }, (_, index) => `the step ${index}.`).join(' ')
    const doc = docFor(`${filler} Finally the target sentence.`)
    const last = findMatches(doc, 'the').matches.at(-1)
    if (!last) throw new Error('no match')

    const captured = captureCommentAnchor(doc, last.from, last.to)
    if (captured.status !== 'ok') throw new Error('capture failed')
    const range = resolveCommentAnchor(flattenDocument(doc), captured.anchor)
    expect(range?.from).toBe(last.from)
  })

  it('reports a passage that was deleted as detached', () => {
    const doc = docFor('Keep this sentence.\n\nRemove this one later.')
    const { from, to } = rangeOf(doc, 'Remove this one')

    expect(reanchor(doc, from, to, docFor('Keep this sentence.'))).toBeNull()
  })

  it('keeps positions exact around an inline mention chip', () => {
    const doc = docFor('Ask [Alice](sim:user/u1) about the budget today.')
    const { from, to } = rangeOf(doc, 'about the budget')

    expect(captureCommentAnchor(doc, from, to)).toMatchObject({
      status: 'ok',
      anchor: { exact: 'about the budget' },
    })
    expect(reanchor(doc, from, to, doc)).toBe('about the budget')
  })

  it('anchors a select-all across lists, tables and dividers', () => {
    const doc = docFor('Intro.\n\n- one\n- two\n\n---\n\n| a | b |\n| - | - |\n| c | d |\n\nOutro.')
    const captured = captureCommentAnchor(doc, 0, doc.content.size)
    if (captured.status !== 'ok') throw new Error(`capture failed: ${captured.status}`)
    expect(captured.anchor.exact.startsWith('Intro.')).toBe(true)
    expect(captured.anchor.exact.endsWith('Outro.')).toBe(true)
    const range = resolveCommentAnchor(flattenDocument(doc), captured.anchor)
    expect(range && doc.textBetween(range.from, range.to, '\n')).toBe(captured.anchor.exact)
  })

  it('refuses a whitespace-only selection and one longer than the quote limit', () => {
    const doc = docFor(`Start.\n\n${'word '.repeat(FILE_COMMENT_QUOTE_MAX_CHARS / 4)}\n\nEnd.`)
    const start = rangeOf(doc, 'Start.')
    const end = rangeOf(doc, 'End.')

    expect(captureCommentAnchor(doc, start.to, rangeOf(doc, 'word').from).status).toBe('empty')
    expect(captureCommentAnchor(doc, start.from, end.to).status).toBe('too_long')
  })
})
