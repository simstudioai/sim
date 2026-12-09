import type { ReactNode } from 'react'
import {
  Dashboard,
  Database,
  Folder as FolderIcon,
  Globe,
  Library,
  Table as TableIcon,
  Task,
  TerminalWindow,
  TextQuote,
  Workflow,
  Workspaces,
} from '@sim/emcn/icons'
import { AgentSkillsIcon, McpIcon } from '@/components/icons'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import type { ChatContextKind, ChatMessageContext } from '@/app/workspace/[workspaceId]/home/types'
import { BrandIcon } from '@/blocks/brand-icon'
import { getBlockRegistry } from '@/blocks/registry'

interface RenderIconArgs {
  context: ChatMessageContext
  className: string
}

interface ChatContextKindConfig {
  /** Human label for the kind (used in tooltips / accessible names). */
  label: string
  /** Renders the chip icon. Returns null when no icon should be shown for this kind. */
  renderIcon: (args: RenderIconArgs) => ReactNode | null
}

function renderWorkflowIcon({ className }: RenderIconArgs): ReactNode | null {
  return <Workflow className={className} />
}

/**
 * Renders the integration chip glyph: just the block's brand SVG icon, no
 * background tile — sized and positioned by the caller-supplied className
 * (same slot the `@` character normally occupies). The block is resolved
 * by `context.blockType` so the chip stays in sync with the registry.
 */
function renderIntegrationTile({ context, className }: RenderIconArgs): ReactNode | null {
  if (context.kind !== 'integration') return null
  if (!context.blockType) return null
  const block = getBlockRegistry()[context.blockType]
  if (!block) return null
  return <BrandIcon icon={block.icon} className={className} />
}

/**
 * Single source of truth for the icon and label associated with each
 * {@link ChatContextKind}. The `Record<ChatContextKind, …>` typing forces a
 * compile error whenever a new kind is added to the union without a
 * corresponding entry here, preventing the chip from silently rendering
 * without an icon.
 */
export const CHAT_CONTEXT_KIND_REGISTRY: Record<ChatContextKind, ChatContextKindConfig> = {
  browser_page: {
    label: 'Captured page',
    renderIcon: ({ className }) => <Globe className={className} />,
  },
  browser_tab: {
    label: 'Browser tab',
    renderIcon: ({ className }) => <Globe className={className} />,
  },
  terminal_tab: {
    label: 'Terminal',
    renderIcon: ({ className }) => <TerminalWindow className={className} />,
  },
  chat_quote: {
    label: 'Quote',
    renderIcon: ({ className }) => <TextQuote className={className} />,
  },
  workflow: { label: 'Workflow', renderIcon: renderWorkflowIcon },
  current_workflow: { label: 'Current workflow', renderIcon: renderWorkflowIcon },
  workflow_block: { label: 'Block', renderIcon: renderWorkflowIcon },
  blocks: { label: 'Blocks', renderIcon: () => null },
  knowledge: {
    label: 'Knowledge base',
    renderIcon: ({ className }) => <Database className={className} />,
  },
  table: {
    label: 'Table',
    renderIcon: ({ className }) => <TableIcon className={className} />,
  },
  table_selection: {
    label: 'Table selection',
    renderIcon: ({ className }) => <TableIcon className={className} />,
  },
  dashboard: {
    label: 'Dashboard',
    renderIcon: ({ className }) => <Dashboard className={className} />,
  },
  file: {
    label: 'File',
    renderIcon: ({ context, className }) => {
      const FileDocIcon = getDocumentIcon('', context.label)
      return <FileDocIcon className={className} />
    },
  },
  file_selection: {
    label: 'File selection',
    renderIcon: ({ context, className }) => {
      // The label carries a `:line` suffix, so read the extension off the file
      // name the context carries — `getDocumentIcon` needs `md`, not `md:12-40`.
      const FileDocIcon = getDocumentIcon('', context.fileName ?? context.label)
      return <FileDocIcon className={className} />
    },
  },
  folder: {
    label: 'Folder',
    renderIcon: ({ className }) => <FolderIcon className={className} />,
  },
  filefolder: {
    label: 'File folder',
    renderIcon: ({ className }) => <FolderIcon className={className} />,
  },
  project: {
    label: 'Project',
    renderIcon: ({ className }) => <FolderIcon className={className} />,
  },
  workspace: {
    label: 'Workspace',
    renderIcon: ({ className }) => <Workspaces className={className} />,
  },
  past_chat: {
    label: 'Past chat',
    renderIcon: ({ className }) => <Task className={className} />,
  },
  logs: {
    label: 'Logs',
    renderIcon: ({ className }) => <Library className={className} />,
  },
  docs: { label: 'Docs', renderIcon: () => null },
  slash_command: { label: 'Command', renderIcon: () => null },
  integration: { label: 'Integration', renderIcon: renderIntegrationTile },
  skill: {
    label: 'Skill',
    renderIcon: ({ className }) => <AgentSkillsIcon className={className} />,
  },
  mcp: {
    label: 'MCP server',
    renderIcon: ({ context, className }) => {
      const McpServerIcon =
        context.kind === 'mcp' && context.managedConnectorId
          ? getManagedMcpConnectorIcon(context.managedConnectorId)
          : McpIcon
      return <McpServerIcon className={className} />
    },
  },
}
