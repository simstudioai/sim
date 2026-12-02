'use client'

import { type KeyboardEvent, useMemo, useRef, useState } from 'react'
import { Avatar, Chip, ChipTextarea, cn } from '@sim/emcn'
import {
  FILE_COMMENT_BODY_MAX_CHARS,
  formatPersonMention,
  parseCommentBody,
} from '@/lib/workspace-files/comments/format'
import {
  SUGGESTION_ITEM_CLASS,
  SUGGESTION_SCROLL_CLASS,
  SUGGESTION_SURFACE_CLASS,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/suggestion-menu-chrome'
import { useSuggestionKeyboard } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/use-suggestion-keyboard'
import type { WorkspaceMember } from '@/hooks/queries/workspace'

/** Most people listed under an `@` at once; typing more of a name narrows the rest in. */
const MAX_SUGGESTIONS = 6
/** An `@` that starts a word, and what has been typed after it, right before the caret. */
const MENTION_QUERY_RE = /(^|\s)@([^\s@]{0,40})$/

interface MentionQuery {
  /** Index of the `@` in the text. */
  start: number
  query: string
}

/** A stored body as the composer shows it: mentions become `@Name`, remembered by name. */
function toDraft(body: string): { text: string; mentions: Map<string, string> } {
  const mentions = new Map<string, string>()
  const text = parseCommentBody(body)
    .map((segment) => {
      if (segment.kind !== 'mention' || !segment.userId) return segment.text
      mentions.set(segment.text, segment.userId)
      return `@${segment.text}`
    })
    .join('')
  return { text, mentions }
}

/** The composer's text as a stored body: each `@Name` picked from the list becomes a mention. */
function toBody(text: string, mentions: ReadonlyMap<string, string>): string {
  let body = text.trim()
  const names = [...mentions.keys()].sort((a, b) => b.length - a.length)
  for (const name of names) {
    const userId = mentions.get(name)
    if (userId) body = body.split(`@${name}`).join(formatPersonMention(userId, name))
  }
  return body
}

function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const match = MENTION_QUERY_RE.exec(text.slice(0, caret))
  if (!match) return null
  return { start: caret - match[2].length - 1, query: match[2] }
}

interface CommentComposerProps {
  members: readonly WorkspaceMember[]
  placeholder: string
  submitLabel: string
  initialBody?: string
  autoFocus?: boolean
  isPending?: boolean
  onSubmit: (body: string) => void
  onCancel?: () => void
}

/**
 * Writes a comment. Typing `@` lists the workspace's members; picking one inserts `@Name`, which is
 * saved as a mention that notifies them. Mod-Enter posts and Escape cancels.
 */
export function CommentComposer({
  members,
  placeholder,
  submitLabel,
  initialBody,
  autoFocus,
  isPending = false,
  onSubmit,
  onCancel,
}: CommentComposerProps) {
  const [initial] = useState(() => toDraft(initialBody ?? ''))
  const [text, setText] = useState(initial.text)
  const [mentions, setMentions] = useState(initial.mentions)
  const [query, setQuery] = useState<MentionQuery | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const suggestions = useMemo(() => {
    if (!query) return []
    const needle = query.query.toLowerCase()
    return members
      .filter((member) => member.name.toLowerCase().includes(needle))
      .slice(0, MAX_SUGGESTIONS)
  }, [members, query])

  const body = toBody(text, mentions)
  const tooLong = body.length > FILE_COMMENT_BODY_MAX_CHARS
  const canSubmit = body.length > 0 && !tooLong && !isPending

  const syncQuery = (value: string, caret: number) => setQuery(findMentionQuery(value, caret))

  const pick = (member: WorkspaceMember) => {
    if (!query) return
    const caret = query.start + 1 + query.query.length
    const inserted = `@${member.name} `
    const next = text.slice(0, query.start) + inserted + text.slice(caret)
    setText(next)
    setMentions((current) => new Map(current).set(member.name, member.userId))
    setQuery(null)
    const nextCaret = query.start + inserted.length
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const submit = () => {
    if (canSubmit) onSubmit(body)
  }

  const keyboard = useSuggestionKeyboard(suggestions, pick, listRef)

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (query && suggestions.length > 0) {
      if (keyboard.onKeyDown({ event: event.nativeEvent })) {
        event.preventDefault()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setQuery(null)
        return
      }
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
      return
    }
    if (event.key === 'Escape' && onCancel) {
      event.preventDefault()
      onCancel()
    }
  }

  return (
    <div className='relative flex flex-col gap-2'>
      <ChipTextarea
        ref={textareaRef}
        rows={2}
        value={text}
        placeholder={placeholder}
        autoFocus={autoFocus}
        error={tooLong}
        aria-label={placeholder}
        className='max-h-[200px] min-h-[56px]'
        onChange={(event) => {
          setText(event.target.value)
          syncQuery(event.target.value, event.target.selectionStart)
        }}
        onSelect={(event) =>
          syncQuery(event.currentTarget.value, event.currentTarget.selectionStart)
        }
        onBlur={() => setQuery(null)}
        onKeyDown={handleKeyDown}
      />
      {query && suggestions.length > 0 && (
        <div
          ref={listRef}
          role='listbox'
          aria-label='Mention someone'
          className={cn(
            'absolute top-full left-0 z-[var(--z-dropdown)] mt-1',
            SUGGESTION_SURFACE_CLASS,
            SUGGESTION_SCROLL_CLASS
          )}
        >
          {suggestions.map((member, index) => (
            <button
              key={member.userId}
              type='button'
              role='option'
              tabIndex={-1}
              aria-selected={index === keyboard.activeIndex}
              data-index={index}
              className={cn(
                SUGGESTION_ITEM_CLASS,
                index === keyboard.activeIndex && 'bg-[var(--surface-active)]'
              )}
              onMouseEnter={() => keyboard.setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(member)}
            >
              <Avatar size='xs' name={member.name} src={member.image ?? undefined} />
              <span>{member.name}</span>
            </button>
          ))}
        </div>
      )}
      {tooLong && (
        <p className='text-[var(--text-error)] text-caption'>
          Keep comments under {FILE_COMMENT_BODY_MAX_CHARS.toLocaleString()} characters
        </p>
      )}
      <div className='flex items-center justify-end gap-1.5'>
        {onCancel && <Chip onClick={onCancel}>Cancel</Chip>}
        <Chip variant='primary' disabled={!canSubmit} onClick={submit}>
          {submitLabel}
        </Chip>
      </div>
    </div>
  )
}
