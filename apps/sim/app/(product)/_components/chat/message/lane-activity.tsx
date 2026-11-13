import { Collapsible } from '@sim/emcn/collapsible'
import { InlineNotice } from '@sim/emcn/status'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { MessageSegments } from '@/app/(product)/_components/chat/message/message-segments'
import { ToolCall } from '@/app/(product)/_components/chat/message/tool-activity'
import type { PlatformLane, PlatformTool } from '@/app/(product)/_lib/data/models/chat'

/** The calls in a lane and its sublanes that hold the turn on a person; they render outside every collapse. */
export function heldTools(lane: PlatformLane): PlatformTool[] {
  return lane.items.flatMap((item) => {
    if (item.kind === 'lane') return heldTools(item.lane)
    return item.kind === 'tool' && (item.tool.status === 'awaiting_approval' || item.tool.handoff)
      ? [item.tool]
      : []
  })
}

/** One subagent's work under its own disclosure, without the calls it holds on a person. */
export function LaneActivity({ lane }: { lane: PlatformLane }) {
  const held = new Set(heldTools(lane).map((tool) => tool.id))
  return (
    <div className={styles.lane}>
      <Collapsible
        label={lane.status ? `${lane.label} · ${lane.status}` : lane.label}
        variant='activity'
        initiallyOpen={lane.running}
      >
        <div className={styles.activity}>
          {lane.items.map((item) => {
            if (item.kind === 'text')
              return <MessageSegments key={item.id} segments={item.segments} />
            if (item.kind === 'lane') return <LaneActivity key={item.lane.id} lane={item.lane} />
            if (held.has(item.tool.id)) return null
            return <ToolCall key={item.tool.id} step={item.tool} />
          })}
        </div>
      </Collapsible>
      {lane.error && <InlineNotice intent='danger' message={lane.error} />}
    </div>
  )
}
