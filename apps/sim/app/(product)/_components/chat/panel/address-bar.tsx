'use client'

import { type KeyboardEvent, useId, useRef, useState } from 'react'
import { Input } from '@sim/emcn/field/inputs'
import { ComposerSuggestions } from '@sim/emcn-platform/composer-input/suggestions'

interface AddressBarProps {
  address: string
  /** Links the browser knows, most recent first: what it visited and what the panel lists. */
  links: readonly string[]
  onVisit: (address: string) => void
}

/**
 * The browser's address bar (docs/platform-brief.md L545): a search that suggests the links it
 * knows as you type, in the menu's rows. Arrow keys move through them, Enter opens the highlighted
 * one or what was typed, and Escape closes them.
 */
export function AddressBar({ address, links, onVisit }: AddressBarProps) {
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const frame = useRef<HTMLFormElement>(null)
  const [draft, setDraft] = useState(address)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const query = draft.trim().toLowerCase()
  const matches = links.filter((link) => link !== draft && link.toLowerCase().includes(query))
  const showing = open && matches.length > 0
  function visit(next: string) {
    setOpen(false)
    setDraft(next)
    onVisit(next)
  }
  function navigate(event: KeyboardEvent<HTMLFormElement>) {
    if (!showing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((active + step + matches.length) % matches.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      visit(matches[active] ?? draft.trim())
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }
  return (
    <form
      ref={frame}
      onKeyDown={navigate}
      onSubmit={(event) => {
        event.preventDefault()
        visit(draft.trim())
      }}
    >
      <Input
        label='Browser address'
        name='address'
        inputRef={field}
        value={draft}
        onChange={(value) => {
          setDraft(value)
          setActive(0)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        placeholder='Search or enter a URL'
        autoComplete='off'
      />
      {showing && (
        <ComposerSuggestions
          label='Suggested links'
          empty='No matching links'
          id={id}
          items={matches.map((link) => ({ name: link, group: 'Links', icon: 'I041' }))}
          active={active}
          onHighlight={setActive}
          onSelect={(index) => {
            const link = matches[index]
            if (link) visit(link)
          }}
          onDismiss={() => setOpen(false)}
          anchor={frame}
          input={field}
          grouped={false}
          side='bottom'
        />
      )}
    </form>
  )
}
