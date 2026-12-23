'use client'

import { useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { ComposerInput } from '@sim/emcn-platform/composer-input'
import { ComposerSuggestions } from '@sim/emcn-platform/composer-input/suggestions'
import styles from '@/app/(product)/_components/composer/composer.module.css'
import { MessageAttachments } from '@/app/(product)/_components/composer/message-attachments'
import { ResourceMenu } from '@/app/(product)/_components/composer/resource-menu'
import { useComposerReferences } from '@/app/(product)/_components/composer/use-composer-references'
import {
  type PromptHistoryEntry,
  usePromptHistory,
} from '@/app/(product)/_components/composer/use-prompt-history'
import { useSkillListHold } from '@/app/(product)/_components/composer/use-skill-list-hold'
import { useComposerFocus } from '@/app/(product)/_components/session/composer-host'
import type { ComposerController } from '@/app/(product)/_lib/data/models/composer'

interface MessageComposerProps {
  composer: ComposerController
  placeholder: string
  focusTarget?: string
  /** Returns false to keep the draft, when the message was refused before it went anywhere. */
  onSubmit: (draft: ComposerController['draft']) => false | undefined
  onStop?: () => void
  /** Messages sent earlier, which Up and Down recall into an empty draft. */
  history?: readonly PromptHistoryEntry[]
}

/**
 * The user input (docs/platform-brief.md L285–305): the draft over one toolbar of round buttons,
 * `+` and `/` on the left, voice and send on the right. Only send is primary.
 */
export function MessageComposer({
  composer,
  placeholder,
  focusTarget,
  onSubmit,
  onStop,
  history,
}: MessageComposerProps) {
  const { draft, drop } = composer
  const { text, attachments: files } = draft
  const refs = useComposerReferences(composer)
  useComposerFocus(focusTarget, refs.editor)
  const recall = usePromptHistory(composer, history, refs.editor)
  const picker = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const uploading = files.some((file) => file.uploading)
  function send() {
    if (uploading) return
    if (!text.trim() && !files.length) return
    if (onSubmit({ text: text.trim(), attachments: files }) === false) return
    composer.clear()
  }
  const hold = useSkillListHold({ composer, text, resync: () => refs.update(refs.text), send })
  return (
    <div
      className={styles.composer}
      data-dragging={drop?.dragging || undefined}
      aria-busy={hold.holding || undefined}
      onPointerDown={refs.pointerDown}
      onDragEnter={drop?.onDragEnter}
      onDragOver={drop?.onDragOver}
      onDragLeave={drop?.onDragLeave}
      onDrop={drop?.onDrop}
    >
      <MessageAttachments
        items={refs.attachments}
        onRemove={composer.removeAttachment}
        layout='row'
      />
      <ComposerInput
        label={placeholder}
        placeholder={placeholder}
        inputRef={refs.editor}
        value={refs.text}
        copyText={refs.copyText}
        marks={refs.marks}
        caretAnchorRef={refs.anchor}
        anchorOffset={refs.trigger?.start}
        listId={refs.trigger ? refs.listId : undefined}
        activeOptionId={
          refs.trigger && refs.rows.length ? `${refs.listId}-${refs.active}` : undefined
        }
        onValueChange={refs.update}
        onFocus={refs.focus}
        onBlur={refs.blur}
        onCursorChange={refs.cursor}
        onEditorKeyDown={(event) => {
          refs.onKeyDown(event)
          recall(event)
        }}
        onSubmit={hold.submit}
        onPasteFiles={composer.addFiles}
        onPasteText={composer.addPastedText}
      />
      {refs.trigger && (
        <ComposerSuggestions
          id={refs.listId}
          label={refs.trigger.prefix === '/' ? 'Skills and MCP servers' : 'Workspace resources'}
          empty={refs.trigger.prefix === '/' ? 'No skills or MCP servers' : 'No matching resources'}
          grouped={refs.trigger.prefix === '@'}
          items={refs.rows}
          loading={refs.loading}
          active={refs.active}
          onHighlight={refs.highlight}
          onSelect={refs.selectRow}
          onDismiss={refs.dismiss}
          input={refs.editor}
          anchor={refs.anchor}
        />
      )}
      <div className={styles.toolbar}>
        <div className={styles.actions}>
          <ResourceMenu
            label='Add attachment'
            items={refs.browse}
            pending={composer.browsePending}
            onOpenWorkspace={composer.onBrowseWorkspace}
            onSelect={refs.selectResource}
            onOpenChange={(open) => {
              if (open) composer.onPickerOpen?.()
            }}
            onSearchChange={composer.onBrowseSearch}
            onUploadFiles={() => picker.current?.click()}
            onUploadFolder={() => folder.current?.click()}
          />
          {!composer.referencesDisabled && (
            <Button label='Skills' iconLeft='I044' shape='round' onClick={refs.insertSlash} />
          )}
        </div>
        <div className={styles.actions}>
          {composer.voice ? (
            <Button
              label={composer.voice.listening ? 'Stop voice input' : 'Voice input'}
              iconLeft={composer.voice.listening ? 'I035' : 'I083'}
              shape='round'
              onClick={composer.voice.toggle}
            />
          ) : (
            <Button label='Voice input' iconLeft='I083' shape='round' disabled />
          )}
          {onStop ? (
            <Button
              label='Stop response'
              iconLeft='I035'
              variant='primary'
              shape='round'
              onClick={onStop}
            />
          ) : (
            <Button
              label='Send message'
              iconLeft='I023'
              variant='primary'
              shape='round'
              disabled={hold.holding || uploading || (!text.trim() && !files.length)}
              onClick={hold.submit}
            />
          )}
        </div>
      </div>
      <input
        ref={picker}
        type='file'
        hidden
        multiple
        accept={composer.accept}
        onChange={(e) => {
          composer.addFiles(Array.from(e.currentTarget.files ?? []))
          e.currentTarget.value = ''
        }}
      />
      <input
        ref={(node) => {
          folder.current = node
          node?.setAttribute('webkitdirectory', '')
        }}
        type='file'
        hidden
        multiple
        onChange={(e) => {
          composer.addFiles(Array.from(e.currentTarget.files ?? []))
          e.currentTarget.value = ''
        }}
      />
    </div>
  )
}
