'use client'

import { useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { ComposerInput } from '@sim/emcn-platform/composer-input'
import { ComposerFrame } from '@/app/(product)/_components/composer/composer-frame'
import {
  promptHistory,
  usePromptHistory,
} from '@/app/(product)/_components/composer/use-prompt-history'
import type { DeployedChatDraft } from '@/app/(product)/_lib/data/deployed-chat/use-chat-draft'
import type { ChatRuntime } from '@/app/(product)/_lib/data/models/chat'

interface DeployedChatComposerProps {
  draft: DeployedChatDraft
  runtime: ChatRuntime
}

/** The user input for a visitor, who can write and attach files but has nothing in Sim to name. */
export function DeployedChatComposer({ draft, runtime }: DeployedChatComposerProps) {
  const editor = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const recall = usePromptHistory(draft, promptHistory(runtime.turns), editor)
  const { text, attachments } = draft.draft
  const empty = !text.trim() && !attachments.length

  function send() {
    if (empty || runtime.send({ text: text.trim(), attachments }) === false) return
    draft.clear()
  }

  return (
    <>
      <ComposerFrame
        attachments={attachments}
        onRemoveAttachment={draft.removeAttachment}
        drop={draft.drop}
        sendDisabled={empty}
        onSend={send}
        onStop={runtime.status === 'sending' ? runtime.stop : undefined}
        leading={
          <Button
            label='Attach files'
            iconLeft='I074'
            shape='round'
            onClick={() => picker.current?.click()}
          />
        }
      >
        <ComposerInput
          label='Send a message'
          placeholder='Send a message'
          inputRef={editor}
          value={text}
          onValueChange={(value) => draft.setText(value)}
          onEditorKeyDown={recall}
          onSubmit={send}
          onPasteFiles={draft.addFiles}
        />
      </ComposerFrame>
      <input
        ref={picker}
        type='file'
        hidden
        multiple
        accept={draft.accept}
        onChange={(event) => {
          draft.addFiles(Array.from(event.currentTarget.files ?? []))
          event.currentTarget.value = ''
        }}
      />
    </>
  )
}
