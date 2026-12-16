'use client'

import { useEffect, useState } from 'react'
import { ActivityBody } from '@sim/emcn/activity-row/activity-body'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { Tooltip } from '@sim/emcn/tooltip'
import { generateId } from '@sim/utils/id'
import styles from '@/app/(product)/_components/chat/cards/cards.module.css'
import { usePlatformNotices } from '@/app/(product)/_components/notification-tray/notification-tray'
import {
  useChatHandlers,
  useChatInteractions,
} from '@/app/(product)/_components/session/chat-runtime'
import type { PlatformTool, ToolDecision } from '@/app/(product)/_lib/data/models/chat'

const BROWSER_TOOL = /^browser[_-]/

/**
 * The prompt for a gated tool call. The orchestrator holds this tool's result, and with it the whole
 * turn, until one of these is answered; a failed answer restores the buttons so it can be retried.
 */
export function ToolApproval({ tool }: { tool: PlatformTool }) {
  const { approvals } = useChatInteractions()
  const { registerApproval, decideTools } = useChatHandlers()
  const { notify } = usePlatformNotices()
  const [expired, setExpired] = useState(false)
  useEffect(() => registerApproval(tool.id), [registerApproval, tool.id])
  const { outstanding, submitted, rememberable } = approvals
  const busy = submitted.includes(tool.id)
  const browser = BROWSER_TOOL.test(tool.name)
  async function submit(decision: ToolDecision, ids: readonly string[]) {
    try {
      const result = await decideTools(ids, decision)
      if (result === 'gone') setExpired(true)
    } catch {
      notify({
        id: generateId(),
        variant: 'error',
        title: 'Failed to save your choice. Try again.',
      })
    }
  }
  if (expired)
    return (
      <p className={styles.quiet} data-type='T043'>
        {tool.title} — this request is no longer active
      </p>
    )
  return (
    <div className={styles.card}>
      <ActivityBody leading={<Icon name='I084' />} decorativeLeading>
        <Tooltip label={tool.input ?? ''} enabled={Boolean(tool.input)}>
          <span className={styles.title} data-type='T043'>
            {tool.title}
          </span>
        </Tooltip>
      </ActivityBody>
      <div className={styles.actions}>
        <Button
          variant='primary'
          size='sm'
          disabled={busy}
          onClick={() => void submit('allow', [tool.id])}
        >
          Allow
        </Button>
        {rememberable && (
          <Menu
            label="Don't ask again"
            icon='I051'
            actions={[
              {
                id: 'chat',
                label: browser ? 'Browser actions in this chat' : 'For this chat',
                disabled: busy,
                onSelect: () => void submit('allow_chat', [tool.id]),
              },
              {
                id: 'every',
                label: browser ? 'Browser actions in every chat' : 'For every chat',
                disabled: busy,
                onSelect: () => void submit('always_allow', [tool.id]),
              },
            ]}
          />
        )}
        <Button size='sm' disabled={busy} onClick={() => void submit('skip', [tool.id])}>
          Skip
        </Button>
      </div>
      {outstanding.length > 1 && outstanding[0] === tool.id && (
        <div className={styles.actions}>
          <span className={styles.quiet} data-type='T052'>
            {outstanding.length} tools need permission
          </span>
          <Button size='sm' disabled={busy} onClick={() => void submit('allow', outstanding)}>
            Allow all
          </Button>
          <Button size='sm' disabled={busy} onClick={() => void submit('skip', outstanding)}>
            Skip all
          </Button>
        </div>
      )}
    </div>
  )
}
