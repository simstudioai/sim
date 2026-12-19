/**
 * Chat Status Pub/Sub Adapter
 *
 * Broadcasts chat status events across processes using Redis Pub/Sub. The channel connects on
 * first use, so importing this module opens nothing.
 *
 * The Redis channel and SSE label retain the legacy `task:status_changed`
 * identifier so live status updates keep flowing across pods during a rolling
 * deploy (old and new pods must publish/subscribe on the same channel).
 */

import { createPubSubChannel, type PubSubChannel } from '@/lib/events/pubsub'

/**
 * A workspace event names the chat's owner when the publisher knows it, so each member's stream
 * can tell their own chats from teammates'. Events from older pods carry no owner.
 */
type ChatStatusOwner =
  | { workspaceId: string; userId?: string; organizationId?: never }
  | { organizationId: string; userId: string; workspaceId?: never }

export type ChatStatusEvent = ChatStatusOwner & {
  chatId: string
  /** `waiting`: the chat's turn waits on the user to finish a step in the browser. */
  type: 'started' | 'completed' | 'waiting' | 'created' | 'deleted' | 'renamed' | 'updated'
  streamId?: string
  /** `waiting` only: the call that waits, so one wait is announced once. */
  toolCallId?: string
}

type ChatPubSubGlobal = typeof globalThis & {
  _chatStatusChannel?: PubSubChannel<ChatStatusEvent>
}

const g = globalThis as ChatPubSubGlobal

g._chatStatusChannel ??= createPubSubChannel<ChatStatusEvent>({
  channel: 'task:status_changed',
  label: 'task',
})

const channel = g._chatStatusChannel

export const chatPubSub = {
  publishStatusChanged: (event: ChatStatusEvent) => channel.publish(event),
  onStatusChanged: (handler: (event: ChatStatusEvent) => void) => channel.subscribe(handler),
  ready: () => channel.ready(),
  dispose: () => channel.dispose(),
}

/** Projects canonical chat ownership into the same status channel for both surfaces. */
export function publishChatStatusChanged(
  chat: { workspaceId?: string | null; organizationId?: string | null; userId?: string | null },
  event: Pick<ChatStatusEvent, 'chatId' | 'type' | 'streamId' | 'toolCallId'>
): void {
  if (chat.organizationId) {
    if (!chat.userId || chat.workspaceId) throw new Error('Invalid organization chat owner')
    chatPubSub.publishStatusChanged({
      organizationId: chat.organizationId,
      userId: chat.userId,
      ...event,
    })
  } else if (chat.workspaceId) {
    chatPubSub.publishStatusChanged({
      workspaceId: chat.workspaceId,
      ...(chat.userId ? { userId: chat.userId } : {}),
      ...event,
    })
  }
}
