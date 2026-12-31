import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  blockVisibilityMock,
  blockVisibilityMockFns,
} from '@sim/testing/mocks/block-visibility.mock'
import {
  customBlockOperationsMock,
  customBlockOperationsMockFns,
} from '@sim/testing/mocks/custom-block-operations.mock'
import { setEnv } from '@sim/testing/mocks/env.mock'
import {
  integrationsAvailabilityMock,
  integrationsAvailabilityMockFns,
} from '@sim/testing/mocks/integrations-availability.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  allowedIntegrationTypes: vi.fn(),
}))

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/integrations/principal-scope.server', () => ({
  allowedIntegrationTypes: hoisted.allowedIntegrationTypes,
  principalUserId: (principal: { kind: string; userId?: string }) =>
    principal.kind === 'session' || principal.kind === 'personal_api_key'
      ? principal.userId
      : undefined,
}))

vi.mock('@/lib/core/config/block-visibility', () => blockVisibilityMock)

vi.mock('@/lib/workflows/custom-blocks/operations', () => customBlockOperationsMock)

vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)

vi.mock('@/blocks/custom/server-overlay', () => ({
  withCustomBlockOverlay: <T>(_rows: unknown, run: () => Promise<T>) => run(),
}))

vi.mock('@/blocks/visibility/server-context', () => ({
  withBlockVisibility: <T>(_state: unknown, run: () => Promise<T>) => run(),
}))

vi.mock('@/tools/tool-ids', () => ({
  getToolIds: () => Object.freeze(Object.keys(TOOL_METADATA)),
  resolveToolId: (toolId: string) => toolId,
}))

import { getCatalogBlock } from '@/lib/catalog/application/get-block'
import { getCatalogTool } from '@/lib/catalog/application/get-tool'
import { listCatalogBlocks } from '@/lib/catalog/application/list-blocks'
import { listCatalogTools } from '@/lib/catalog/application/list-tools'
import { readBlockCatalog } from '@/lib/catalog/application/read-block-catalog'
import { getAllBlocks, getBlock, getBlockMeta, getLatestBlockForViewer } from '@/blocks/registry'
import type { BlockConfig } from '@/blocks/types'
import { getModelOptions } from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { getToolMetadata } from '@/tools/metadata'
import { getToolOutputsMetadata } from '@/tools/metadata-outputs'

const TOOL_METADATA: Record<string, Record<string, unknown>> = {
  slack_message: {
    id: 'slack_message',
    name: 'Slack Send Message',
    description: 'Send a message.',
    version: '1.0.0',
    params: { text: { type: 'string', required: true } },
    hostedApiKey: 'none',
    oauth: { required: true, provider: 'slack' },
  },
  preview_call: {
    id: 'preview_call',
    name: 'Preview Call',
    description: 'Call the preview service.',
    version: '1.0.0',
    params: {},
    hostedApiKey: 'always',
  },
  confluence_read: {
    id: 'confluence_read',
    name: 'Confluence Read',
    description: 'Read a Confluence page.',
    version: '1.0.0',
    params: {},
    hostedApiKey: 'none',
  },
  confluence_read_v2: {
    id: 'confluence_read_v2',
    name: 'Confluence Read',
    description: 'Read a Confluence page.',
    version: '2.0.0',
    params: {},
    hostedApiKey: 'none',
  },
}

vi.mocked(getToolMetadata).mockImplementation((toolId: string) =>
  Object.hasOwn(TOOL_METADATA, toolId) ? TOOL_METADATA[toolId] : undefined
)
vi.mocked(getToolOutputsMetadata).mockReturnValue({
  ok: { type: 'boolean', description: 'Whether it worked.' },
})
vi.mocked(getBlockMeta).mockReturnValue({ tags: ['messaging'] })

const mocks = {
  ...hoisted,
  getBlockVisibility: blockVisibilityMockFns.mockGetBlockVisibility,
  listCustomBlocks: customBlockOperationsMockFns.mockListCustomBlocksWithInputsForWorkspace,
  isDeploymentAvailable:
    integrationsAvailabilityMockFns.mockIsIntegrationDeploymentAvailableForVisibility,
  loadWorkspace: workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext,
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  recordAudit: auditMockFns.mockRecordAudit,
  getAllBlocks: vi.mocked(getAllBlocks),
  getBlock: vi.mocked(getBlock),
  getLatestBlockForViewer: vi.mocked(getLatestBlockForViewer),
}

const WORKSPACE_ID = 'workspace-1'

const workspaceContext = {
  workspaceId: WORKSPACE_ID,
  workspaceOrganizationId: 'org-1',
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-1',
}

const session = createSessionPrincipal()

function block(overrides: Partial<BlockConfig> & { type: string }): BlockConfig {
  return {
    name: overrides.type,
    description: `${overrides.type} block`,
    category: 'tools',
    bgColor: '#000000',
    icon: (() => null) as unknown as BlockConfig['icon'],
    subBlocks: [],
    tools: { access: [] },
    inputs: {},
    outputs: {},
    ...overrides,
  } as BlockConfig
}

const slackBlock = block({
  type: 'slack',
  name: 'Slack',
  description: 'Send messages in Slack.',
  triggerAllowed: true,
  subBlocks: [
    {
      id: 'operation',
      type: 'dropdown',
      title: 'Operation',
      options: [{ id: 'send', label: 'Send message' }],
    },
    {
      id: 'text',
      type: 'long-input',
      title: 'Message',
      condition: { field: 'operation', value: 'send' },
    },
  ],
  tools: {
    access: ['slack_message'],
    config: { tool: () => 'slack_message' },
  },
})
const notionBlock = block({ type: 'notion', name: 'Notion', description: 'Read Notion pages.' })
const previewBlock = block({
  type: 'preview_thing',
  name: 'Preview thing',
  preview: true,
  tools: { access: ['preview_call'] },
})
const customBlock = block({
  type: 'custom_block_reports',
  name: 'Reports',
  description: 'Run the reports workflow.',
})
/** A superseded version: present in the registry, hidden from every discovery surface. */
const confluenceV1 = block({
  type: 'confluence',
  name: 'Confluence',
  hideFromToolbar: true,
})
const confluenceV2 = block({
  type: 'confluence_v2',
  name: 'Confluence',
  description: 'Read Confluence pages.',
  tools: { access: ['confluence_read_v2'] },
})

interface Visibility {
  revealed: Set<string>
  disabled: Set<string>
  previewTagged: Set<string>
}

const NOTHING_GATED: Visibility = {
  revealed: new Set<string>(),
  disabled: new Set<string>(),
  previewTagged: new Set<string>(),
}

/** The visibility document both the gate and the registry stub below resolve against. */
let visibility: Visibility = NOTHING_GATED

function setVisibility(state: Visibility): void {
  visibility = state
  mocks.getBlockVisibility.mockResolvedValue(state)
}

/**
 * Stands in for `getLatestBlockForViewer`: resolves an unversioned base type to
 * its highest version and applies the list's " (Preview)" display suffix. Those
 * are exactly the two behaviours the detail read used to lack, so the stub has
 * to reproduce them or the tests below would pass against the old `getBlock`.
 */
function resolveLatestForViewer(type: string, registry: BlockConfig[]): BlockConfig | undefined {
  const versionPattern = new RegExp(`^${type}_v(\\d+)$`)
  const latestVersioned = registry
    .filter((entry) => versionPattern.test(entry.type))
    .sort((left, right) => left.type.localeCompare(right.type))
    .at(-1)
  const block = latestVersioned ?? registry.find((entry) => entry.type === type)
  if (!block) return undefined
  return block.preview && visibility.previewTagged.has(block.type)
    ? { ...block, name: `${block.name} (Preview)` }
    : block
}

const listInput = {
  workspaceId: WORKSPACE_ID,
  sortBy: 'id' as const,
  sortOrder: 'asc' as const,
  offset: 0,
  limit: 50,
}

describe('catalog block and tool reads', () => {
  afterAll(resetEnvFlagsMock)

  beforeEach(() => {
    mocks.loadWorkspace.mockResolvedValue(workspaceContext)
    mocks.resolvePermission.mockResolvedValue('read')
    mocks.allowedIntegrationTypes.mockResolvedValue(null)
    setVisibility(NOTHING_GATED)
    mocks.listCustomBlocks.mockResolvedValue([])
    mocks.isDeploymentAvailable.mockReturnValue(true)
    setEnvFlags({ isHosted: true })
    mocks.getAllBlocks.mockReturnValue([slackBlock, notionBlock, customBlock])
    /** `isBlockTypeAccessControlExempt` reads the pure registry lookup. */
    mocks.getBlock.mockImplementation((type: string) =>
      [slackBlock, notionBlock, previewBlock, customBlock].find((entry) => entry.type === type)
    )
    mocks.getLatestBlockForViewer.mockImplementation((type: string) =>
      resolveLatestForViewer(type, [
        slackBlock,
        notionBlock,
        previewBlock,
        customBlock,
        confluenceV1,
        confluenceV2,
      ])
    )
  })

  it('offers only the catalog models the deployment does not hide', async () => {
    const modelBlock = block({
      type: 'model_block',
      subBlocks: [
        {
          id: 'model',
          type: 'combobox',
          title: 'Model',
          options: getModelOptions,
          defaultValue: 'claude-sonnet-4-0',
        },
      ],
    })
    mocks.getAllBlocks.mockReturnValue([modelBlock])
    mocks.getLatestBlockForViewer.mockImplementation((type: string) =>
      resolveLatestForViewer(type, [modelBlock])
    )
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    try {
      const modelIds = (detail: {
        inputSchema: Array<{ id: string; options?: { id: string }[] }>
      }) =>
        detail.inputSchema.find((field) => field.id === 'model')?.options?.map((o) => o.id) ?? []

      const { block: detail } = await getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'model_block' },
      })
      expect(detail.inputSchema.find((field) => field.id === 'model')?.defaultValue).toBeUndefined()
      const { blocks } = await readBlockCatalog.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID },
      })
      const listed = blocks.find((entry) => entry.id === 'model_block')

      for (const ids of [modelIds(detail), listed ? modelIds(listed) : []]) {
        expect(ids.length).toBeGreaterThan(0)
        expect(ids.filter((id) => !id.startsWith('bedrock/'))).toEqual([])
      }
    } finally {
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReset().mockReturnValue(null)
    }
  })

  it('advertises the deployment default model in the bulk catalog as in the block read', async () => {
    const modelBlock = block({
      type: 'model_block',
      subBlocks: [
        {
          id: 'model',
          type: 'combobox',
          title: 'Model',
          options: getModelOptions,
          defaultValue: DEFAULT_BLOCK_MODEL,
        },
      ],
    })
    mocks.getAllBlocks.mockReturnValue([modelBlock])
    setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
    try {
      const { blocks } = await readBlockCatalog.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID },
      })
      const field = blocks
        .find((entry) => entry.id === 'model_block')
        ?.inputSchema.find((entry) => entry.id === 'model')
      expect(field?.defaultValue).toBe('bedrock/anthropic.claude-sonnet-5-5')
    } finally {
      setEnv({ DEFAULT_MODEL: undefined })
    }
  })

  it('refreshes visibility and allowlist for every bulk read', async () => {
    mocks.getAllBlocks.mockReturnValue([slackBlock, previewBlock])
    setVisibility({
      revealed: new Set(['preview_thing']),
      disabled: new Set(),
      previewTagged: new Set(),
    })
    const before = await readBlockCatalog.execute({
      principal: session,
      input: { workspaceId: WORKSPACE_ID },
    })
    expect(before.blocks.map((block) => block.id)).toContain('preview_thing')
    setVisibility(NOTHING_GATED)
    mocks.allowedIntegrationTypes.mockResolvedValue(new Set(['notion']))
    const after = await readBlockCatalog.execute({
      principal: session,
      input: { workspaceId: WORKSPACE_ID },
    })
    expect(after.blocks.map((block) => block.id)).toEqual(['loop', 'parallel'])
  })

  it('denies a revoked bulk reader before resolving catalog policies or data', async () => {
    mocks.resolvePermission.mockResolvedValue(null)
    await expect(
      readBlockCatalog.execute({ principal: session, input: { workspaceId: WORKSPACE_ID } })
    ).rejects.toThrow()
    expect(mocks.getBlockVisibility).not.toHaveBeenCalled()
    expect(mocks.getAllBlocks).not.toHaveBeenCalled()
  })

  it('does not convert a bulk catalog policy outage into an empty catalog', async () => {
    mocks.allowedIntegrationTypes.mockRejectedValue(new Error('permission store unavailable'))
    await expect(
      readBlockCatalog.execute({ principal: session, input: { workspaceId: WORKSPACE_ID } })
    ).rejects.toThrow('permission store unavailable')
    expect(mocks.getAllBlocks).not.toHaveBeenCalled()
  })

  it('answers not found for a workspace the caller cannot reach', async () => {
    mocks.loadWorkspace.mockResolvedValue(null)

    await expect(
      listCatalogBlocks.execute({ principal: session, input: listInput })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Workspace not found' })
  })

  it('hides an unrevealed preview block from the list and from its detail read', async () => {
    mocks.getAllBlocks.mockReturnValue([slackBlock, previewBlock])

    const result = await listCatalogBlocks.execute({ principal: session, input: listInput })
    expect(result.entries.map((entry) => entry.id)).toEqual(['loop', 'parallel', 'slack'])

    await expect(
      getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'preview_thing' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Block not found' })
  })

  it('keeps a kill-switched sunset block hidden even when sunset blocks are asked for', async () => {
    const legacyTable = block({
      type: 'table',
      hideFromToolbar: true,
      sunset: { status: 'legacy', replacedBy: 'table_v2' },
    })
    mocks.getAllBlocks.mockReturnValue([slackBlock, legacyTable])
    setVisibility({ ...NOTHING_GATED, disabled: new Set(['table']) })

    const included = await listCatalogBlocks.execute({
      principal: session,
      input: { ...listInput, includeSunset: true },
    })
    expect(included.entries.map((entry) => entry.id)).toEqual(['loop', 'parallel', 'slack'])
  })

  it('reads a sunset block hidden from the toolbar by its id, naming its replacement first', async () => {
    const starter = block({
      type: 'starter',
      description: 'Start the workflow.',
      hideFromToolbar: true,
      sunset: { status: 'legacy', replacedBy: 'start_trigger' },
    })
    mocks.getAllBlocks.mockReturnValue([slackBlock, starter])
    mocks.getBlock.mockImplementation((type: string) =>
      [slackBlock, starter, confluenceV1].find((entry) => entry.type === type)
    )

    const { block: detail } = await getCatalogBlock.execute({
      principal: session,
      input: { workspaceId: WORKSPACE_ID, blockId: 'starter' },
    })
    expect(detail.id).toBe('starter')
    expect(detail.description).toBe('Legacy — replaced by start_trigger. Start the workflow.')

    // With no newer version, a toolbar-hidden block with no sunset stays unknown.
    mocks.getLatestBlockForViewer.mockReturnValue(undefined)
    await expect(
      getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'confluence' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Block not found' })

    setVisibility({ ...NOTHING_GATED, disabled: new Set(['starter']) })
    await expect(
      getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'starter' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Block not found' })
  })

  it('drops a kill-switched block from the list and 404s its detail', async () => {
    setVisibility({
      revealed: new Set<string>(),
      disabled: new Set(['notion']),
      previewTagged: new Set<string>(),
    })

    const result = await listCatalogBlocks.execute({ principal: session, input: listInput })
    expect(result.entries.map((entry) => entry.id)).not.toContain('notion')

    await expect(
      getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'notion' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Block not found' })
  })

  /**
   * The gate answers in the resolved vocabulary — `slack` is judged as
   * `slack_v2` on both sides — so the allowlist naming the successor is what
   * keeps the legacy block visible.
   */
  it('drops a block the permission-group allowlist excludes, from list and detail alike', async () => {
    mocks.allowedIntegrationTypes.mockResolvedValue(new Set(['slack_v2']))

    const result = await listCatalogBlocks.execute({ principal: session, input: listInput })
    expect(result.entries.map((entry) => entry.id)).toEqual(['loop', 'parallel', 'slack'])

    await expect(
      getCatalogBlock.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, blockId: 'notion' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('pages the sorted sequence and reports whether more remain', async () => {
    const first = await listCatalogBlocks.execute({
      principal: session,
      input: { ...listInput, limit: 2 },
    })
    expect(first.entries.map((entry) => entry.id)).toEqual(['custom_block_reports', 'loop'])
    expect(first.hasMore).toBe(true)

    const second = await listCatalogBlocks.execute({
      principal: session,
      input: { ...listInput, limit: 2, offset: 2 },
    })
    expect(second.entries.map((entry) => entry.id)).toEqual(['notion', 'parallel'])
    expect(second.hasMore).toBe(true)
  })

  it('lists only the tools a visible block exposes', async () => {
    mocks.getAllBlocks.mockReturnValue([slackBlock, previewBlock])

    const result = await listCatalogTools.execute({ principal: session, input: listInput })

    expect(result.entries.map((entry) => entry.id)).toEqual(['slack_message'])
  })

  it('answers not found for an unknown tool and for one no visible block exposes', async () => {
    await expect(
      getCatalogTool.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, toolId: 'nope_missing' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Tool not found' })

    mocks.getAllBlocks.mockReturnValue([slackBlock])
    await expect(
      getCatalogTool.execute({
        principal: session,
        input: { workspaceId: WORKSPACE_ID, toolId: 'preview_call' },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'Tool not found' })
  })

  it('orders by code unit rather than the process locale', async () => {
    mocks.getAllBlocks.mockReturnValue([
      block({ type: 'b_lower', name: 'apple' }),
      block({ type: 'a_upper', name: 'Banana' }),
    ])

    const result = await listCatalogBlocks.execute({
      principal: session,
      input: { ...listInput, sortBy: 'name' },
    })

    /**
     * `'Banana'.localeCompare('apple')` is negative under an en locale and
     * positive by code unit. Pinning the code-unit answer is what makes an
     * offset cursor name the same row on every instance, whatever its `LANG`.
     */
    expect(result.entries.map((entry) => entry.name)).toEqual([
      'Banana',
      'Loop',
      'Parallel',
      'apple',
    ])
  })
})
