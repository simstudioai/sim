'use client'

import type { ElementType, ReactNode } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import {
  Dashboard,
  Database,
  Files,
  Folder as FolderIcon,
  Globe,
  Integration,
  Library,
  Search,
  ShieldCheck,
  Table as TableIcon,
  Task,
  TerminalWindow,
  Workflow,
} from '@sim/emcn/icons'
import { toStringOrNull } from '@sim/utils/coerce'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { terminalIdFromResourceId } from '@/lib/terminal/resource-id'
import { STATUS_TONE_COLOR } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { BrowserTabIcon } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry/browser-tab-icon'
import { TerminalTabIcon } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry/terminal-tab-icon'
import type {
  MothershipResource,
  MothershipResourceType,
} from '@/app/workspace/[workspaceId]/home/types'
import { getDisplayStatus, STATUS_CONFIG } from '@/app/workspace/[workspaceId]/logs/utils'
import { BrandIcon, type StyleableIcon } from '@/blocks/brand-icon'

interface DropdownItemRenderProps {
  item: { id: string; name: string; [key: string]: unknown }
}

export interface ResourceTypeConfig {
  type: MothershipResourceType
  label: string
  /** What one record is called in "No access to this {noun}", for a type a workspace holds. */
  noun?: string
  icon: ElementType
  /** `desktopScopeId` names the desktop browser scope a browser tab belongs to. */
  renderTabIcon: (
    resource: MothershipResource,
    className: string,
    desktopScopeId?: string
  ) => ReactNode
  renderDropdownItem: (props: DropdownItemRenderProps) => ReactNode
  /**
   * How many of this family's candidates an unfiltered `@` list shows, overriding
   * {@link MENTION_PREVIEW_DEFAULT_LIMIT}. Raise it only for a family whose rows a
   * user browses; the unfiltered list is a preview, not a browser, and typing a
   * query lifts the cap entirely — see `buildMentionPreview`.
   */
  mentionPreviewLimit?: number
}

function WorkflowDropdownItem({ item }: DropdownItemRenderProps) {
  return (
    <>
      <Workflow className='size-4 shrink-0 text-[var(--text-icon)]' />
      <OverflowText label={item.name} />
    </>
  )
}

function DefaultDropdownItem({ item }: DropdownItemRenderProps) {
  return <OverflowText label={item.name} />
}

function FileDropdownItem({ item }: DropdownItemRenderProps) {
  const DocIcon = getDocumentIcon('', item.name)
  return (
    <>
      <DocIcon className='size-4 shrink-0 text-[var(--text-icon)]' />
      <OverflowText label={item.name} />
    </>
  )
}

function IconDropdownItem({ item, icon: Icon }: DropdownItemRenderProps & { icon: ElementType }) {
  return (
    <>
      <Icon className='size-4 shrink-0 text-[var(--text-icon)]' />
      <OverflowText label={item.name} />
    </>
  )
}

/**
 * Renders an integration mention candidate using the block's own brand icon at
 * the standard 16px dropdown size. Single-fill icons drawn with
 * `fill='currentColor'` (e.g. HubSpot) are tinted with the block's brand
 * {@link BlockConfig.iconColor}; multi-color brand icons keep their own SVG fills.
 */
function IntegrationDropdownItem({ item }: DropdownItemRenderProps) {
  const Icon = item.iconComponent as StyleableIcon | undefined
  if (!Icon) return <OverflowText label={item.name} />
  return (
    <>
      <BrandIcon icon={Icon} className='size-4 shrink-0' />
      <OverflowText label={item.name} />
    </>
  )
}

/**
 * A run, not the workflow it ran — the Logs icon is what says so, and it is the
 * same one the sidebar, the search palette, and the resulting chip already use.
 *
 * A run that did not simply succeed carries the same dot `Badge` draws at `sm`,
 * so a status reads identically here and on the logs page. Marking every row
 * would mark nothing, so a plain success gets none.
 */
function LogDropdownItem({ item }: DropdownItemRenderProps) {
  const workflowName = toStringOrNull(item.workflowName) ?? item.name
  const time = toStringOrNull(item.time) ?? ''
  const status = getDisplayStatus(toStringOrNull(item.status))
  const statusColor = status === 'info' ? null : STATUS_TONE_COLOR[STATUS_CONFIG[status].tone]
  return (
    <>
      <Library className='size-4 shrink-0 text-[var(--text-icon)]' />
      <OverflowText label={workflowName} />
      {statusColor && (
        <div
          aria-hidden
          className='ml-auto size-2 shrink-0 rounded-full'
          style={{ backgroundColor: statusColor }}
        />
      )}
      {time && (
        <span
          className={cn(
            'shrink-0 text-caption text-[var(--text-muted)]',
            !statusColor && 'ml-auto'
          )}
        >
          {time}
        </span>
      )}
    </>
  )
}

export const RESOURCE_REGISTRY: Record<MothershipResourceType, ResourceTypeConfig> = {
  sources: {
    type: 'sources',
    label: 'Sources',
    icon: Search,
    renderTabIcon: (_resource, className) => (
      <Search className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <DefaultDropdownItem {...props} />,
  },
  search: {
    type: 'search',
    label: 'Search results',
    icon: Search,
    renderTabIcon: (_resource, className) => (
      <Search className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <DefaultDropdownItem {...props} />,
  },
  generic: {
    type: 'generic',
    label: 'Results',
    icon: TerminalWindow,
    renderTabIcon: (_resource, className) => (
      <TerminalWindow className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <DefaultDropdownItem {...props} />,
  },
  workflow: {
    type: 'workflow',
    label: 'Workflows',
    noun: 'workflow',
    icon: Workflow,
    renderTabIcon: (_resource, className) => (
      <Workflow className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <WorkflowDropdownItem {...props} />,
  },
  table: {
    type: 'table',
    label: 'Tables',
    noun: 'table',
    icon: TableIcon,
    renderTabIcon: (_resource, className) => (
      <TableIcon className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={TableIcon} />,
  },
  dashboard: {
    type: 'dashboard',
    label: 'Dashboards',
    noun: 'dashboard',
    icon: Dashboard,
    renderTabIcon: (_resource, className) => (
      <Dashboard className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={Dashboard} />,
  },
  test: {
    type: 'test',
    label: 'Tests',
    noun: 'test',
    icon: ShieldCheck,
    renderTabIcon: (_resource, className) => (
      <ShieldCheck className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={ShieldCheck} />,
  },
  file: {
    type: 'file',
    label: 'Files',
    noun: 'file',
    icon: Files,
    renderTabIcon: (resource, className) => {
      const DocIcon = getDocumentIcon('', resource.title)
      return <DocIcon className={cn(className, 'text-[var(--text-icon)]')} />
    },
    renderDropdownItem: (props) => <FileDropdownItem {...props} />,
  },
  knowledgebase: {
    type: 'knowledgebase',
    label: 'Knowledge bases',
    noun: 'knowledge base',
    icon: Database,
    renderTabIcon: (_resource, className) => (
      <Database className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={Database} />,
  },
  folder: {
    type: 'folder',
    label: 'Folders',
    noun: 'folder',
    icon: FolderIcon,
    renderTabIcon: (_resource, className) => (
      <FolderIcon className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={FolderIcon} />,
  },
  filefolder: {
    type: 'filefolder',
    label: 'File folders',
    noun: 'folder',
    icon: FolderIcon,
    renderTabIcon: (_resource, className) => (
      <FolderIcon className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={FolderIcon} />,
  },
  task: {
    type: 'task',
    label: 'Chats',
    icon: Task,
    renderTabIcon: (_resource, className) => (
      <Task className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <DefaultDropdownItem {...props} />,
  },
  log: {
    type: 'log',
    label: 'Logs',
    noun: 'log',
    icon: Library,
    renderTabIcon: (_resource, className) => (
      <Library className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <LogDropdownItem {...props} />,
  },
  integration: {
    type: 'integration',
    label: 'Integrations',
    noun: 'integration',
    icon: Integration,
    renderTabIcon: (_resource, className) => (
      <Integration className={cn(className, 'text-[var(--text-icon)]')} />
    ),
    renderDropdownItem: (props) => <IntegrationDropdownItem {...props} />,
  },
  browser: {
    type: 'browser',
    label: 'Browser',
    icon: Globe,
    renderTabIcon: (resource, className, desktopScopeId) => (
      <BrowserTabIcon tabId={resource.id} scopeId={desktopScopeId} className={className} />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={Globe} />,
  },
  terminal: {
    type: 'terminal',
    label: 'Terminal',
    icon: TerminalWindow,
    renderTabIcon: (resource, className, desktopScopeId) => (
      <TerminalTabIcon
        terminalId={terminalIdFromResourceId(resource.id)}
        scopeId={desktopScopeId}
        className={className}
      />
    ),
    renderDropdownItem: (props) => <IconDropdownItem {...props} icon={TerminalWindow} />,
  },
} as const

/**
 * Rows per family in the unfiltered `@` preview, unless the family overrides it
 * with {@link ResourceTypeConfig.mentionPreviewLimit}. Enough to show what a family
 * holds without any one of them crowding out the rest.
 */
export const MENTION_PREVIEW_DEFAULT_LIMIT = 5

/**
 * Top-down order for every menu that lists resource families (`+` attach, `@`
 * mention, resource-tab `+`). It is its own product order, not a copy of the
 * sidebar. The two desktop-only panels trail the workspace resources. `folder`/`filefolder` never render as their own entry — they feed
 * their family's folder tree — but are ordered beside it so a menu that ever does
 * surface them lands in the right place.
 */
const RESOURCE_MENU_ORDER: readonly MothershipResourceType[] = [
  'integration',
  'task',
  'dashboard',
  'test',
  'table',
  'file',
  'filefolder',
  'knowledgebase',
  'workflow',
  'log',
  'folder',
  'browser',
  'terminal',
  'generic',
]

/** Sorts anything keyed by resource type into {@link RESOURCE_MENU_ORDER}. */
export function byResourceMenuOrder<T extends { type: MothershipResourceType }>(
  a: T,
  b: T
): number {
  return RESOURCE_MENU_ORDER.indexOf(a.type) - RESOURCE_MENU_ORDER.indexOf(b.type)
}

export function getResourceConfig(type: MothershipResourceType): ResourceTypeConfig {
  return RESOURCE_REGISTRY[type]
}
