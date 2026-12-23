'use client'

import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Button,
  cn,
  Library,
  Spinner,
  toast,
  useNativeSurfaceOcclusionReady,
  useOverlayPresence,
} from '@sim/emcn'
import {
  Columns3,
  Download,
  Duplicate,
  File,
  FolderPlus,
  Hammer,
  HelpCircle,
  Integration,
  Key,
  Link,
  MessageSquareText,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search as SearchIcon,
  SelectAll,
  Settings,
  Share,
  TagIcon,
  Trash,
  Upload,
  UserPlus,
  X,
} from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { Command, useCommandState } from 'cmdk'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { createPortal } from 'react-dom'
import { useKnowledgeConnectorAccess } from '@/components/access-requests/use-knowledge-connector-access'
import { supportsAtomicBrowserPanelOcclusion } from '@/lib/browser-agent/transport'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { formatShortcut } from '@/lib/core/utils/platform'
import { getFolderPathNames } from '@/lib/folders/tree'
import { sendMothershipMessage } from '@/lib/mothership/events'
import type { StaticPermissionGroupCapability } from '@/lib/permission-groups/capabilities'
import { captureEvent } from '@/lib/posthog/client'
import { toSearchToken } from '@/lib/search/tokens'
import { parseWorkspaceFileFolderDisplayPath } from '@/lib/workspace-files/folder-display-path'
import { copyRecordId, copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useCanOpenFileShare } from '@/app/workspace/[workspaceId]/files/components/share-modal/share-access'
import { logsViewParam } from '@/app/workspace/[workspaceId]/logs/search-params'
import { useInvokeGlobalCommand } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { MemoizedActionItem } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/components/command-items'
import { SearchEntryGroup } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/components/search-groups'
import type {
  ActionGroupLabel,
  ActionItem,
  FileItem,
  IntegrationSearchItem,
  LogItem,
  PageItem,
  SearchEntry,
  SearchEntryHandlers,
  SearchModalProps,
  SearchSection,
  TaskItem,
  WorkflowItem,
  WorkspaceItem,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import {
  CANVAS_SECTIONS,
  getActionGroupLabel,
  getGlobalSearchResults,
  MAX_RESULTS_PER_GROUP,
  PAGE_CONTEXT_HOISTED_SECTION,
  PAGE_MATCH_TIER,
  scoreActions,
  scoreSectionItems,
  SEARCH_SECTIONS,
  SECTION_LABELS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import { SIDEBAR_SCROLL_EVENT } from '@/app/workspace/[workspaceId]/w/components/sidebar/sidebar'
import { useFolderMap } from '@/hooks/queries/folders'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useTablesList } from '@/hooks/queries/tables'
import { useWorkspaceFilePickerOptions } from '@/hooks/queries/workspace-files'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import type { WorkflowFolder } from '@/stores/folders/types'
import { useSearchModalStore } from '@/stores/modals/search/store'
import type { SearchBlockItem, SearchToolOperationItem } from '@/stores/modals/search/types'

const logger = createLogger('SearchModal')

/**
 * Global row budget for the browse (empty-query) list, applied cumulatively in
 * section order. Individual sections are never capped in browse — the budget
 * exists purely to bound render cost when the combined lists are huge.
 * Currently disabled (Infinity); set a finite number to re-enable the bound.
 */
const MAX_BROWSE_RESULTS = Number.POSITIVE_INFINITY
const MAX_SEARCH_RESULTS = 50

/** Stable empty default so a pending folder map does not remount the memos below. */
const EMPTY_FOLDER_MAP: Record<string, WorkflowFolder> = {}

export type { SearchModalProps } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'

type SearchModalContentProps = Omit<SearchModalProps, 'open'>

interface ResultListProps {
  search: string
  onSearchChange: (value: string) => void
  selectionKey: string
  children: ReactNode
  /** The line under the field while it has no rows: searching, failed, or found nothing. */
  emptyMessage?: string
  /** Still searching: `emptyMessage` becomes the spinner's screen-reader label. */
  busy?: boolean
}

export function SearchModal({ open, ...props }: SearchModalProps) {
  if (!open) return null
  return <SearchModalContent {...props} />
}

/** The module a page belongs to. Withholding it blocks the page, so its commands go too. */
const MODULE_BY_CONTEXT: Partial<Record<ActionItem['context'], StaticPermissionGroupCapability>> = {
  tables: 'tables.use',
  tableDetail: 'tables.use',
  files: 'files.use',
  fileDetail: 'files.use',
  knowledge: 'knowledge.use',
  knowledgeBase: 'knowledge.use',
}

function SearchModalContent({
  onOpenChange,
  workflows = [],
  workspaces = [],
  chats = [],
  logs = [],
  integrations = [],
  connectedAccounts = [],
  destinations = [],
  pageContext: routeContext = null,
  hasEditRole = false,
  hasAdminRole = false,
  editPausedReason,
  onCreateWorkflow,
  onCreateFolder,
  onImportWorkflow,
}: SearchModalContentProps) {
  const params = useParams()
  const router = useRouter()
  const deployment = useDeploymentShape()
  /** The sidebar knows the route; the Logs page's view is in its URL, read only while open. */
  const [logsView] = useQueryState(logsViewParam.key, logsViewParam.parser)
  const pageContext =
    routeContext === 'logs' && logsView === 'dashboard' ? 'logsDashboard' : routeContext
  const workspaceId = params.workspaceId as string
  const currentWorkflowId = params.workflowId as string | undefined
  const { navigateToSettings } = useSettingsNavigation()
  const {
    config: permissionConfig,
    isCapabilityAllowed,
    isWorkspaceInvitationsDisabled: isInvitationsDisabled,
  } = usePermissionConfig()
  const { hasChoices: canAddConnector } = useKnowledgeConnectorAccess({
    scope: { kind: 'workspace', workspaceId },
    enabled: hasEditRole && pageContext === 'knowledgeBase',
  })
  const openFileId = typeof params.fileId === 'string' ? params.fileId : undefined
  const openTableId = typeof params.tableId === 'string' ? params.tableId : undefined
  const openKnowledgeBaseId = typeof params.id === 'string' ? params.id : undefined
  const canShareOpenFile = useCanOpenFileShare(workspaceId, openFileId)
  const canUseChat = Boolean(deployment.chatEnabled) && isCapabilityAllowed('copilot.use')
  const invokeCommand = useInvokeGlobalCommand()
  const posthog = usePostHog()

  const routerRef = useRef(router)
  routerRef.current = router
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const posthogRef = useRef(posthog)
  posthogRef.current = posthog

  const { blocks, tools, triggers, toolOperations } = useSearchModalStore((state) => state.data)

  /**
   * Read here rather than passed down from the sidebar. This component mounts only while the
   * palette is open, so these workspace-wide lists are fetched — and registered in the query
   * cache — only then. The sidebar renders on every workspace route, so holding them there put
   * three lists and two folder maps in the cache on routes that never display them, and a
   * registered key also blocks a page from seeding it during the server render.
   */
  const { data: fetchedTables = [] } = useTablesList(workspaceId, 'active', {
    enabled: !permissionConfig.hideTablesTab,
  })
  const { data: fetchedKnowledgeBases = [] } = useKnowledgeBasesQuery(workspaceId, {
    enabled: !permissionConfig.hideKnowledgeBaseTab,
  })
  const { data: tableFolderMap = EMPTY_FOLDER_MAP } = useFolderMap(
    permissionConfig.hideTablesTab ? undefined : workspaceId,
    'table'
  )
  const { data: knowledgeBaseFolderMap = EMPTY_FOLDER_MAP } = useFolderMap(
    permissionConfig.hideKnowledgeBaseTab ? undefined : workspaceId,
    'knowledge_base'
  )

  /**
   * The hidden-tab checks are repeated here, not left to `enabled`. A disabled query still
   * returns whatever is already cached — another surface may have filled it, or the permission
   * config may have flipped after it did — so gating only the fetch would let the palette list
   * entities a permission group hides.
   */
  const tables = useMemo(
    () =>
      permissionConfig.hideTablesTab
        ? []
        : fetchedTables.map((t) => ({
            id: t.id,
            name: t.name,
            href: `/workspace/${workspaceId}/tables/${t.id}`,
            folderPath: getFolderPathNames(tableFolderMap, t.folderId),
          })),
    [fetchedTables, tableFolderMap, workspaceId, permissionConfig.hideTablesTab]
  )

  const knowledgeBases = useMemo(
    () =>
      permissionConfig.hideKnowledgeBaseTab
        ? []
        : fetchedKnowledgeBases.map((kb) => ({
            id: kb.id,
            name: kb.name,
            href: `/workspace/${workspaceId}/knowledge/${kb.id}`,
            folderPath: getFolderPathNames(knowledgeBaseFolderMap, kb.folderId),
          })),
    [
      fetchedKnowledgeBases,
      knowledgeBaseFolderMap,
      workspaceId,
      permissionConfig.hideKnowledgeBaseTab,
    ]
  )

  const openHelpModal = useCallback(() => {
    window.dispatchEvent(new CustomEvent('open-help-modal'))
  }, [])

  /**
   * The sidebar's destinations, Home first, then the pages it reaches through others (Skills,
   * Secrets, Help), and Settings last, as in the org palette.
   */
  const pages = useMemo(
    (): PageItem[] => [
      ...destinations,
      ...[
        {
          id: 'skills',
          name: 'Skills',
          icon: Hammer,
          href: `/workspace/${workspaceId}/skills`,
          hidden: permissionConfig.hideIntegrationsTab,
        },
        {
          id: 'secrets',
          name: 'Secrets',
          icon: Key,
          href: `/workspace/${workspaceId}/settings/secrets`,
        },
        { id: 'help', name: 'Help', icon: HelpCircle, onClick: openHelpModal },
        { id: 'settings', name: 'Settings', icon: Settings, onClick: navigateToSettings },
      ].filter((page) => !page.hidden),
    ],
    [
      destinations,
      workspaceId,
      openHelpModal,
      navigateToSettings,
      permissionConfig.hideIntegrationsTab,
    ]
  )

  /**
   * Verbs the palette can run directly. Entity navigation lives in the groups
   * below; this list is for "do something" intents (run, create, import, copy,
   * invite).
   */
  const actions = useMemo((): ActionItem[] => {
    const list: ActionItem[] = []
    const invoke = (id: string) => () => invokeCommand(id)
    /**
     * An edit command runs only while the connection allows edits. The palette has no disabled
     * row, so a paused one reports the reason the page's own control shows.
     */
    const whileEditable =
      (run: () => void): (() => void) =>
      () => {
        if (editPausedReason) toast.info(editPausedReason)
        else run()
      }
    const edit = (id: string) => whileEditable(invoke(id))
    /** The open record's Copy ID, as its row menu offers it. */
    const copyIdItem = (
      context: ActionItem['context'],
      recordId: string | undefined
    ): ActionItem[] =>
      recordId
        ? [
            {
              id: `${context}-copy-id`,
              name: 'Copy ID',
              keywords: 'identifier clipboard',
              icon: Duplicate,
              context,
              run: () => copyRecordId(recordId),
            },
          ]
        : []

    if (hasEditRole) {
      list.push({
        id: 'run-workflow',
        name: 'Run workflow',
        keywords: 'execute start play test',
        icon: Play,
        shortcut: formatShortcut('Enter'),
        context: 'workflow',
        run: invoke('run-workflow'),
      })
    }
    if (hasAdminRole) {
      list.push({
        id: 'deploy-workflow',
        name: 'Deploy workflow',
        keywords: 'ship release publish api',
        exactQueries: ['deploy'],
        icon: Rocket,
        context: 'workflow',
        run: invoke('deploy-workflow'),
      })
    }
    list.push(
      {
        id: 'fit-to-view',
        name: 'Fit workflow to view',
        keywords: 'zoom center recenter canvas reset',
        icon: SelectAll,
        shortcut: formatShortcut('F', { shift: true }),
        context: 'workflow',
        run: invoke('fit-to-view'),
      },
      {
        id: 'copy-workflow-url',
        name: 'Copy link',
        keywords: 'workflow url share clipboard',
        exactQueries: ['copy'],
        icon: Link,
        context: 'workflow',
        run: () => void copyWithToast(window.location.href, 'link'),
      },
      ...copyIdItem('workflow', currentWorkflowId)
    )
    if (hasEditRole && onCreateWorkflow) {
      list.push({
        id: 'create-workflow',
        name: 'New workflow',
        keywords: 'create add build workflows',
        exactQueries: ['workflows'],
        icon: Plus,
        context: 'global',
        run: whileEditable(onCreateWorkflow),
      })
    }
    if (hasEditRole && onCreateFolder) {
      list.push({
        id: 'create-folder',
        name: 'New folder',
        keywords: 'create add group',
        icon: FolderPlus,
        context: 'global',
        run: whileEditable(onCreateFolder),
      })
    }
    if (hasEditRole && onImportWorkflow) {
      list.push({
        id: 'import-workflow',
        name: 'Import workflow',
        keywords: 'upload add',
        icon: Upload,
        context: 'global',
        run: whileEditable(onImportWorkflow),
      })
    }
    list.push({
      id: 'invite-teammates',
      allowed: !isInvitationsDisabled,
      name: 'Invite teammates',
      keywords: 'members people add user organization',
      icon: UserPlus,
      context: 'global',
      run: () => navigateToSettings({ section: 'teammates' }),
    })

    if (hasEditRole && pageContext === 'tables') {
      list.push(
        {
          id: 'tables-new-table',
          allowed: isCapabilityAllowed('tables.create'),
          name: 'New table',
          keywords: 'create add',
          icon: Plus,
          context: 'tables',
          run: edit('tables-new-table'),
        },
        {
          id: 'tables-new-folder',
          name: 'New folder',
          keywords: 'create add group',
          icon: FolderPlus,
          context: 'tables',
          run: edit('tables-new-folder'),
        },
        {
          id: 'tables-import-csv',
          allowed: isCapabilityAllowed('tables.create'),
          name: 'Import CSV',
          keywords: 'upload tsv spreadsheet',
          icon: Upload,
          context: 'tables',
          run: edit('tables-import-csv'),
        }
      )
    }
    if (hasEditRole && pageContext === 'tableDetail') {
      list.push(
        {
          id: 'table-new-column',
          name: 'New column',
          keywords: 'create add field',
          icon: Columns3,
          context: 'tableDetail',
          run: edit('table-new-column'),
        },
        {
          id: 'table-import-csv',
          name: 'Import CSV',
          keywords: 'upload tsv spreadsheet',
          icon: Upload,
          context: 'tableDetail',
          run: edit('table-import-csv'),
        }
      )
    }
    if (pageContext === 'tableDetail') {
      list.push(...copyIdItem('tableDetail', openTableId), {
        id: 'table-export-csv',
        allowed: isCapabilityAllowed('tables.export'),
        name: 'Export CSV',
        keywords: 'download spreadsheet',
        icon: Download,
        context: 'tableDetail',
        run: invoke('table-export-csv'),
      })
    }
    if (hasEditRole && pageContext === 'tableDetail') {
      list.push(
        {
          id: 'table-rename',
          name: 'Rename',
          keywords: 'edit name',
          icon: Pencil,
          context: 'tableDetail',
          run: edit('table-rename'),
        },
        {
          id: 'table-delete',
          name: 'Delete',
          keywords: 'remove trash',
          icon: Trash,
          context: 'tableDetail',
          run: edit('table-delete'),
        }
      )
    }
    if (hasEditRole && pageContext === 'files') {
      list.push(
        {
          id: 'files-new-file',
          name: 'New file',
          keywords: 'create add document markdown',
          icon: File,
          context: 'files',
          run: edit('files-new-file'),
        },
        {
          id: 'files-new-folder',
          name: 'New folder',
          keywords: 'create add group',
          icon: FolderPlus,
          context: 'files',
          run: edit('files-new-folder'),
        },
        {
          id: 'files-upload',
          name: 'Upload',
          keywords: 'add import file',
          icon: Upload,
          context: 'files',
          run: edit('files-upload'),
        }
      )
    }
    if (pageContext === 'fileDetail') {
      list.push(...copyIdItem('fileDetail', openFileId), {
        id: 'file-download',
        name: 'Download',
        keywords: 'save export',
        icon: Download,
        context: 'fileDetail',
        run: invoke('file-download'),
      })
      if (hasEditRole) {
        list.push(
          {
            id: 'file-share',
            allowed: canShareOpenFile,
            name: 'Share',
            keywords: 'link send',
            icon: Share,
            context: 'fileDetail',
            run: edit('file-share'),
          },
          {
            id: 'file-rename',
            name: 'Rename',
            keywords: 'edit name',
            icon: Pencil,
            context: 'fileDetail',
            run: edit('file-rename'),
          },
          {
            id: 'file-delete',
            name: 'Delete',
            keywords: 'remove trash',
            icon: Trash,
            context: 'fileDetail',
            run: edit('file-delete'),
          }
        )
      }
    }
    if (hasEditRole && pageContext === 'knowledge') {
      list.push(
        {
          id: 'knowledge-new-base',
          allowed: isCapabilityAllowed('knowledge.create'),
          name: 'New base',
          keywords: 'create add knowledge kb',
          icon: Plus,
          context: 'knowledge',
          run: edit('knowledge-new-base'),
        },
        {
          id: 'knowledge-new-folder',
          name: 'New folder',
          keywords: 'create add group',
          icon: FolderPlus,
          context: 'knowledge',
          run: edit('knowledge-new-folder'),
        }
      )
    }
    if (pageContext === 'knowledgeBase') {
      list.push(...copyIdItem('knowledgeBase', openKnowledgeBaseId))
    }
    if (hasEditRole && pageContext === 'knowledgeBase') {
      list.push(
        {
          id: 'knowledge-base-new-documents',
          allowed: isCapabilityAllowed('knowledge.upload'),
          name: 'Upload documents',
          keywords: 'add upload document',
          icon: Plus,
          context: 'knowledgeBase',
          run: edit('knowledge-base-new-documents'),
        },
        {
          id: 'knowledge-base-new-connector',
          allowed: canAddConnector,
          name: 'New connector',
          keywords: 'add sync source connect',
          icon: Integration,
          context: 'knowledgeBase',
          run: edit('knowledge-base-new-connector'),
        },
        {
          id: 'knowledge-base-rename',
          name: 'Rename',
          keywords: 'edit name',
          icon: Pencil,
          context: 'knowledgeBase',
          run: edit('knowledge-base-rename'),
        },
        {
          id: 'knowledge-base-tags',
          name: 'Tags',
          keywords: 'label metadata',
          icon: TagIcon,
          context: 'knowledgeBase',
          run: edit('knowledge-base-tags'),
        },
        {
          id: 'knowledge-base-delete',
          name: 'Delete',
          keywords: 'remove trash',
          icon: Trash,
          context: 'knowledgeBase',
          run: edit('knowledge-base-delete'),
        }
      )
    }
    if (pageContext === 'logs' || pageContext === 'logsDashboard') {
      list.push({
        id: 'logs-refresh',
        name: 'Refresh',
        keywords: 'reload update',
        icon: RefreshCw,
        context: pageContext,
        run: invoke('logs-refresh'),
      })
      list.push(
        pageContext === 'logs'
          ? {
              id: 'logs-show-dashboard',
              name: 'Switch to Dashboard',
              keywords: 'charts stats overview',
              icon: Library,
              context: 'logs',
              run: invoke('logs-show-dashboard'),
            }
          : {
              id: 'logs-show-logs',
              name: 'Switch to Logs',
              keywords: 'list executions runs',
              icon: Library,
              context: 'logsDashboard',
              run: invoke('logs-show-logs'),
            }
      )
    }
    return list.filter(({ allowed, context }) => {
      const module = MODULE_BY_CONTEXT[context]
      return allowed !== false && (!module || isCapabilityAllowed(module))
    })
  }, [
    workspaceId,
    isCapabilityAllowed,
    canAddConnector,
    isInvitationsDisabled,
    canShareOpenFile,
    openFileId,
    openTableId,
    openKnowledgeBaseId,
    currentWorkflowId,
    hasEditRole,
    hasAdminRole,
    editPausedReason,
    pageContext,
    onCreateWorkflow,
    onCreateFolder,
    onImportWorkflow,
    invokeCommand,
    navigateToSettings,
  ])

  const [search, setSearch] = useState('')
  /**
   * Ranking runs against the deferred query: the full cross-section re-rank
   * (1000+ rows on the canvas) would otherwise block every keystroke's
   * commit. Handlers keep reading the live value via `searchRef`.
   */
  const deferredSearch = useDeferredValue(search)
  const searchRef = useRef(search)
  searchRef.current = search

  /**
   * Files are not listed whole — a workspace can hold far more than the palette ranks. Browsing
   * offers the most recently updated; a query, once typing settles, asks the server for the
   * best matches by name and folder path, which the palette then ranks as it ranks everything.
   */
  const { files: fetchedFiles } = useWorkspaceFilePickerOptions(workspaceId, search, {
    limit: MAX_SEARCH_RESULTS,
    enabled: !permissionConfig.hideFilesTab,
  })
  const files = useMemo(
    () =>
      permissionConfig.hideFilesTab
        ? []
        : (fetchedFiles ?? []).map((f) => ({
            id: f.id,
            name: f.name,
            href: `/workspace/${workspaceId}/files/${f.id}`,
            folderPath: f.folderPath
              ? parseWorkspaceFileFolderDisplayPath(f.folderPath)
              : undefined,
          })),
    [fetchedFiles, workspaceId, permissionConfig.hideFilesTab]
  )

  const handleBlockSelect = useCallback(
    (block: SearchBlockItem, type: 'block' | 'trigger' | 'tool') => {
      const enableTriggerMode = type === 'trigger' && block.triggerCapable === true
      window.dispatchEvent(
        new CustomEvent('add-block-from-toolbar', {
          detail: { type: block.type, enableTriggerMode },
        })
      )
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: type,
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleToolOperationSelect = useCallback(
    (op: SearchToolOperationItem) => {
      window.dispatchEvent(
        new CustomEvent('add-block-from-toolbar', {
          detail: { type: op.blockType, presetOperation: op.operationId },
        })
      )
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'tool_operation',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleBlockSelectAsBlock = useCallback(
    (block: SearchBlockItem) => handleBlockSelect(block, 'block'),
    [handleBlockSelect]
  )

  const handleBlockSelectAsTool = useCallback(
    (tool: SearchBlockItem) => handleBlockSelect(tool, 'tool'),
    [handleBlockSelect]
  )

  const handleBlockSelectAsTrigger = useCallback(
    (trigger: SearchBlockItem) => handleBlockSelect(trigger, 'trigger'),
    [handleBlockSelect]
  )

  const handleWorkflowSelect = useCallback(
    (workflow: WorkflowItem) => {
      if (!workflow.isCurrent && workflow.href) {
        routerRef.current.push(workflow.href)
        window.dispatchEvent(
          new CustomEvent(SIDEBAR_SCROLL_EVENT, { detail: { itemId: workflow.id } })
        )
      }
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'workflow',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleWorkspaceSelect = useCallback(
    (workspace: WorkspaceItem) => {
      if (!workspace.isCurrent && workspace.href) {
        routerRef.current.push(workspace.href)
      }
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'workspace',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleChatSelect = useCallback(
    (chat: TaskItem) => {
      routerRef.current.push(chat.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'task',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleTableSelect = useCallback(
    (item: TaskItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'table',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleFileSelect = useCallback(
    (item: FileItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'file',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleKbSelect = useCallback(
    (item: TaskItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'knowledge_base',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handlePageSelect = useCallback(
    (page: PageItem) => {
      if (page.onClick) {
        page.onClick()
      } else if (page.href) {
        if (page.href.startsWith('http')) {
          window.open(page.href, '_blank', 'noopener,noreferrer')
        } else {
          routerRef.current.push(page.href)
        }
      }
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'page',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleLogSelect = useCallback(
    (item: LogItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'log',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleConnectedAccountSelect = useCallback(
    (item: IntegrationSearchItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'connected_account',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleIntegrationSelect = useCallback(
    (item: IntegrationSearchItem) => {
      routerRef.current.push(item.href)
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'integration',
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
      onOpenChangeRef.current(false)
    },
    [workspaceId]
  )

  const handleActionSelect = useCallback(
    (item: ActionItem) => {
      onOpenChangeRef.current(false)
      item.run()
      captureEvent(posthogRef.current, 'search_result_selected', {
        result_type: 'action',
        action_id: item.id,
        query_length: searchRef.current.length,
        workspace_id: workspaceId,
      })
    },
    [workspaceId]
  )

  const handleNewChatFromQuery = useCallback(() => {
    const query = searchRef.current.trim()
    if (!query) return

    const homeHref = `/workspace/${workspaceId}/home`
    const sentToMountedHome =
      window.location.pathname === homeHref && sendMothershipMessage({ content: query })

    if (!sentToMountedHome) {
      /* One-shot auto-send handoff: Home's mount consumer sends it on arrival,
         so both routes deliver the raw query identically. use-chat's queued
         send dispatch now survives the mount-settling effect cycle that used
         to silently abort programmatic sends (the old reason this was a
         prefill). */
      if (!MothershipHandoffStorage.store({ message: query }, workspaceId)) {
        logger.warn('Failed to persist command palette query for a new chat', {
          workspaceId,
        })
        return
      }
      routerRef.current.push(homeHref)
    }

    onOpenChangeRef.current(false)
    captureEvent(posthogRef.current, 'search_result_selected', {
      result_type: 'action',
      action_id: 'new-chat-from-query',
      query_length: query.length,
      workspace_id: workspaceId,
    })
  }, [workspaceId])

  /** Enter in ask mode: hand the query to Sim, or just open a new chat when empty. */
  const handleAskSim = useCallback(() => {
    if (searchRef.current.trim()) {
      handleNewChatFromQuery()
      return
    }
    routerRef.current.push(`/workspace/${workspaceId}/home`)
    onOpenChangeRef.current(false)
    captureEvent(posthogRef.current, 'search_result_selected', {
      result_type: 'action',
      action_id: 'new-chat',
      query_length: 0,
      workspace_id: workspaceId,
    })
  }, [workspaceId, handleNewChatFromQuery])

  const onCanvas = pageContext === 'workflow'
  const actionsByGroup = useMemo(() => {
    const available = actions.filter(
      (action) => action.context === 'global' || action.context === pageContext
    )
    return {
      page: pageContext
        ? available.filter((action) => getActionGroupLabel(action) === 'This page')
        : [],
      global: available.filter((action) => getActionGroupLabel(action) === 'Actions'),
    }
  }, [actions, pageContext])
  const availableBlocks = useMemo(
    () =>
      onCanvas
        ? blocks.filter(
            (block) => !block.sourceWorkflowId || block.sourceWorkflowId !== currentWorkflowId
          )
        : [],
    [onCanvas, blocks, currentWorkflowId]
  )
  const availableTools = useMemo(
    () =>
      onCanvas
        ? tools.filter(
            (tool) => !tool.sourceWorkflowId || tool.sourceWorkflowId !== currentWorkflowId
          )
        : [],
    [onCanvas, tools, currentWorkflowId]
  )
  /** Palette triggers carry a display suffix; `baseName` keeps the true name rankable. */
  const displayTriggers = useMemo(
    () =>
      onCanvas
        ? triggers.map((trigger) => ({
            ...trigger,
            baseName: trigger.name,
            name: trigger.name.endsWith('Trigger') ? trigger.name : `${trigger.name} Trigger`,
          }))
        : [],
    [onCanvas, triggers]
  )

  const entriesBySection = useMemo((): Record<SearchSection, SearchEntry[]> => {
    const query = deferredSearch.trim()
    const rank = <T,>(
      section: SearchSection,
      items: T[],
      toValue: (item: T) => string,
      toExtra?: (item: T) => string | undefined
    ) =>
      query
        ? scoreSectionItems(section, items, toValue, deferredSearch, toExtra, MAX_RESULTS_PER_GROUP)
        : items.map((item) => ({ item, score: 0 }))
    const rankActionGroup = (items: ActionItem[], groupLabel: ActionGroupLabel) =>
      query
        ? scoreActions(items, deferredSearch, MAX_RESULTS_PER_GROUP, groupLabel)
        : items.map((item) => ({ item, score: 0 }))
    const rankedActions = [
      ...(pageContext ? rankActionGroup(actionsByGroup.page, 'This page') : []),
      ...rankActionGroup(actionsByGroup.global, 'Actions'),
    ]
    const blockNames = new Set(
      [...availableBlocks, ...availableTools].map((item) => item.name.toLowerCase())
    )

    return {
      actions: rankedActions.map(({ item, score }) => ({ section: 'actions', item, score })),
      blocks: rank(
        'blocks',
        availableBlocks,
        (item) => item.name,
        (item) => item.searchValue
      ).map(({ item, score }) => ({
        section: 'blocks',
        item,
        score: item.name.toLowerCase() === query.toLowerCase() ? PAGE_MATCH_TIER : score,
      })),
      triggers: rank(
        'triggers',
        displayTriggers,
        (item) => item.name,
        (item) => `${toSearchToken(item.name)} ${item.id}`
      ).map(({ item, score }) => ({
        section: 'triggers',
        item,
        /* The display rename ("Start" → "Start Trigger") costs the exact-name
           bonus, so a query that IS the trigger's name ranks it like a page row
           — unless a block shares that name (Gmail, Slack). Then the query names
           the block first, and the lift would leapfrog its exact-name match. */
        score:
          item.baseName.toLowerCase() === query.toLowerCase() &&
          !blockNames.has(item.baseName.toLowerCase())
            ? PAGE_MATCH_TIER
            : score,
      })),
      tools: rank(
        'tools',
        availableTools,
        (item) => item.name,
        (item) => item.searchValue
      ).map(({ item, score }) => ({ section: 'tools', item, score })),
      /* Tool operations are the one huge list (1000+ rows); browsing them
         uncapped makes modal open/close laggy, so they are search-only. */
      toolOperations: rank(
        'toolOperations',
        onCanvas && query ? toolOperations : [],
        (item) => item.name,
        (item) => item.searchValue
      ).map(({ item, score }) => ({ section: 'toolOperations', item, score })),
      pages: rank('pages', pages, (item) => item.name).map(({ item, score }) => ({
        section: 'pages',
        item,
        score: item.name.toLowerCase() === query.toLowerCase() ? PAGE_MATCH_TIER : score,
      })),
      workflows: rank(
        'workflows',
        workflows,
        (item) => item.name,
        (item) => item.folderPath?.map(toSearchToken).join(' ')
      ).map(({ item, score }) => ({ section: 'workflows', item, score })),
      workspaces: rank('workspaces', workspaces, (item) => item.name).map(({ item, score }) => ({
        section: 'workspaces',
        item,
        score,
      })),
      files: rank(
        'files',
        files,
        (item) => item.name,
        (item) => item.folderPath?.map(toSearchToken).join(' ')
      ).map(({ item, score }) => ({ section: 'files', item, score })),
      tables: rank(
        'tables',
        tables,
        (item) => item.name,
        (item) => item.folderPath?.map(toSearchToken).join(' ')
      ).map(({ item, score }) => ({ section: 'tables', item, score })),
      knowledgeBases: rank(
        'knowledgeBases',
        knowledgeBases,
        (item) => item.name,
        (item) => item.folderPath?.map(toSearchToken).join(' ')
      ).map(({ item, score }) => ({ section: 'knowledgeBases', item, score })),
      logs: rank('logs', logs, (item) => item.name).map(({ item, score }) => ({
        section: 'logs',
        item,
        score,
      })),
      connectedAccounts: rank(
        'connectedAccounts',
        onCanvas ? [] : connectedAccounts,
        (item) => item.name
      ).map(({ item, score }) => ({ section: 'connectedAccounts', item, score })),
      integrations: rank('integrations', onCanvas ? [] : integrations, (item) => item.name).map(
        ({ item, score }) => ({ section: 'integrations', item, score })
      ),
      chats: rank('chats', chats, (item) => item.name).map(({ item, score }) => ({
        section: 'chats',
        item,
        score,
      })),
    }
  }, [
    deferredSearch,
    actionsByGroup,
    pageContext,
    onCanvas,
    availableBlocks,
    availableTools,
    displayTriggers,
    toolOperations,
    integrations,
    connectedAccounts,
    chats,
    workflows,
    tables,
    files,
    knowledgeBases,
    logs,
    workspaces,
    pages,
  ])

  /* Mode follows the DEFERRED query the ranking ran against — keying it on the
     live value would flip the layout a frame before the entries agree with it. */
  const isSearching = Boolean(deferredSearch.trim())
  /**
   * Section order for the search tie-break: destinations, then the page's own
   * entity section and actions, then the rest in canonical order.
   */
  const hoistedSection = pageContext ? PAGE_CONTEXT_HOISTED_SECTION[pageContext] : undefined
  const orderedSections = useMemo((): SearchSection[] => {
    const lead: SearchSection[] = ['pages', ...(hoistedSection ? [hoistedSection] : []), 'actions']
    return [...lead, ...SEARCH_SECTIONS.filter((section) => !lead.includes(section))]
  }, [hoistedSection])
  const searchResults = useMemo(
    () =>
      isSearching
        ? getGlobalSearchResults(entriesBySection, orderedSections).slice(0, MAX_SEARCH_RESULTS)
        : [],
    [orderedSections, entriesBySection, isSearching]
  )
  /**
   * The browse list, in the org palette's order: Navigation (Home first, Settings last), the
   * page's own commands and entities, the workspace's actions and resources, workspaces, and
   * chats. Every group carries a heading.
   */
  const sectionGroups = useMemo(() => {
    if (isSearching) return []
    const actionEntries = (label: ActionGroupLabel) =>
      entriesBySection.actions.filter(
        (entry) => entry.section === 'actions' && getActionGroupLabel(entry.item) === label
      )
    const entityGroup = (section: SearchSection) => ({
      key: section,
      heading: SECTION_LABELS[section],
      entries: entriesBySection[section],
    })
    const placed = new Set<SearchSection>([
      'pages',
      'actions',
      'workspaces',
      'chats',
      ...CANVAS_SECTIONS,
      ...(hoistedSection ? [hoistedSection] : []),
    ])

    const groups = [
      { key: 'destinations', heading: 'Navigation', entries: entriesBySection.pages },
      { key: 'page-actions', heading: 'This page', entries: actionEntries('This page') },
      ...CANVAS_SECTIONS.map(entityGroup),
      ...(hoistedSection ? [entityGroup(hoistedSection)] : []),
      { key: 'actions', heading: 'Actions', entries: actionEntries('Actions') },
      ...SEARCH_SECTIONS.filter((section) => !placed.has(section)).map(entityGroup),
      entityGroup('workspaces'),
      entityGroup('chats'),
    ]

    let remaining = MAX_BROWSE_RESULTS
    return groups.map((group) => {
      if (group.entries.length <= remaining) {
        remaining -= group.entries.length
        return group
      }
      const truncated = { ...group, entries: group.entries.slice(0, remaining) }
      remaining = 0
      return truncated
    })
  }, [entriesBySection, hoistedSection, isSearching])

  const entryHandlers = useMemo(
    (): SearchEntryHandlers => ({
      onSelectAction: handleActionSelect,
      onSelectBlock: handleBlockSelectAsBlock,
      onSelectTool: handleBlockSelectAsTool,
      onSelectTrigger: handleBlockSelectAsTrigger,
      onSelectToolOperation: handleToolOperationSelect,
      onSelectConnectedAccount: handleConnectedAccountSelect,
      onSelectIntegration: handleIntegrationSelect,
      onSelectChat: handleChatSelect,
      onSelectWorkflow: handleWorkflowSelect,
      onSelectTable: handleTableSelect,
      onSelectFile: handleFileSelect,
      onSelectKnowledgeBase: handleKbSelect,
      onSelectLog: handleLogSelect,
      onSelectWorkspace: handleWorkspaceSelect,
      onSelectPage: handlePageSelect,
    }),
    [
      handleActionSelect,
      handleBlockSelectAsBlock,
      handleBlockSelectAsTool,
      handleBlockSelectAsTrigger,
      handleToolOperationSelect,
      handleConnectedAccountSelect,
      handleIntegrationSelect,
      handleChatSelect,
      handleWorkflowSelect,
      handleTableSelect,
      handleFileSelect,
      handleKbSelect,
      handleLogSelect,
      handleWorkspaceSelect,
      handlePageSelect,
    ]
  )

  const askLabel = search.trim() ? `New chat: ${search.trim()}` : 'Start a new chat'
  return (
    <SearchDialog
      search={search}
      onSearchChange={setSearch}
      selectionKey={deferredSearch}
      onOpenChange={onOpenChange}
      pageContext={pageContext}
      alternate={
        canUseChat
          ? {
              label: 'Ask Sim',
              placeholder: 'Ask Sim anything…',
              children: (
                <MemoizedActionItem
                  value={askLabel}
                  onSelect={handleAskSim}
                  icon={MessageSquareText}
                  name={askLabel}
                />
              ),
            }
          : undefined
      }
    >
      {isSearching ? (
        <SearchEntryGroup variant='results' entries={searchResults} handlers={entryHandlers} />
      ) : (
        sectionGroups.map(({ key, heading, entries }) => (
          <SearchEntryGroup
            key={key}
            variant='section'
            heading={heading}
            entries={entries}
            handlers={entryHandlers}
          />
        ))
      )}
    </SearchDialog>
  )
}

interface PaletteAlternate {
  /** Its name in the footer hint and the Enter label: "Search" or "Ask Sim". */
  label: string
  placeholder: string
  children: ReactNode
  /** Runs the typed text, on switching to it and on Enter with text it has not yet run. */
  onSubmit?: (query: string) => void
  /** The text the rows answer, so Enter runs new text and opens a row for the same text. */
  submitted?: string
  /** The line under the field while it has no rows: searching, failed, or found nothing. */
  emptyMessage?: string
  busy?: boolean
  /** Buttons for the highlighted row, at the footer's end, given the row's cmdk value. */
  actions?: (selected: string) => ReactNode
}

interface SearchDialogProps
  extends ResultListProps, Pick<SearchModalProps, 'onOpenChange' | 'pageContext'> {
  alternate?: PaletteAlternate
}

/** Half the palette's width (`min(680px, 100% - 32px)`), to clamp its centred `left`. */
const PALETTE_HALF_WIDTH = 'min(340px, 50% - 16px)'

/** Frames the palette keeps claiming focus for while its field is still coming out of `invisible`. */
const FOCUS_CLAIM_FRAMES = 10

/** Surfaces opened over the palette (emcn menus, popovers, dialogs and toasts) that keep focus. */
const OVERLAY_SURFACE = '[data-native-surface-overlay], [data-native-surface-occlusion]'

/** The palette's selectable rows, in the order cmdk lists them (its own DOM order). */
function rowValues(list: HTMLElement | null): string[] {
  const rows = list?.querySelectorAll<HTMLElement>('[cmdk-item]:not([aria-disabled="true"])')
  return Array.from(rows ?? [], (row) => row.dataset.value ?? '')
}

/**
 * The command palette: the field on top, the grouped rows, and a footer of key hints. Tab
 * switches to the `alternate`, as Enter does on text nothing matches.
 */
export function SearchDialog({
  search,
  onSearchChange,
  selectionKey,
  onOpenChange,
  pageContext,
  alternate,
  children,
  emptyMessage = 'No matching results',
  busy: searchingRows,
}: SearchDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const atomicBrowserOcclusion = supportsAtomicBrowserPanelOcclusion()
  const visuallyOpen = useNativeSurfaceOcclusionReady(true, 'modal')
  const movedSelection = useRef(false)
  const [selected, setSelected] = useState('')
  const [alternateOn, setAlternateOn] = useState(false)
  const switched = alternateOn && Boolean(alternate)
  const query = search.trim()
  const pendingSubmit = Boolean(
    switched && alternate?.onSubmit && query && query !== alternate.submitted
  )

  /** While open, a composer or page underneath leaves focus to the palette. */
  useOverlayPresence()

  /**
   * The field holds focus while the palette shows, as a modal dialog must. A single `focus()` or
   * `autoFocus` is not enough: the first commit is still `invisible` (and atomic browser-panel
   * occlusion suppresses focus outright), so the field refuses focus for its first frames. Each
   * frame therefore claims focus again, for a few frames, until it lands. Afterwards, focus that
   * moves to the page underneath or falls to `<body>` comes straight back; an overlay opened over
   * the palette keeps its focus.
   */
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!visuallyOpen || !dialog) return
    const claim = () => {
      if (!dialog.contains(document.activeElement)) {
        inputRef.current?.focus({ preventScroll: true })
      }
    }
    claim()
    let framesLeft = FOCUS_CLAIM_FRAMES
    let frame = requestAnimationFrame(function claimEachFrame() {
      claim()
      if (!dialog.contains(document.activeElement) && --framesLeft > 0) {
        frame = requestAnimationFrame(claimEachFrame)
      }
    })
    const reclaimFromPage = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof Element) || dialog.contains(target)) return
      if (target.closest(OVERLAY_SURFACE)) return
      claim()
    }
    let bodyFrame = 0
    const reclaimFromBody = (event: FocusEvent) => {
      if (event.relatedTarget) return
      cancelAnimationFrame(bodyFrame)
      bodyFrame = requestAnimationFrame(() => {
        if (document.activeElement === document.body) claim()
      })
    }
    document.addEventListener('focusin', reclaimFromPage, true)
    dialog.addEventListener('focusout', reclaimFromBody)
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(bodyFrame)
      document.removeEventListener('focusin', reclaimFromPage, true)
      dialog.removeEventListener('focusout', reclaimFromBody)
    }
  }, [visuallyOpen])

  /**
   * Focus goes back where it was once the palette has closed, however it closed (Escape, the
   * scrim, ⌘K again, a chosen row). Read during the first render, before the field takes focus.
   * Only a real close restores it: the dialog has left the document, which a Suspense boundary
   * hiding the palette never does. Focus another surface took on close (a dialog a row opened)
   * stays where it is.
   */
  const [previous] = useState(() => document.activeElement)
  useEffect(() => {
    const dialog = dialogRef.current
    return () => {
      if (dialog?.isConnected) return
      const active = document.activeElement
      if (active && active !== document.body) return
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [previous])

  const handleSearchChange = useCallback(
    (value: string) => {
      movedSelection.current = false
      onSearchChange(value)
      requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = 0
      })
    },
    [onSearchChange]
  )

  const switchTo = (on: boolean) => {
    movedSelection.current = false
    setAlternateOn(on)
    if (on && query && query !== alternate?.submitted) alternate?.onSubmit?.(query)
  }

  /** Without an alternate, Tab walks the rows, wrapping at either end. */
  const stepSelection = (delta: 1 | -1) => {
    const rows = rowValues(listRef.current)
    if (!rows.length) return
    const index = rows.indexOf(selected)
    setSelected(rows[(index + delta + rows.length) % rows.length] ?? '')
  }

  /**
   * Tab flips between the palette's own rows and the alternate, keeping the
   * typed text; without an alternate it walks the rows. Enter on text nothing
   * matches switches too; in the alternate, Enter runs new text before it
   * opens a row.
   */
  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>, hasRows: boolean) => {
    if (['ArrowDown', 'ArrowUp', 'Tab', 'End'].includes(event.key)) movedSelection.current = true
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Tab') {
      event.preventDefault()
      if (alternate) switchTo(!switched)
      else stepSelection(event.shiftKey ? -1 : 1)
      return
    }
    if (!alternate) return
    if (event.key !== 'Enter') return
    if (pendingSubmit) {
      event.preventDefault()
      alternate.onSubmit?.(query)
      return
    }
    if (!switched && query && !hasRows) {
      event.preventDefault()
      switchTo(true)
    }
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onOpenChange(false)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onOpenChange])

  /**
   * cmdk re-anchors selection on input change against the rows the DOM still
   * shows, but ranking runs against the deferred query, so those rows are one
   * keystroke stale. When the re-ranked list lands, the stale pick either
   * lingers mid-list (it still matches, demoted) or dangles on an unmounted
   * row, leaving the first visible row unselected. Select the first row once
   * the list the ranking agrees with has committed, and after switching lists.
   */
  useEffect(() => {
    const rows = rowValues(listRef.current)
    // Late results must not replace a row the user has already chosen, while it is still listed.
    if (movedSelection.current && rows.includes(selected)) return
    setSelected(rows[0] ?? '')
  }, [selectionKey, alternate?.submitted, switched])

  const empty = switched ? alternate?.emptyMessage : emptyMessage
  const busy = switched ? alternate?.busy : searchingRows

  return createPortal(
    <>
      <div
        className={cn(
          'fixed inset-0 z-[var(--z-modal)] bg-black/10 transition-opacity duration-100 dark:bg-black/30',
          visuallyOpen ? 'opacity-100' : 'opacity-0'
        )}
        onClick={() => onOpenChange(false)}
        aria-hidden={!visuallyOpen}
        data-native-surface-occlusion='modal'
      />

      <div
        ref={dialogRef}
        role='dialog'
        aria-modal={visuallyOpen}
        aria-hidden={!visuallyOpen}
        aria-label='Search'
        className={cn(
          'fixed top-[15%] z-[var(--z-modal)] w-[calc(100%-32px)] max-w-chat -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface-popup)] shadow-medium',
          visuallyOpen ? 'visible opacity-100' : 'invisible opacity-0'
        )}
        style={{
          left: `clamp(calc(16px + ${PALETTE_HALF_WIDTH}), ${
            pageContext === 'workflow'
              ? 'calc(50% + (var(--sidebar-width) - var(--panel-width)) / 2)'
              : 'calc(var(--sidebar-width) / 2 + 50%)'
          }, calc(100% - 16px - ${PALETTE_HALF_WIDTH}))`,
        }}
      >
        <Command
          label='Search'
          shouldFilter={false}
          loop
          value={selected}
          onValueChange={setSelected}
        >
          <div className='flex h-14 items-center gap-3 px-5'>
            <SearchIcon className='size-4 shrink-0 text-[var(--text-icon)]' />
            <PaletteInput
              ref={inputRef}
              autoFocus={!atomicBrowserOcclusion}
              aria-label={switched && alternate ? alternate.label : 'Search anything'}
              value={search}
              onValueChange={handleSearchChange}
              onKeyDown={handleSearchKeyDown}
              placeholder={switched && alternate ? alternate.placeholder : 'Search anything…'}
              className='h-6 min-w-0 flex-1 bg-transparent text-md leading-6 text-[var(--text-primary)] outline-hidden placeholder:text-[var(--text-muted)]'
            />
            {search && (
              <Button
                variant='quiet'
                size='icon-sm'
                aria-label='Clear search'
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  handleSearchChange('')
                  inputRef.current?.focus()
                }}
              >
                <X className='size-3.5' />
              </Button>
            )}
          </div>
          {/* 85dvh - 112px = the viewport minus the 15% top offset, the field and footer bands
              and a gutter. The cap keeps the scroll box on-screen: cmdk aligns the selected row
              to its bottom edge, so a box past the fold parks the selection out of sight. */}
          <Command.List
            ref={listRef}
            label='Results'
            className='max-h-[min(448px,calc(85dvh-112px))] overflow-x-hidden overflow-y-auto overscroll-contain p-2 [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col'
          >
            {empty && (
              <Command.Empty className='flex items-center gap-2 px-3 pt-4 pb-5 text-sm leading-body text-[var(--text-muted)]'>
                {busy ? (
                  <>
                    <Spinner />
                    <span className='sr-only'>{empty}</span>
                  </>
                ) : (
                  empty
                )}
              </Command.Empty>
            )}
            {switched && alternate ? alternate.children : children}
          </Command.List>
          <PaletteFooter
            alternate={alternate}
            switched={switched}
            runsText={pendingSubmit || (!switched && Boolean(query))}
          />
        </Command>
      </div>
    </>,
    document.body
  )
}

type PaletteInputProps = Omit<ComponentProps<typeof Command.Input>, 'onKeyDown'> & {
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>, hasRows: boolean) => void
}

/** The palette's field, inside `Command`, so its key handler knows whether any row is listed. */
function PaletteInput({ onKeyDown, ...props }: PaletteInputProps) {
  const hasRows = useCommandState((state) => state.filtered.count > 0)
  return <Command.Input {...props} onKeyDown={(event) => onKeyDown(event, hasRows)} />
}

interface PaletteFooterProps {
  alternate?: PaletteAlternate
  switched: boolean
  /** Enter would run the typed text in the alternate, unless a row matches it here. */
  runsText: boolean
}

/**
 * The palette's footer: key hints on the left, the Enter hint and the highlighted row's buttons on the
 * right. A phone keeps only Tab and Enter, so each hint stays on one line.
 */
function PaletteFooter({ alternate, switched, runsText }: PaletteFooterProps) {
  const selected = useCommandState((state) => state.value)
  const hasRow = useCommandState((state) => state.filtered.count > 0)
  const enterLabel =
    alternate && ((switched && !alternate.onSubmit) || (runsText && (switched || !hasRow)))
      ? alternate.label
      : switched
        ? 'Open'
        : 'Select'
  return (
    <div className='flex h-10 items-center gap-4 border-t border-[var(--border)] px-4 text-caption leading-4.5 whitespace-nowrap text-[var(--text-muted)] max-sm:gap-3'>
      <span className='max-sm:hidden'>
        <kbd className='font-sans'>↑↓</kbd> Navigate
      </span>
      {alternate && (
        <span>
          <kbd className='font-sans'>tab</kbd> {switched ? 'Back' : alternate.label}
        </span>
      )}
      <span className='max-sm:hidden'>
        <kbd className='font-sans'>esc</kbd> Close
      </span>
      <span className='ml-auto flex items-center gap-2'>
        {switched && hasRow && selected && alternate?.actions?.(selected)}
        {(hasRow || runsText) && (
          <span>
            <kbd className='font-sans'>↵</kbd> {enterLabel}
          </span>
        )}
      </span>
    </div>
  )
}
