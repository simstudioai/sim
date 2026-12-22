/** @vitest-environment jsdom */
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMarkdownEditorExtensions } from '@/components/file-viewer/rich-markdown-editor/editor-extensions'
import {
  beginImageUploads,
  finishImageUpload,
  removeImageUpload,
} from '@/components/file-viewer/rich-markdown-editor/image-upload'
import {
  filterSlashCommands,
  insertBlock,
} from '@/components/file-viewer/rich-markdown-editor/slash-commands'

let editor: Editor | undefined
afterEach(() => {
  editor?.destroy()
  editor = undefined
})

describe('insertBlock', () => {
  it.each(['Table', 'Divider', 'Heading 1', 'Bulleted list', 'Code block'])(
    'keeps selected paragraphs as they are when %s is inserted on the blank line the selection ends on',
    (title) => {
      editor = new Editor({
        extensions: createMarkdownEditorExtensions({ placeholder: '' }),
        content: '<p>keep one</p><p>keep two</p><p></p>',
      })
      editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
      const [command] = filterSlashCommands(title)

      insertBlock(editor, command)

      const blocks = editor.getJSON().content ?? []
      expect(blocks.slice(0, 2)).toEqual([
        { type: 'paragraph', content: [{ type: 'text', text: 'keep one' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'keep two' }] },
      ])
      expect(blocks[2]?.type).not.toBe('paragraph')
    }
  )

  it('leaves the document as it was when the image picker is cancelled, and adds a chosen image after the block', () => {
    const live = new Editor({
      extensions: createMarkdownEditorExtensions({ placeholder: '' }),
      content: '<p>one</p><p>two</p>',
    })
    editor = live
    live.commands.setTextSelection(2)
    const before = live.getJSON()
    let anchor = ''
    live.storage.slashCommand.insertImage = (at) => {
      anchor = beginImageUploads(live, { from: at, to: at }, [''])[0]
    }
    const [image] = filterSlashCommands('Image')

    insertBlock(live, image)
    removeImageUpload(live, anchor)
    expect(live.getJSON()).toEqual(before)

    insertBlock(live, image)
    expect(finishImageUpload(live, anchor, '/chosen.png', 'Chosen')).toBe(true)
    expect(live.getJSON().content?.map((block) => block.type)).toEqual([
      'paragraph',
      'image',
      'paragraph',
    ])
  })
})
