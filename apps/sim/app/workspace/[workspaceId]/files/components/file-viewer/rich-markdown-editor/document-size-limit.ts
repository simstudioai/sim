import { utf8ByteLength } from '@sim/utils/paste'
import { Extension } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { Plugin } from '@tiptap/pm/state'

/** Markdown is written out whole to be measured, so only once writing pauses. */
const MEASURE_DELAY_MS = 1_000

/**
 * - `full`: the last edit made here was refused. What is there is saved.
 * - `unsavable`: the document takes more bytes than its host saves, so nothing is until it is cut.
 */
export type DocumentSizeProblem = 'full' | 'unsavable' | null

interface DocumentSizeLimitOptions {
  /** Counted as the editor counts positions: a character each, and two for every block. */
  maxSize: number
  /** The most the document may take as Markdown, in bytes. */
  maxBytes: number
  onProblemChange: (problem: DocumentSizeProblem) => void
}

/**
 * Stops a document from being written past the size its host can save. What is already there stays,
 * however long, and can always be shortened; only an edit made here that would lengthen it past the
 * limit is refused, since refusing one that arrived from the shared document would leave the two
 * apart. Markdown can outgrow its bytes well within that limit, as a wide table does, which only
 * writing it out tells, so that is reported rather than refused.
 */
export function createDocumentSizeLimit({
  maxSize,
  maxBytes,
  onProblemChange,
}: DocumentSizeLimitOptions): Extension {
  return Extension.create({
    name: 'documentSizeLimit',
    addProseMirrorPlugins() {
      const { editor } = this
      let isFull = false
      let isUnsavable = false
      let reported: DocumentSizeProblem = null
      const report = () => {
        const problem = isUnsavable ? 'unsavable' : isFull ? 'full' : null
        if (problem === reported) return
        reported = problem
        // Reported once the transaction is settled, which is no time to render.
        queueMicrotask(() => onProblemChange(problem))
      }
      const measure = () => {
        isUnsavable = utf8ByteLength(editor.getMarkdown(), maxBytes) > maxBytes
        report()
      }
      return [
        new Plugin({
          filterTransaction(transaction, state) {
            if (!transaction.docChanged || isChangeOrigin(transaction)) return true
            const size = transaction.doc.content.size
            const fits = size <= maxSize || size <= state.doc.content.size
            if (!fits) {
              isFull = true
              report()
            }
            return fits
          },
          view() {
            let measuring: ReturnType<typeof setTimeout> | undefined
            return {
              update({ state }, before) {
                if (state.doc === before.doc) return
                isFull = isFull && state.doc.content.size >= maxSize
                report()
                clearTimeout(measuring)
                measuring = setTimeout(measure, MEASURE_DELAY_MS)
              },
              destroy: () => clearTimeout(measuring),
            }
          },
        }),
      ]
    },
  })
}
