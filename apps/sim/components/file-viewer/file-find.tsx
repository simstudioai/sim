'use client'

import { type ComponentProps, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import styles from '@/components/file-viewer/file-find.module.css'
import { FindBar } from '@/components/find-bar/find-bar'
import { type FindText, useTextFind } from '@/components/find-bar/use-text-find'

/** A document's text, page by page, the pages' pictures aside. */
const DOCUMENT_TEXT: FindText = {
  root: '[data-page]',
  excluded: '[aria-hidden="true"]',
  block: 'p, h1, h2, h3, h4, h5, h6, pre, li, td, th, [data-page]',
  keep: 'first',
  highlight: 'document-find',
}

/** Find in a document whose pages hold their text, all of them at once. */
export function useDocumentFind(frame: HTMLElement | null, enabled: boolean) {
  const frameRef = useRef(frame)
  frameRef.current = frame
  return useTextFind({
    find: DOCUMENT_TEXT,
    enabled,
    contentRef: frameRef,
    viewportRef: frameRef,
  })
}

/** Opens an open file's find from its host's bar, for whoever does not know the key. */
export function FindButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Button iconLeft='I089' onClick={onOpen}>
      Find
    </Button>
  )
}

/** The find bar over the top of an open file. */
export function FileFindBar(props: ComponentProps<typeof FindBar>) {
  return (
    <div className={styles.frame}>
      <FindBar {...props} />
    </div>
  )
}

/** The find bar of a document, while it is open. */
export function DocumentFindBar({ find }: { find: ReturnType<typeof useDocumentFind> }) {
  if (!find.isOpen) return null
  return (
    <FileFindBar
      label='Find in document'
      query={find.query}
      onQueryChange={find.onQueryChange}
      inputRef={find.inputRef}
      results={find.results}
      canStep={find.canStep}
      onStep={find.step}
      onClose={find.close}
    />
  )
}
