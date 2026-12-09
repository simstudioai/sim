/** @vitest-environment jsdom */
import { act } from 'react'
import { Editor } from '@tiptap/core'
import type { ReactNodeViewProps } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tiptap/react', () => ({
  NodeViewWrapper: 'div',
  ReactNodeViewRenderer: vi.fn(),
}))

vi.mock('@tiptap/y-tiptap', () => ({
  ySyncPluginKey: { getState: vi.fn() },
}))

vi.mock('@/hooks/use-file-content-source', () => ({
  useFileContentSource: () => ({
    resolveImageSrc: (src: string) => src,
    getImageDimensions: () => null,
  }),
}))

vi.mock(
  '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/use-editor-editable',
  () => ({ useEditorEditable: () => true })
)

import { ResizableImageView } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/image'
import { MarkdownImage } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/image-schema'

let host: HTMLDivElement
let root: Root
let editor: Editor

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  editor = new Editor({ extensions: [StarterKit, MarkdownImage] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  editor.destroy()
  host.remove()
})

function pointerEvent(
  type: string,
  { pointerId, clientX = 0, button = 0 }: { pointerId: number; clientX?: number; button?: number }
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    clientX: { value: clientX },
    button: { value: button },
    pointerType: { value: 'touch' },
  })
  return event
}

function renderImage(onUpdate: ReturnType<typeof vi.fn>): HTMLButtonElement {
  editor.commands.setContent({
    type: 'doc',
    content: [
      {
        type: 'image',
        attrs: {
          src: '/image.png',
          alt: '',
          title: null,
          width: null,
          height: '100',
          href: null,
        },
      },
    ],
  })
  editor.on('update', onUpdate)
  const props = {
    node: editor.state.doc.firstChild,
    getPos: () => 0,
    selected: true,
    editor,
  } as unknown as ReactNodeViewProps
  act(() => root.render(<ResizableImageView {...props} />))
  const image = host.querySelector<HTMLImageElement>('img')
  const handle = host.querySelector<HTMLButtonElement>('button[aria-label="Resize image"]')
  if (!image || !handle) throw new Error('Resizable image did not render')
  Object.defineProperty(image, 'offsetWidth', { configurable: true, value: 200 })
  Object.assign(handle, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => true),
    releasePointerCapture: vi.fn(),
  })
  return handle
}

describe('ResizableImageView', () => {
  it('does not commit a resize after live editing becomes unavailable', () => {
    const onUpdate = vi.fn()
    const handle = renderImage(onUpdate)

    act(() => handle.dispatchEvent(pointerEvent('pointerdown', { pointerId: 7, clientX: 100 })))
    act(() => window.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, clientX: 160 })))
    editor.setEditable(false, false)
    act(() => window.dispatchEvent(pointerEvent('pointerup', { pointerId: 7, clientX: 160 })))

    expect(onUpdate).not.toHaveBeenCalled()
  })
})
