/** @vitest-environment jsdom */

import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createDocumentSizeLimit } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/document-size-limit'
import { createMarkdownContentExtensions } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/extensions'

/** One paragraph takes two positions besides its text. */
const MAX_SIZE = 12
const opened: Editor[] = []

function open(doc: Y.Doc) {
  const reports: boolean[] = []
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      ...createMarkdownContentExtensions({}, { disableHistory: true }),
      Collaboration.configure({ document: doc }),
      createDocumentSizeLimit({ maxSize: MAX_SIZE, onFullChange: (full) => reports.push(full) }),
    ],
  })
  opened.push(editor)
  return { editor, reports, type: (text: string) => editor.commands.insertContentAt(1, text) }
}

afterEach(() => {
  for (const editor of opened.splice(0)) editor.destroy()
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
    expect(reports).toEqual([true, false])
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
