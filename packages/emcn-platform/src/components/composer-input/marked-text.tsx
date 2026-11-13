import type { ReactNode, RefObject } from 'react'
import { Icon } from '@sim/emcn/icon'
import type { ComposerMark } from '#platform/components/composer-input/composer-input'
import styles from '#platform/components/composer-input/composer-input.module.css'

interface TagProps {
  text: string
  mark: ComposerMark
}

/**
 * A reference tag (L305): Sim blue at the draft's own weight, its icon drawn over the hidden trigger
 * character so the tag keeps the exact advance of the text beneath it and the caret never drifts.
 */
function Tag({ text, mark }: TagProps) {
  const trigger = text[mark.start]
  return (
    <span className={styles.mark}>
      <span className={styles.trigger} data-trigger={trigger === '/' ? 'slash' : 'at'}>
        <span className={styles.hidden}>{trigger}</span>
        {mark.providerId ? <Icon providerId={mark.providerId} /> : <Icon name={mark.icon} />}
      </span>
      {text.slice(mark.start + 1, mark.end)}
    </span>
  )
}

interface TaggedTextProps {
  text: string
  /** Ordered, non-overlapping ranges of `text`. */
  marks: readonly ComposerMark[]
}

/** Sent text with its reference tags set exactly as the composer set them. */
export function TaggedText({ text, marks }: TaggedTextProps) {
  const runs: ReactNode[] = []
  let cursor = 0
  for (const mark of marks) {
    if (mark.start > cursor) runs.push(text.slice(cursor, mark.start))
    runs.push(<Tag key={mark.start} text={text} mark={mark} />)
    cursor = mark.end
  }
  if (cursor < text.length) runs.push(text.slice(cursor))
  return runs
}

interface MarkedTextProps {
  text: string
  marks: readonly ComposerMark[]
  anchorOffset?: number
  caretAnchorRef?: RefObject<HTMLSpanElement | null>
}

export function MarkedText({ text, marks, anchorOffset, caretAnchorRef }: MarkedTextProps) {
  const runs: ReactNode[] = []
  let cursor = 0

  function addText(end: number) {
    if (anchorOffset !== undefined && anchorOffset >= cursor && anchorOffset < end) {
      runs.push(
        text.slice(cursor, anchorOffset),
        <span key='anchor' ref={caretAnchorRef}>
          {text[anchorOffset]}
        </span>
      )
      cursor = anchorOffset + 1
    }
    if (end > cursor) runs.push(text.slice(cursor, end))
    cursor = end
  }

  for (const mark of marks) {
    addText(mark.start)
    runs.push(<Tag key={mark.start} text={text} mark={mark} />)
    cursor = mark.end
  }
  addText(text.length)
  if (anchorOffset === text.length)
    runs.push(
      <span key='anchor' ref={caretAnchorRef}>
        {'​'}
      </span>
    )
  return (
    <div className={styles.mirror} aria-hidden='true' data-measuring={!marks.length || undefined}>
      {runs}
    </div>
  )
}
