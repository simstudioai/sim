import type { AgentStreamToolStatus } from '@/components/agent-stream/tool-call-lifecycle'
import { CHAT_STOPPED_NOTICE } from '@/app/(product)/_lib/data/deployed-chat/constants'
import type { DeployedChatMessage } from '@/app/(product)/_lib/data/deployed-chat/types'
import type {
  PlatformPart,
  PlatformToolStatus,
  PlatformTurn,
} from '@/app/(product)/_lib/data/models/chat'

type AssistantTurn = Extract<PlatformTurn, { role: 'assistant' }>

const TOOL_STATUS: Record<AgentStreamToolStatus, PlatformToolStatus> = {
  running: 'executing',
  success: 'success',
  error: 'error',
  cancelled: 'cancelled',
}

function prose(text: string): PlatformPart {
  return { kind: 'prose', id: 'prose', segments: [{ kind: 'markdown', text }] }
}

function replyParts(message: DeployedChatMessage): PlatformPart[] {
  const { content, thinking, toolCalls = [], files = [], notice } = message
  const parts: PlatformPart[] = []
  if (thinking || toolCalls.length)
    parts.push({
      kind: 'activity',
      id: 'activity',
      label: '',
      initiallyOpen: false,
      thinking,
      tools: toolCalls.map(({ key, name, displayName, status }) => ({
        id: key,
        name,
        title: displayName,
        status: TOOL_STATUS[status],
      })),
    })
  if (content) parts.push(prose(content))
  if (files.length) parts.push({ kind: 'files', id: 'files', files })
  if (notice === CHAT_STOPPED_NOTICE) parts.push({ kind: 'stopped', id: 'stopped' })
  return parts
}

function replyState({ isStreaming, notice }: DeployedChatMessage): AssistantTurn['state'] {
  if (isStreaming) return 'running'
  if (notice === CHAT_STOPPED_NOTICE) return 'stopped'
  return notice ? 'failed' : 'complete'
}

/** A message keeps its turn while it is unchanged, so a streamed chunk redraws only its own reply. */
const turns = new WeakMap<DeployedChatMessage, PlatformTurn>()

function messageTurn(message: DeployedChatMessage, id: string): PlatformTurn {
  const known = turns.get(message)
  if (known) return known
  const sentAt = message.timestamp.getTime()
  const state = replyState(message)
  const turn: PlatformTurn =
    message.type === 'user'
      ? {
          role: 'user',
          id,
          prompt: { text: message.content, attachments: message.attachments ?? [] },
          sentAt,
        }
      : {
          role: 'assistant',
          id,
          state,
          parts: replyParts(message),
          copyText: message.content,
          sentAt,
          failure: state === 'failed' ? message.notice : undefined,
        }
  turns.set(message, turn)
  return turn
}

interface DeployedChatTurnsInput {
  /** What the chat says before anyone asks, when its owner wrote something. */
  welcome?: string
  messages: readonly DeployedChatMessage[]
  /** The last message was sent and nothing has come back yet. */
  waiting: boolean
}

/**
 * A deployed chat's messages as the turns every chat draws. A reply takes its id from the message it
 * answers, so the reply being waited for and the one that arrives are one turn.
 */
export function deployedChatTurns({
  welcome,
  messages,
  waiting,
}: DeployedChatTurnsInput): PlatformTurn[] {
  const result: PlatformTurn[] = welcome
    ? [
        {
          role: 'assistant',
          id: 'greeting',
          greeting: true,
          state: 'complete',
          copyText: '',
          parts: [prose(welcome)],
        },
      ]
    : []
  let replyId = ''
  for (const message of messages) {
    if (message.type === 'user') replyId = `${message.id}:reply`
    result.push(messageTurn(message, message.type === 'user' ? message.id : replyId))
  }
  if (waiting)
    result.push({ role: 'assistant', id: replyId, state: 'running', copyText: '', parts: [] })
  return result
}
