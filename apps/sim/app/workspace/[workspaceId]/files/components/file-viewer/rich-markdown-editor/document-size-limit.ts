import { Extension } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { Plugin } from '@tiptap/pm/state'

interface DocumentSizeLimitOptions {
  /** Counted as the editor counts positions: a character each, and two for every block. */
  maxSize: number
  /** Whether the last edit made here was refused for length, or left room again. */
  onFullChange: (isFull: boolean) => void
}

/**
 * Stops a document from being written past the size its host can save. What is already there stays,
 * however long, and can always be shortened; only an edit made here that would lengthen it past the
 * limit is refused, since refusing one that arrived from the shared document would leave the two
 * apart.
 */
export function createDocumentSizeLimit({
  maxSize,
  onFullChange,
}: DocumentSizeLimitOptions): Extension {
  return Extension.create({
    name: 'documentSizeLimit',
    addProseMirrorPlugins() {
      let isFull = false
      const report = (next: boolean) => {
        if (next === isFull) return
        isFull = next
        // Reported once the transaction is settled, which is no time to render.
        queueMicrotask(() => onFullChange(next))
      }
      return [
        new Plugin({
          filterTransaction(transaction, state) {
            if (!transaction.docChanged || isChangeOrigin(transaction)) return true
            const size = transaction.doc.content.size
            const fits = size <= maxSize || size <= state.doc.content.size
            report(!fits)
            return fits
          },
        }),
      ]
    },
  })
}
