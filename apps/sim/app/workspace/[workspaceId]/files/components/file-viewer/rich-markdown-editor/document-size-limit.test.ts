/** @vitest-environment jsdom */

import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
  createDocumentSizeLimit,
  type DocumentSizeProblem,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/document-size-limit'
import { createMarkdownContentExtensions } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/extensions'

/** One paragraph takes two positions besides its text. */
const MAX_SIZE = 12
const MAX_BYTES = 20
const opened: Editor[] = []

function open(doc: Y.Doc) {
  const reports: DocumentSizeProblem[] = []
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      ...createMarkdownContentExtensions({}, { disableHistory: true }),
      Collaboration.configure({ document: doc }),
      createDocumentSizeLimit({
        maxSize: MAX_SIZE,
        maxBytes: MAX_BYTES,
        onProblemChange: (problem) => reports.push(problem),
      }),
    ],
  })
  opened.push(editor)
  return { editor, reports, type: (text: string) => editor.commands.insertContentAt(1, text) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const editor of opened.splice(0)) editor.destroy()
  vi.useRealTimers()
})

describe('a document at its length limit', () => {
  it('refuses what would lengthen it, says so, and takes writing again once shortened', async () => {
    const { editor, reports, type } = open(new Y.Doc())
    type('ten chars!')
    type('x')
    expect(editor.getText()).toBe('ten chars!')
    editor.commands.deleteRange({ from: 1, to: 5 })
    type('now ')
    expect(editor.getText()).toBe('now chars!')
    await Promise.resolve()
    expect(reports).toEqual(['full', null])
  })

  it('says when it cannot be saved, though short enough to write, until it is cut', async () => {
    const { editor, reports, type } = open(new Y.Doc())
    type('\u4f1a\u8b70\u4f1a\u8b70\u4f1a\u8b70\u4f1a\u8b70')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(editor.getText()).toHaveLength(8)
    expect(reports).toEqual(['unsavable'])
    editor.commands.deleteRange({ from: 1, to: 4 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reports).toEqual(['unsavable', null])
  })

  it('has room again once someone else shortens it', async () => {
    const doc = new Y.Doc()
    const { reports, type } = open(doc)
    type('ten chars!')
    type('x')
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const paragraph = other.getXmlFragment('default').get(0) as Y.XmlElement
    const text = paragraph.get(0) as Y.XmlText
    text.delete(0, 4)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    await vi.advanceTimersByTimeAsync(0)
    expect(reports).toEqual(['full', null])
  })

  it('still shows what someone else wrote past it, and can be shortened a little at a time', () => {
    const doc = new Y.Doc()
    const { editor, type } = open(doc)
    type('mine')
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const paragraph = other.getXmlFragment('default').get(0) as Y.XmlElement
    const text = paragraph.get(0) as Y.XmlText
    text.insert(text.length, ' and theirs, at length')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    expect(editor.getText()).toBe('mine and theirs, at length')
    editor.commands.deleteRange({ from: 1, to: 2 })
    expect(editor.getText()).toBe('ine and theirs, at length')
    type('m')
    expect(editor.getText()).toBe('ine and theirs, at length')
  })
})
