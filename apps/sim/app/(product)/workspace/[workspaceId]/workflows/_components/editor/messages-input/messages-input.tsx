'use client'

import { useId, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { generateShortId } from '@sim/utils/id'
import { isEqual } from 'es-toolkit'
import {
  type SubBlockConfig,
  useAccessibleReferencePrefixes,
  useSubBlockInput,
  useSubBlockValue,
} from '@/app/(product)/_lib/data/workflow-editor'
import { useActiveSearchTarget } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/active-search-target/active-search-target'
import { getActiveWorkflowSearchHighlight } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/search-highlight'
import {
  type Message,
  type MessageRole,
  toMessages,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/messages-input/messages'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/messages-input/messages-input.module.css'
import { ReferenceField } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/reference-field/reference-field'

interface MessagesInputProps {
  blockId: string
  subBlockId: string
  config: SubBlockConfig
  isPreview?: boolean
  previewValue?: unknown
  disabled?: boolean
}

/** The messages on screen, each with the stable key its row keeps while the list reorders. */
interface MessageRows {
  ids: string[]
  messages: Message[]
}

const DEFAULT_MESSAGES: Message[] = [{ role: 'user', content: '' }]

const ROLE_OPTIONS = [
  { label: 'System', value: 'system' },
  { label: 'User', value: 'user' },
  { label: 'Assistant', value: 'assistant' },
]

const withIds = (messages: Message[]): MessageRows => ({
  ids: messages.map(() => generateShortId()),
  messages,
})

function insertAt<Item>(items: Item[], index: number, item: Item): Item[] {
  return [...items.slice(0, index), item, ...items.slice(index)]
}

function swap<Item>(items: Item[], from: number, to: number): Item[] {
  const next = [...items]
  next[from] = items[to]
  next[to] = items[from]
  return next
}

/**
 * The Agent block's message history, stored as `[{ role, content }]`: each message picks its role
 * and takes references after `<` and secrets after `{{`; messages are added below, removed and
 * moved, and Tab steps between them.
 */
export function MessagesInput({
  blockId,
  subBlockId,
  config,
  isPreview = false,
  previewValue,
  disabled = false,
}: MessagesInputProps) {
  const baseId = useId()
  const textareas = useRef<Map<string, HTMLTextAreaElement> | null>(null)
  textareas.current ??= new Map()
  const activeSearchTarget = useActiveSearchTarget()
  const [stored, setStored] = useSubBlockValue<Message[]>(blockId, subBlockId, false)
  const accessiblePrefixes = useAccessibleReferencePrefixes(blockId)
  const controller = useSubBlockInput({ blockId, subBlockId, config, isPreview, disabled })

  const storedMessages = toMessages(stored)
  const source =
    (isPreview ? toMessages(previewValue) : null) ??
    (storedMessages && storedMessages.length > 0 ? storedMessages : null)
  const [rows, setRows] = useState<MessageRows>(() => withIds(source ?? DEFAULT_MESSAGES))
  const [syncedSource, setSyncedSource] = useState(source)
  if (source !== syncedSource) {
    setSyncedSource(source)
    if (source && !isEqual(rows.messages, source)) setRows(withIds(source))
  }

  const isReadOnly = isPreview || disabled

  const commit = (next: MessageRows) => {
    if (isReadOnly) return
    setRows(next)
    setStored(next.messages)
  }

  const updateMessage = (index: number, patch: Partial<Message>) =>
    commit({
      ids: rows.ids,
      messages: rows.messages.map((message, at) =>
        at === index ? { ...message, ...patch } : message
      ),
    })

  const addMessageAfter = (index: number) =>
    commit({
      ids: insertAt(rows.ids, index + 1, generateShortId()),
      messages: insertAt(rows.messages, index + 1, { role: 'user', content: '' }),
    })

  const deleteMessage = (index: number) =>
    commit({
      ids: rows.ids.filter((_, at) => at !== index),
      messages: rows.messages.filter((_, at) => at !== index),
    })

  const moveMessage = (index: number, offset: number) => {
    const target = index + offset
    if (target < 0 || target >= rows.messages.length) return
    commit({ ids: swap(rows.ids, index, target), messages: swap(rows.messages, index, target) })
  }

  const textareaAt = (index: number) => {
    const id = rows.ids[index]
    return id === undefined ? undefined : textareas.current?.get(id)
  }

  return (
    <div className={styles.messages}>
      {rows.messages.map((message, index) => {
        const rowId = rows.ids[index] ?? `fallback-${index}`
        return (
          <div
            key={rowId}
            role='group'
            aria-label={`Message ${index + 1}`}
            className={styles.message}
          >
            <div
              className={styles.header}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('button, [role="menu"]')) return
                textareaAt(index)?.focus()
              }}
            >
              <span className={styles.role}>
                <Menu
                  label='Message role'
                  options={ROLE_OPTIONS}
                  value={message.role}
                  onValueChange={(next) => updateMessage(index, { role: next as MessageRole })}
                  disabled={isReadOnly}
                />
              </span>
              {!isReadOnly && (
                <span className={styles.actions}>
                  <Button
                    label='Add message below'
                    iconLeft='I074'
                    size='sm'
                    onClick={() => addMessageAfter(index)}
                  />
                  {rows.messages.length > 1 && (
                    <>
                      <Button
                        label='Move message up'
                        iconLeft='I023'
                        size='sm'
                        disabled={index === 0}
                        onClick={() => moveMessage(index, -1)}
                      />
                      <Button
                        label='Move message down'
                        iconLeft='I102'
                        size='sm'
                        disabled={index === rows.messages.length - 1}
                        onClick={() => moveMessage(index, 1)}
                      />
                      <Button
                        label='Delete message'
                        iconLeft='trash'
                        size='sm'
                        onClick={() => deleteMessage(index)}
                      />
                    </>
                  )}
                </span>
              )}
            </div>
            <ReferenceField
              id={`${baseId}-${rowId}`}
              label={`Message ${index + 1} content`}
              blockId={blockId}
              value={message.content}
              onChange={(next) => updateMessage(index, { content: next })}
              controller={controller}
              fieldKey={`message-${index}`}
              secrets
              multiline
              placeholder='Enter message content…'
              disabled={isReadOnly}
              accessiblePrefixes={accessiblePrefixes}
              searchHighlight={getActiveWorkflowSearchHighlight({
                activeSearchTarget,
                subBlockId,
                valuePath: [index, 'content'],
              })}
              onKeyDown={(event) => {
                if (event.key !== 'Tab' || isReadOnly) return
                const next = textareaAt(index + (event.shiftKey ? -1 : 1))
                if (!next) return
                event.preventDefault()
                next.focus()
                next.setSelectionRange(next.value.length, next.value.length)
              }}
              fieldRef={(element) => {
                if (element instanceof HTMLTextAreaElement) textareas.current?.set(rowId, element)
                else textareas.current?.delete(rowId)
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
