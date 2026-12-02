'use client'

import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  ComposerActionButton,
  chipFieldSurfaceClass,
  chipFieldTextClass,
  cn,
} from '@sim/emcn'
import { ArrowUp } from '@sim/emcn/icons'
import {
  FILE_COMMENT_BODY_MAX_CHARS,
  formatPersonMention,
  parseCommentBody,
} from '@/lib/workspace-files/comments/format'
import { UserAvatar } from '@/app/workspace/[workspaceId]/components/user-avatar/user-avatar'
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
/** Tallest the box grows while typing before it scrolls instead. */
const MAX_INPUT_HEIGHT_PX = 160

interface MentionQuery {
  /** Index of the `@` in the text. */
  start: number
  query: string
}

/** A person picked from the list, at the `@Name` it occupies in the composer's text. */
interface PlacedMention {
  start: number
  name: string
  userId: string
}

function mentionEnd(mention: PlacedMention): number {
  return mention.start + mention.name.length + 1
}

/** A stored body as the composer shows it: each mention becomes `@Name` at a known position. */
function toDraft(body: string): { text: string; mentions: PlacedMention[] } {
  let text = ''
  const mentions: PlacedMention[] = []
  for (const segment of parseCommentBody(body)) {
    if (segment.kind === 'mention') {
      mentions.push({ start: text.length, name: segment.text, userId: segment.userId })
      text += `@${segment.text}`
    } else {
      text += segment.text
    }
  }
  return { text, mentions }
}

/**
 * Carries mentions across an edit from `before` to `after`: those wholly before or after the
 * changed span keep their place (shifted by the change in length), and any the edit touched are
 * dropped, so retyping part of a name turns it back into plain text instead of a stale link.
 */
function carryMentions(
  mentions: readonly PlacedMention[],
  before: string,
  after: string
): PlacedMention[] {
  let prefix = 0
  const shortest = Math.min(before.length, after.length)
  while (prefix < shortest && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++
  }
  const changedEnd = before.length - suffix
  const delta = after.length - before.length
  return mentions.flatMap((mention) => {
    if (mentionEnd(mention) <= prefix) return [mention]
    if (mention.start >= changedEnd) return [{ ...mention, start: mention.start + delta }]
    return []
  })
}

/** The composer's text as a stored body, with each placed `@Name` written as its mention link. */
function toBody(text: string, mentions: readonly PlacedMention[]): string {
  let body = text
  for (const mention of [...mentions].sort((a, b) => b.start - a.start)) {
    if (body.slice(mention.start, mentionEnd(mention)) !== `@${mention.name}`) continue
    body =
      body.slice(0, mention.start) +
      formatPersonMention(mention.userId, mention.name) +
      body.slice(mentionEnd(mention))
  }
  return body.trim()
}

function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const match = MENTION_QUERY_RE.exec(text.slice(0, caret))
  if (!match) return null
  return { start: caret - match[2].length - 1, query: match[2] }
}

interface CommentComposerProps {
  members: readonly WorkspaceMember[]
  placeholder: string
  /** Names the send button for assistive tech, e.g. "Comment" or "Reply". */
  submitLabel: string
  initialBody?: string
  autoFocus?: boolean
  isPending?: boolean
  onSubmit: (body: string) => void
  onCancel?: () => void
  /** Receives the unsent body after every change, so a caller can restore it into a new composer. */
  onDraftChange?: (body: string) => void
}

/**
 * Writes a comment. Typing `@` lists the workspace's members; picking one inserts `@Name`, which is
 * saved as a mention of that exact person (two members may share a name) and notifies them.
 * One line that grows with the text: Enter sends, Shift-Enter starts a new line, Escape cancels.
 * Read-only while sending, since the box clears or closes once the send lands.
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
  onDraftChange,
}: CommentComposerProps) {
  const [initial] = useState(() => toDraft(initialBody ?? ''))
  const [text, setText] = useState(initial.text)
  const [mentions, setMentions] = useState(initial.mentions)
  const [query, setQuery] = useState<MentionQuery | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Where the caret goes once a picked mention is in the text; placed before any further typing. */
  const pendingCaretRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current
    if (caret === null) return
    pendingCaretRef.current = null
    textareaRef.current?.focus()
    textareaRef.current?.setSelectionRange(caret, caret)
  })

  const [focusOnMount] = useState(autoFocus)
  useLayoutEffect(() => {
    if (focusOnMount) textareaRef.current?.focus()
  }, [focusOnMount])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_INPUT_HEIGHT_PX)}px`
  }, [text])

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

  const update = (nextText: string, nextMentions: PlacedMention[]) => {
    setText(nextText)
    setMentions(nextMentions)
    onDraftChange?.(toBody(nextText, nextMentions))
  }

  const pick = (member: WorkspaceMember) => {
    if (!query) return
    const caret = query.start + 1 + query.query.length
    const inserted = `@${member.name} `
    const next = text.slice(0, query.start) + inserted + text.slice(caret)
    update(next, [
      ...carryMentions(mentions, text, next),
      { start: query.start, name: member.name, userId: member.userId },
    ])
    setQuery(null)
    pendingCaretRef.current = query.start + inserted.length
  }

  const submit = () => {
    if (canSubmit) onSubmit(body)
  }

  const keyboard = useSuggestionKeyboard(suggestions, pick, listRef)

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (suggestions.length > 0) {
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
    if (event.key === 'Enter' && !event.shiftKey) {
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
    <div className='flex flex-col gap-1.5'>
      <div className='relative'>
        <div
          className={cn(
            'flex items-end gap-1 py-1 pr-1 pl-2.5',
            chipFieldSurfaceClass,
            tooLong && 'border-[var(--text-error)]'
          )}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-invalid={tooLong || undefined}
            readOnly={isPending}
            className={cn(
              'min-w-0 flex-1 resize-none self-center bg-transparent py-0.5',
              chipFieldTextClass
            )}
            onChange={(event) => {
              const next = event.target.value
              update(next, carryMentions(mentions, text, next))
              syncQuery(next, event.target.selectionStart)
            }}
            onSelect={(event) =>
              syncQuery(event.currentTarget.value, event.currentTarget.selectionStart)
            }
            onBlur={() => setQuery(null)}
            onKeyDown={handleKeyDown}
          />
          {onCancel && (
            <Button variant='ghost' size='sm' onClick={onCancel}>
              Cancel
            </Button>
          )}
          <ComposerActionButton
            size='sm'
            aria-label={submitLabel}
            active={canSubmit}
            disabled={!canSubmit}
            onClick={submit}
          >
            <ArrowUp className='block size-[14px] text-white dark:text-black' />
          </ComposerActionButton>
        </div>
        {suggestions.length > 0 && (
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
                <UserAvatar userId={member.userId} name={member.name} image={member.image} />
                <span>{member.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {tooLong && (
        <p className='text-[var(--text-error)] text-caption'>
          Keep comments under {FILE_COMMENT_BODY_MAX_CHARS.toLocaleString()} characters
        </p>
      )}
    </div>
  )
}
