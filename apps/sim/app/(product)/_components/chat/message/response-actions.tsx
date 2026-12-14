'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame } from '@sim/emcn/field'
import { TextArea } from '@sim/emcn/field/inputs'
import { CopyField } from '@sim/emcn/field/value-fields'
import { Menu } from '@sim/emcn/menu'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { MessageTime } from '@/app/(product)/_components/chat/message/message-time'
import { useChatHandlers } from '@/app/(product)/_components/session/chat-runtime'
import type { PlatformTurn } from '@/app/(product)/_lib/data/models/chat'

type Rating = 'Good response' | 'Bad response'

interface ResponseActionsProps {
  turn: Extract<PlatformTurn, { role: 'assistant' }>
}

export function ResponseActions({ turn }: ResponseActionsProps) {
  const { copyText: text, sentAt } = turn
  const { rate, fork } = useChatHandlers()
  const [feedback, setFeedback] = useState<Rating | null>(null)
  const [rating, setRating] = useState<Rating | null>(null)
  return (
    <>
      <div className={styles.responseActions}>
        <CopyButton label='Copy response' text={text} />
        {rate && (
          <Menu
            icon={rating ? (rating === 'Good response' ? 'I017' : 'I008') : 'I069'}
            label='Rate response'
            triggerSize='sm'
            actions={(['Good response', 'Bad response'] as const).map((label, i) => ({
              id: label,
              label,
              icon: i ? 'I008' : 'I017',
              onSelect: () => setFeedback(label),
            }))}
          />
        )}
        {fork && turn.forkable && (
          <Button
            size='sm'
            label='Fork in new chat'
            iconLeft='fork'
            onClick={() => void fork(turn.id)}
          />
        )}
        {sentAt !== undefined && <MessageTime sentAt={sentAt} />}
      </div>
      <Dialog
        variant='feedback'
        open={feedback !== null}
        onOpenChange={(open) => {
          if (!open) setFeedback(null)
        }}
        title='Share feedback'
        description='What could Sim have done better?'
        confirmLabel='Send feedback'
        onConfirm={async (values) => {
          const written = String(values.get('details') ?? '').trim()
          // An empty details field sends nothing, as the rating alone means little to read.
          if (rate && written && turn.userQuery && feedback) {
            await rate({
              query: turn.userQuery,
              response: text,
              positive: feedback === 'Good response',
              details: written,
            })
          }
          setRating(feedback)
          setFeedback(null)
        }}
      >
        {feedback && (
          <>
            <FieldFrame label='Response quality'>
              <ToggleGroup
                label='Response quality'
                defaultValue={feedback}
                options={[
                  { value: 'Good response', label: 'Good response', icon: 'I017' },
                  { value: 'Bad response', label: 'Bad response', icon: 'I008' },
                ]}
                onSelect={(value) =>
                  setFeedback(value === 'Good response' ? 'Good response' : 'Bad response')
                }
              />
            </FieldFrame>
            <FieldFrame label='Details' optional>
              <TextArea
                label='Details'
                placeholder='Tell us what was missing or how the response could improve.'
                defaultSize='expanded'
                name='details'
              />
            </FieldFrame>
            {turn.requestId && <CopyField label='Request ID' value={turn.requestId} />}
          </>
        )}
      </Dialog>
    </>
  )
}
