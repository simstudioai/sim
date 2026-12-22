'use client'

import { useState } from 'react'
import { Menu } from '@sim/emcn/menu'

/** A heading of an open file, by its depth from 1, and the way to it. */
export interface FileHeading {
  title: string
  level: number
  onSelect: () => void
}

/** The headings a contents menu lists: any deeper is a detail of the page it is on. */
export const CONTENTS_DEPTH = 3

const LEVEL_GLYPHS = ['heading-1', 'heading-2', 'heading-3'] as const

/** A file's headings, read as the menu opens and searched in it, each scrolling the file to itself. */
export function ContentsMenu({ headings }: { headings: () => readonly FileHeading[] }) {
  const [query, setQuery] = useState('')
  const matching = () => {
    const term = query.trim().toLowerCase()
    return headings().filter(({ title }) => title.toLowerCase().includes(term))
  }
  return (
    <Menu
      label='Contents'
      icon='list-bulleted'
      triggerText='Contents'
      triggerSize='default'
      search={{ label: 'Search contents', value: query, onValueChange: setQuery }}
      onOpenChange={(open) => {
        if (!open) setQuery('')
      }}
      actions={() =>
        matching().map(({ title, level, onSelect }, index) => ({
          id: String(index),
          label: title,
          icon: LEVEL_GLYPHS[level - 1],
          onSelect,
        }))
      }
    />
  )
}
