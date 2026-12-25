import type { AgentStreamToolCall } from '@/components/agent-stream/tool-call-lifecycle'
import type { ReplyFile } from '@/app/(product)/_lib/data/models/chat'
import type { ChatAttachment } from '@/app/(product)/_lib/data/models/composer'

export interface DeployedChatToolCall extends AgentStreamToolCall {
  blockId: string
  displayName: string
}

/** One message of a deployed chat as its stream builds it, before it becomes a turn. */
export interface DeployedChatMessage {
  id: string
  content: string
  type: 'user' | 'assistant'
  timestamp: Date
  isStreaming?: boolean
  thinking?: string
  toolCalls?: DeployedChatToolCall[]
  attachments?: ChatAttachment[]
  files?: ReplyFile[]
  /** Why a reply ended early, or never came. */
  notice?: string
}
