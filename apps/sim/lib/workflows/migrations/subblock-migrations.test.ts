import { afterAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { getAllBlocks } from '@/blocks/registry'
import type { BlockState } from '@/stores/workflows/workflow/types'

vi.unmock('@/blocks/registry')

import {
  backfillCanonicalModes,
  migrateCanonicalModeIds,
  migrateSubblockIds,
  SUBBLOCK_ID_MIGRATIONS,
} from '@/lib/workflows/migrations/subblock-migrations'
import * as blocksBarrel from '@/blocks'
import { getBlock as getRealBlock } from '@/blocks/registry'

/**
 * Under `isolate: false` the module under test may already be cached from an
 * earlier test file, bound to the global `@/blocks/registry` mock through the
 * `@/blocks` barrel. `vi.unmock` alone cannot rebind that cached instance, so
 * route the barrel's `getBlock` to the real registry via a spy on the shared
 * barrel namespace — it patches whichever instance the cached module reads.
 */
let getBlockSpy: MockInstance<typeof blocksBarrel.getBlock>
beforeEach(() => {
  getBlockSpy = vi.spyOn(blocksBarrel, 'getBlock').mockImplementation(getRealBlock)
})

afterAll(() => {
  getBlockSpy.mockRestore()
})

function makeBlock(overrides: Partial<BlockState> & { type: string }): BlockState {
  return {
    id: 'block-1',
    name: 'Test',
    position: { x: 0, y: 0 },
    subBlocks: {},
    outputs: {},
    enabled: true,
    ...overrides,
  } as BlockState
}

/**
 * `dropParkedSubblocks` deletes any subblock whose id starts with `_removed_`,
 * on the assumption that no live block declares one. Nothing enforces that
 * naming rule at the block level, so pin it here — a block that adopted the
 * prefix for a real field would have its value silently deleted on every load.
 */
describe('_removed_ prefix invariant', () => {
  it('is never used as a live subblock id', () => {
    const offenders = getAllBlocks().flatMap((block) =>
      (block.subBlocks ?? [])
        .filter((subBlock) => subBlock.id.startsWith('_removed_'))
        .map((subBlock) => `${block.type}.${subBlock.id}`)
    )
    expect(offenders).toEqual([])
  })
})

/**
 * A migration target that names no live subblock silently drops the value: the
 * rename writes a key nothing reads, and the sweep or the serializer discards
 * it. Nothing else checks the right-hand side of the map.
 */
describe('migration targets', () => {
  it('every rename points at a subblock that still exists', () => {
    const offenders: string[] = []
    for (const [blockType, migrations] of Object.entries(SUBBLOCK_ID_MIGRATIONS)) {
      const config = getAllBlocks().find((block) => block.type === blockType)
      if (!config) {
        offenders.push(`${blockType} (block not registered)`)
        continue
      }
      const liveIds = new Set((config.subBlocks ?? []).map((subBlock) => subBlock.id))
      for (const { from, to } of migrations) {
        if (to.startsWith('_removed_')) continue
        if (!liveIds.has(to)) offenders.push(`${blockType}.${from} -> ${to}`)
      }
    }
    expect(offenders).toEqual([])
  })

  /**
   * A scope naming an operation or trigger the block cannot select never fires, so the
   * legacy value it was added to rescue stays stranded — a silent no-op that
   * reads as a shipped fix.
   */
  it('every operation or trigger scope names one the block offers', () => {
    const offenders: string[] = []
    for (const [blockType, migrations] of Object.entries(SUBBLOCK_ID_MIGRATIONS)) {
      const config = getAllBlocks().find((block) => block.type === blockType)
      const operationConfig = config?.subBlocks?.find((subBlock) => subBlock.id === 'operation')
      const offered = new Set(
        (Array.isArray(operationConfig?.options) ? operationConfig.options : []).map((option) =>
          typeof option === 'string' ? option : ((option as { id?: string }).id ?? '')
        )
      )
      const triggers = new Set(config?.triggers?.available)
      for (const { from, to, whenOperation, whenTrigger } of migrations) {
        for (const operation of whenOperation ?? []) {
          if (!offered.has(operation))
            offenders.push(`${blockType}.${from} -> ${to} @ ${operation}`)
        }
        for (const trigger of whenTrigger ?? []) {
          if (!triggers.has(trigger)) offenders.push(`${blockType}.${from} -> ${to} @ ${trigger}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  /**
   * An unconditional rename off an id that is still a live control steals that
   * control's value on every load. Every such rename must be scoped.
   */
  it('never renames off an id that is still a live control, unscoped', () => {
    const offenders: string[] = []
    for (const [blockType, migrations] of Object.entries(SUBBLOCK_ID_MIGRATIONS)) {
      const config = getAllBlocks().find((block) => block.type === blockType)
      if (!config) continue
      const liveIds = new Set((config.subBlocks ?? []).map((subBlock) => subBlock.id))
      for (const { from, to, whenOperation, whenTrigger } of migrations) {
        if (whenOperation || whenTrigger) continue
        if (liveIds.has(from)) offenders.push(`${blockType}.${from} -> ${to}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('migrateSubblockIds', () => {
  describe('Microsoft Teams chat ID', () => {
    const chatId = { id: 'chatId', type: 'short-input' as const, value: '19:abc@thread.v2' }
    const teamsBlock = (
      triggerMode: boolean,
      selectedTriggerId: string,
      extra: BlockState['subBlocks'] = {}
    ) =>
      makeBlock({
        type: 'microsoft_teams',
        triggerMode,
        subBlocks: {
          selectedTriggerId: {
            id: 'selectedTriggerId',
            type: 'dropdown',
            value: selectedTriggerId,
          },
          chatId,
          ...extra,
        },
      })

    it('moves to the current field of a chat trigger, so the trigger can be redeployed', () => {
      const { blocks, migrated } = migrateSubblockIds({
        b1: teamsBlock(true, 'microsoftteams_chat_subscription'),
      })
      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.triggerChatId.value).toBe('19:abc@thread.v2')
      expect(blocks.b1.subBlocks).not.toHaveProperty('chatId')
    })

    it('moves on a block that names its trigger only in the older triggerId field', () => {
      const { blocks } = migrateSubblockIds({
        b1: teamsBlock(true, '', {
          triggerId: {
            id: 'triggerId',
            type: 'short-input',
            value: 'microsoftteams_chat_subscription',
          },
        }),
      })
      expect(blocks.b1.subBlocks.triggerChatId.value).toBe('19:abc@thread.v2')
    })

    it('does not replace a chat already entered in the current field', () => {
      const { blocks } = migrateSubblockIds({
        b1: teamsBlock(true, 'microsoftteams_chat_subscription', {
          triggerChatId: { id: 'triggerChatId', type: 'short-input', value: '19:new@thread.v2' },
        }),
      })
      expect(blocks.b1.subBlocks.triggerChatId.value).toBe('19:new@thread.v2')
    })

    it.each([
      ['an action block', false, 'microsoftteams_chat_subscription'],
      ['the channel trigger', true, 'microsoftteams_webhook'],
    ])('stays in place on %s', (_label, triggerMode, selectedTriggerId) => {
      const { blocks, migrated } = migrateSubblockIds({
        b1: teamsBlock(triggerMode, selectedTriggerId),
      })
      expect(migrated).toBe(false)
      expect(blocks.b1.subBlocks.chatId).toEqual(chatId)
    })
  })

  describe('Webflow trigger site and collection', () => {
    const webflowBlock = (
      triggerMode: boolean,
      selectedTriggerId: string,
      extra: BlockState['subBlocks'] = {}
    ) =>
      makeBlock({
        type: 'webflow',
        triggerMode,
        subBlocks: {
          selectedTriggerId: {
            id: 'selectedTriggerId',
            type: 'dropdown',
            value: selectedTriggerId,
          },
          siteId: { id: 'siteId', type: 'dropdown', value: 'site1' },
          collectionId: { id: 'collectionId', type: 'dropdown', value: 'collection1' },
          ...extra,
        },
      })

    it.each(getAllBlocks().find((block) => block.type === 'webflow')?.triggers?.available ?? [])(
      'moves the site of a saved %s trigger, so it can be redeployed',
      (triggerId) => {
        const { blocks } = migrateSubblockIds({ b1: webflowBlock(true, triggerId) })
        expect(blocks.b1.subBlocks.triggerSiteId.value).toBe('site1')
        // The form trigger has no collection field to move the value to.
        expect(blocks.b1.subBlocks.triggerCollectionId?.value).toBe(
          triggerId === 'webflow_form_submission' ? undefined : 'collection1'
        )
      }
    )

    it('does not replace a site already chosen in the current field', () => {
      const { blocks } = migrateSubblockIds({
        b1: webflowBlock(true, 'webflow_form_submission', {
          triggerSiteId: { id: 'triggerSiteId', type: 'dropdown', value: 'site2' },
        }),
      })
      expect(blocks.b1.subBlocks.triggerSiteId.value).toBe('site2')
    })

    it.each([
      ['another site', 'site2', undefined],
      ['the same site', 'site1', 'collection1'],
    ])('with %s chosen since, keeps a collection only with its own site', (_label, site, kept) => {
      const { blocks } = migrateSubblockIds({
        b1: webflowBlock(true, 'webflow_collection_item_created', {
          triggerSiteId: { id: 'triggerSiteId', type: 'dropdown', value: site },
        }),
      })
      expect(blocks.b1.subBlocks.triggerSiteId.value).toBe(site)
      expect(blocks.b1.subBlocks.triggerCollectionId?.value).toBe(kept)
    })

    it.each([
      [
        'the stored trigger',
        { triggerId: { id: 'triggerId', type: 'short-input', value: 'webflow_form_submission' } },
        undefined,
      ],
      ["the block's first trigger", {}, 'collection1'],
    ] as Array<[string, BlockState['subBlocks'], string | undefined]>)(
      'uses %s when none is selected, as deploying does',
      (_label, extra, collection) => {
        const block = webflowBlock(true, '', extra)
        const { selectedTriggerId: _none, ...subBlocks } = block.subBlocks
        const { blocks } = migrateSubblockIds({ b1: { ...block, subBlocks } })
        expect(blocks.b1.subBlocks.triggerSiteId.value).toBe('site1')
        expect(blocks.b1.subBlocks.triggerCollectionId?.value).toBe(collection)
      }
    )

    it('leaves an action block alone', () => {
      const block = webflowBlock(false, 'webflow_collection_item_created')
      const { blocks, migrated } = migrateSubblockIds({ b1: block })
      expect(migrated).toBe(false)
      expect(blocks.b1).toBe(block)
    })
  })

  it.each([
    { operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' }, value: '42' },
    { operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' }, value: '' },
    { operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' }, value: null },
    { operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' }, value: false },
    { operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' }, value: 0 },
    { operation: 'convert_prospect', value: '42' },
  ])(
    'preserves bare Greenhouse input $value during import normalization',
    ({ operation, value }) => {
      const legacySubBlocks: Record<string, unknown> = {
        operation,
        id: { id: 'id', type: 'short-input', value: 'unrelated-candidate' },
        update_application_id: value,
        convert_prospect_job_id: '<lookup.job.id>',
      }
      const block = makeBlock({
        type: 'greenhouse_v2',
        subBlocks: legacySubBlocks as BlockState['subBlocks'],
      })
      const result = migrateSubblockIds({ 'block-1': block })
      const saved = result.blocks['block-1'].subBlocks
      expect(saved.id.value).toBe(value)
      expect(saved.job_id.value).toBe('<lookup.job.id>')
      expect(saved).not.toHaveProperty('update_application_id')
      expect(migrateSubblockIds(result.blocks).migrated).toBe(false)
    }
  )

  it('retains wrapped Greenhouse source metadata while replacing the canonical target', () => {
    const source = {
      id: 'update_application_id',
      type: 'short-input' as const,
      value: '42',
      metadata: { source: { reference: 'candidate-lookup' } },
    }
    const block = makeBlock({
      type: 'greenhouse_v2',
      subBlocks: {
        operation: { id: 'operation', type: 'dropdown', value: 'update_application' },
        id: { id: 'id', type: 'short-input', value: 'unrelated-candidate' },
        update_application_id: source,
      },
    })
    const result = migrateSubblockIds({ 'block-1': block })
    expect(result.blocks['block-1'].subBlocks.id).toMatchObject({
      value: '42',
      metadata: source.metadata,
    })
    expect(block.subBlocks.update_application_id).toBe(source)
  })

  it('preserves a bare Greenhouse array over a stale list filter during import', () => {
    const legacySubBlocks: Record<string, unknown> = {
      operation: { id: 'operation', type: 'dropdown', value: 'create_application' },
      job_ids: { id: 'job_ids', type: 'short-input', value: '99' },
      create_application_job_ids: [42, 81],
    }
    const block = makeBlock({
      type: 'greenhouse_v2',
      subBlocks: legacySubBlocks as BlockState['subBlocks'],
    })
    const result = migrateSubblockIds({ 'block-1': block })
    expect(result.blocks['block-1'].subBlocks.job_ids.value).toEqual([42, 81])
    expect(result.blocks['block-1'].subBlocks).not.toHaveProperty('create_application_job_ids')
  })

  it.each(['42', ''])(
    'preserves the active Greenhouse alias %j over an unrelated stored target',
    (value) => {
      const block = makeBlock({
        type: 'greenhouse_v2',
        subBlocks: {
          operation: { id: 'operation', type: 'dropdown', value: 'convert_prospect' },
          id: { id: 'id', type: 'short-input', value: 'stale-candidate' },
          update_application_id: { id: 'update_application_id', type: 'short-input', value },
          job_id: { id: 'job_id', type: 'short-input', value: '123' },
          convert_prospect_job_id: {
            id: 'convert_prospect_job_id',
            type: 'short-input',
            value: '<lookup.job.id>',
          },
          created_at_filter: {
            id: 'created_at_filter',
            type: 'code',
            value: '{"gte":"2026-01-01"}',
          },
        },
      })
      const result = migrateSubblockIds({ 'block-1': block })
      const saved = result.blocks['block-1'].subBlocks
      expect(saved.id.value).toBe(value)
      expect(saved.job_id.value).toBe('<lookup.job.id>')
      expect(saved).not.toHaveProperty('update_application_id')
      expect(saved).not.toHaveProperty('convert_prospect_job_id')
      expect(saved).not.toHaveProperty('created_at_filter')
      expect(block.subBlocks.id.value).toBe('stale-candidate')
      expect(migrateSubblockIds(result.blocks).migrated).toBe(false)
    }
  )

  it.each([undefined, 'unrecognized_operation'])(
    'preserves incomplete Greenhouse imports with operation %j',
    (operation) => {
      const block = makeBlock({
        type: 'greenhouse_v2',
        subBlocks: {
          ...(operation
            ? { operation: { id: 'operation', type: 'dropdown' as const, value: operation } }
            : {}),
          update_application_id: { id: 'update_application_id', type: 'short-input', value: '42' },
          created_at_filter: {
            id: 'created_at_filter',
            type: 'code',
            value: '{"gte":"2026-01-01"}',
          },
        },
      })
      const result = migrateSubblockIds({ 'block-1': block })
      expect(result.migrated).toBe(false)
      expect(result.blocks['block-1']).toBe(block)
    }
  )

  it('drops inactive Greenhouse aliases before a later operation switch can overwrite a new value', () => {
    const block = makeBlock({
      type: 'greenhouse_v2',
      subBlocks: {
        operation: { id: 'operation', type: 'dropdown', value: 'create_candidate' },
        id: { id: 'id', type: 'short-input', value: null },
        update_application_id: { id: 'update_application_id', type: 'short-input', value: '' },
      },
    })
    const first = migrateSubblockIds({ 'block-1': block })
    expect(first.blocks['block-1'].subBlocks).not.toHaveProperty('update_application_id')
    const edited = {
      ...first.blocks['block-1'],
      subBlocks: {
        ...first.blocks['block-1'].subBlocks,
        operation: { id: 'operation', type: 'dropdown' as const, value: 'update_application' },
        id: { id: 'id', type: 'short-input' as const, value: '123' },
      },
    }
    const second = migrateSubblockIds({ 'block-1': edited })
    expect(second.blocks['block-1'].subBlocks.id.value).toBe('123')
    expect(second.migrated).toBe(false)
  })

  it('leaves the legacy Greenhouse block unchanged', () => {
    const block = makeBlock({
      type: 'greenhouse',
      subBlocks: {
        operation: { id: 'operation', type: 'dropdown', value: 'get_candidate' },
        id: { id: 'id', type: 'short-input', value: '42' },
        update_application_id: { id: 'update_application_id', type: 'short-input', value: '99' },
      },
    })
    const result = migrateSubblockIds({ 'block-1': block })
    expect(result.migrated).toBe(false)
    expect(result.blocks['block-1']).toBe(block)
  })

  it('preserves MCP canonical modes through the full normalization pipeline', () => {
    const block = makeBlock({
      type: 'mcp',
      advancedMode: true,
      subBlocks: {
        server: { id: 'server', type: 'mcp-server-selector', value: 'parent-server' },
        connection: { id: 'connection', type: 'mcp-server-selector', value: '<lookup.id>' },
        tool: { id: 'tool', type: 'mcp-tool-selector', value: 'read' },
        operation: { id: 'operation', type: 'dropdown', value: 'run' },
        arguments: { id: 'arguments', type: 'mcp-dynamic-args', value: '{"query":"sim"}' },
      },
    })
    const result = migrateSubblockIds({ 'block-1': block })
    expect(result.migrated).toBe(true)
    expect(result.blocks['block-1'].data?.canonicalModes).toEqual({
      server: 'advanced',
      tool: 'advanced',
    })
    expect(result.blocks['block-1'].subBlocks.serverReference.value).toBe('<lookup.id>')
    expect(result.blocks['block-1'].subBlocks.toolReference.value).toBe('read')
    expect(result.blocks['block-1'].subBlocks.connection).toBeUndefined()
    expect(result.blocks['block-1'].subBlocks.arguments.value).toBe('{"query":"sim"}')
    expect(migrateSubblockIds(result.blocks).migrated).toBe(false)
  })

  it('discards group selectors while preserving connected-account operation settings', () => {
    const email = { id: 'email', type: 'short-input' as const, value: 'person@example.com' }
    const operation = { id: 'operation', type: 'dropdown' as const, value: 'list_credentials' }
    const input = {
      b1: makeBlock({
        type: 'credential_group',
        subBlocks: {
          credentialGroup: { id: 'credentialGroup', type: 'dropdown', value: 'group-1' },
          manualCredentialGroup: {
            id: 'manualCredentialGroup',
            type: 'short-input',
            value: '<other-group.id>',
          },
          email,
          operation,
        },
      }),
    }

    const { blocks, migrated } = migrateSubblockIds(input)

    expect(migrated).toBe(true)
    expect(blocks.b1.subBlocks).toEqual({ email, operation })
    expect(migrateSubblockIds(blocks).migrated).toBe(false)
  })

  it('should preserve Instagram insight metrics after the subblock rename', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'instagram',
        subBlocks: {
          metrics: {
            id: 'metrics',
            type: 'short-input',
            value: 'reach,views',
          },
        },
      }),
    }

    const { blocks, migrated } = migrateSubblockIds(input)

    expect(migrated).toBe(true)
    expect(blocks.b1.subBlocks.insightMetrics).toEqual({
      id: 'insightMetrics',
      type: 'short-input',
      value: 'reach,views',
    })
    expect(blocks.b1.subBlocks.metrics).toBeUndefined()
  })

  it.each(['slack', 'slack_v2'])(
    'removes the retired channel page cap from %s while preserving pagination inputs',
    (type) => {
      const input = {
        b1: makeBlock({
          type,
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'list_channels' },
            channelMaxPages: { id: 'channelMaxPages', type: 'short-input', value: '200' },
            channelLimit: { id: 'channelLimit', type: 'short-input', value: '50' },
            paginationCursor: { id: 'paginationCursor', type: 'short-input', value: 'cursor-2' },
            historyMaxPages: { id: 'historyMaxPages', type: 'short-input', value: '10' },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks).not.toHaveProperty('channelMaxPages')
      expect(blocks.b1.subBlocks).not.toHaveProperty('_removed_channelMaxPages')
      expect(blocks.b1.subBlocks.channelLimit.value).toBe('50')
      expect(blocks.b1.subBlocks.paginationCursor.value).toBe('cursor-2')
      expect(blocks.b1.subBlocks.historyMaxPages.value).toBe('10')
      expect(migrateSubblockIds(blocks).migrated).toBe(false)
    }
  )

  describe('snowflake block', () => {
    it('renames the object fields onto their advanced text inputs', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'snowflake',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'insert_rows' },
            // Every legacy id in the map, so a rename added later without a
            // matching assertion still fails here.
            ...Object.fromEntries(
              SUBBLOCK_ID_MIGRATIONS.snowflake.map(({ from }) => [
                from,
                { id: from, type: 'short-input', value: `value-${from}` },
              ])
            ),
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      // The advanced text members, not the pickers: a migrated block has no
      // credential yet, so a picker could not hydrate the stored name.
      for (const { from, to } of SUBBLOCK_ID_MIGRATIONS.snowflake) {
        if (to.startsWith('_removed_')) continue
        expect(blocks.b1.subBlocks[to]?.value, `${from} -> ${to}`).toBe(`value-${from}`)
        expect(blocks.b1.subBlocks[from], from).toBeUndefined()
      }
    })

    /**
     * Secret scrubbing for exports walks the block config, so a value parked
     * under a key the config no longer declares would never be cleared. A
     * `_removed_` target must drop the value, not carry it forward.
     */
    it('discards the retired host and programmatic access token', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'snowflake',
          subBlocks: {
            host: { id: 'host', type: 'short-input', value: 'acme.snowflakecomputing.com' },
            apiKey: { id: 'apiKey', type: 'short-input', value: 'super-secret-pat' },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.apiKey).toBeUndefined()
      expect(blocks.b1.subBlocks.host).toBeUndefined()
      expect(blocks.b1.subBlocks._removed_apiKey).toBeUndefined()
      expect(blocks.b1.subBlocks._removed_host).toBeUndefined()
      expect(JSON.stringify(blocks.b1)).not.toContain('super-secret-pat')
    })
  })

  /**
   * An earlier version of this migration renamed retired fields into a
   * `_removed_*` key instead of deleting them, so deployed workflows still hold
   * those values. They match no `oldId`, so only a dedicated sweep clears them.
   */
  it('drops values parked by an earlier run of the migration', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'rippling',
        subBlocks: {
          _removed_email: { id: '_removed_email', type: 'short-input', value: 'ada@example.com' },
          _removed_firstName: { id: '_removed_firstName', type: 'short-input', value: 'Ada' },
          // Not in rippling's rename map, so it must survive the sweep untouched.
          credential: { id: 'credential', type: 'oauth-input', value: 'cred-1' },
        },
      }),
      // A block type with no rename map at all must still be swept.
      b2: makeBlock({
        type: 'snowflake',
        subBlocks: {
          _removed_apiKey: {
            id: '_removed_apiKey',
            type: 'short-input',
            value: 'super-secret-pat',
          },
        },
      }),
    }

    const { blocks, migrated } = migrateSubblockIds(input)

    expect(migrated).toBe(true)
    expect(blocks.b1.subBlocks._removed_email).toBeUndefined()
    expect(blocks.b1.subBlocks._removed_firstName).toBeUndefined()
    expect(blocks.b1.subBlocks.credential?.value).toBe('cred-1')
    expect(blocks.b2.subBlocks._removed_apiKey).toBeUndefined()
    expect(JSON.stringify(blocks)).not.toContain('super-secret-pat')
    expect(JSON.stringify(blocks)).not.toContain('ada@example.com')
  })

  describe('knowledge block', () => {
    it('should rename knowledgeBaseId to knowledgeBaseSelector', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'knowledge',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'search' },
            knowledgeBaseId: {
              id: 'knowledgeBaseId',
              type: 'knowledge-base-selector',
              value: 'kb-uuid-123',
            },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.knowledgeBaseSelector).toEqual({
        id: 'knowledgeBaseSelector',
        type: 'knowledge-base-selector',
        value: 'kb-uuid-123',
      })
      expect(blocks.b1.subBlocks.knowledgeBaseId).toBeUndefined()
      expect(blocks.b1.subBlocks.operation.value).toBe('search')
    })

    it('should prefer new key when both old and new exist', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'knowledge',
          subBlocks: {
            knowledgeBaseId: {
              id: 'knowledgeBaseId',
              type: 'knowledge-base-selector',
              value: 'stale-kb',
            },
            knowledgeBaseSelector: {
              id: 'knowledgeBaseSelector',
              type: 'knowledge-base-selector',
              value: 'fresh-kb',
            },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.knowledgeBaseSelector.value).toBe('fresh-kb')
      expect(blocks.b1.subBlocks.knowledgeBaseId).toBeUndefined()
    })
  })

  it('should not mutate the input blocks', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        subBlocks: {
          knowledgeBaseId: {
            id: 'knowledgeBaseId',
            type: 'knowledge-base-selector',
            value: 'kb-uuid',
          },
        },
      }),
    }

    const { blocks } = migrateSubblockIds(input)

    expect(input.b1.subBlocks.knowledgeBaseId).toBeDefined()
    expect(blocks.b1.subBlocks.knowledgeBaseSelector).toBeDefined()
    expect(blocks).not.toBe(input)
  })

  it('should repair malformed subBlocks for every block type without deleting values', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'function',
        subBlocks: {
          code: { id: 'code', type: 'unknown', value: 'console.log("hi")' },
          language: { value: 'javascript' },
          undefined: { type: 'unknown', value: null },
          noId: { type: 'short-input', value: 'stale' },
          noType: { id: 'noType', value: 'stale' },
          unknownType: { id: 'unknownType', type: 'unknown', value: 'preserved' },
          notRecord: 'stale',
          arrayValue: ['a', 'b'],
        } as unknown as BlockState['subBlocks'],
      }),
    }

    const { blocks, migrated } = migrateSubblockIds(input)

    expect(migrated).toBe(true)
    expect(blocks.b1.subBlocks.code).toEqual({
      id: 'code',
      type: 'code',
      value: 'console.log("hi")',
    })
    expect(blocks.b1.subBlocks.language).toEqual({
      id: 'language',
      type: 'dropdown',
      value: 'javascript',
    })
    expect(blocks.b1.subBlocks.undefined).toBeUndefined()
    expect(blocks.b1.subBlocks.noId).toBeUndefined()
    expect(blocks.b1.subBlocks.noType).toBeUndefined()
    expect(blocks.b1.subBlocks.unknownType).toBeUndefined()
    expect(blocks.b1.subBlocks.notRecord).toBeUndefined()
    expect(blocks.b1.subBlocks.arrayValue).toBeUndefined()
  })

  it('should preserve malformed legacy subBlocks before renaming them', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        subBlocks: {
          knowledgeBaseId: {
            id: 'knowledgeBaseId',
            type: 'unknown',
            value: 'kb-uuid-123',
          },
        },
      }),
    }

    const { blocks, migrated } = migrateSubblockIds(input)

    expect(migrated).toBe(true)
    expect(blocks.b1.subBlocks.knowledgeBaseId).toBeUndefined()
    expect(blocks.b1.subBlocks.knowledgeBaseSelector).toEqual({
      id: 'knowledgeBaseSelector',
      type: 'knowledge-base-selector',
      value: 'kb-uuid-123',
    })
  })

  /**
   * The suffixed Cloudflare read-filter ids existed only between #6740 and the
   * restore, and never shipped in a release. They are dropped rather than renamed
   * onto `name`/`type`/`content`/`proxied`/`tags`, which every Cloudflare block
   * already materializes — a rename would hit the collision guard and discard the
   * value regardless, while leaving the stale key parked in state.
   */
  describe('cloudflare block', () => {
    it('drops the staging-only read-filter ids without disturbing the restored ids', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'cloudflare',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'list_dns_records' },
            zoneNameFilter: { id: 'zoneNameFilter', type: 'short-input', value: 'example.com' },
            dnsNameFilter: { id: 'dnsNameFilter', type: 'short-input', value: 'www' },
            dnsTypeFilter: { id: 'dnsTypeFilter', type: 'dropdown', value: 'A' },
            dnsContentFilter: { id: 'dnsContentFilter', type: 'short-input', value: '1.2.3.4' },
            dnsProxiedFilter: { id: 'dnsProxiedFilter', type: 'dropdown', value: 'true' },
            purgeTags: { id: 'purgeTags', type: 'short-input', value: 'tag-a' },
            cursor: { id: 'cursor', type: 'short-input', value: 'abc' },
            name: { id: 'name', type: 'short-input', value: '' },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      for (const legacyId of [
        'zoneNameFilter',
        'dnsNameFilter',
        'dnsTypeFilter',
        'dnsContentFilter',
        'dnsProxiedFilter',
        'purgeTags',
        'cursor',
      ]) {
        expect(blocks.b1.subBlocks[legacyId]).toBeUndefined()
        expect(blocks.b1.subBlocks[`_removed_${legacyId}`]).toBeUndefined()
      }
      expect(blocks.b1.subBlocks.operation.value).toBe('list_dns_records')
      expect(blocks.b1.subBlocks.name.value).toBe('')
    })
  })

  describe('servicenow block', () => {
    it('moves a legacy Read Records projection onto readFields', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'servicenow',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'servicenow_read_record' },
            fields: {
              id: 'fields',
              type: 'short-input',
              value: 'number,short_description,priority',
            },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.readFields.value).toBe('number,short_description,priority')
      expect(blocks.b1.subBlocks.fields).toBeUndefined()
    })

    /**
     * The shipped block shared `fields` between the Create/Update Record JSON
     * body and the Read Records projection, and a subblock value survives an
     * operation switch. So `operation: servicenow_read_record` holding a JSON
     * body under `fields` is a reachable saved state, and promoting that body
     * onto `readFields` would send it as `sysparm_fields`.
     */
    it('leaves a Create Record JSON body under fields when the operation was switched to Read Records', () => {
      const body = '{\n  "short_description": "Issue description",\n  "priority": "1"\n}'
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'servicenow',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'servicenow_read_record' },
            fields: { id: 'fields', type: 'code', value: body },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(false)
      expect(blocks.b1.subBlocks.readFields).toBeUndefined()
      expect(blocks.b1.subBlocks.fields.value).toBe(body)
    })

    /**
     * A scalar body carries no `{` or `[`, so a prefix check would have read it
     * as a field list. Parsing is what separates the two spaces.
     */
    it.each([
      ['a boolean', 'true'],
      ['a quoted string', '"short_description"'],
      ['a number', '42'],
      ['null', 'null'],
    ])('leaves %s under fields rather than promoting it to a projection', (_label, body) => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'servicenow',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'servicenow_read_record' },
            fields: { id: 'fields', type: 'code', value: body },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(false)
      expect(blocks.b1.subBlocks.readFields).toBeUndefined()
      expect(blocks.b1.subBlocks.fields.value).toBe(body)
    })

    /**
     * A saved body is not always well-formed JSON — it can be a half-typed
     * draft or carry an unquoted `<block.output>` reference. Migrating one
     * moves it to `readFields` AND drops the original key, so the draft is
     * gone. The field-list shape is what rejects these; parseability cannot.
     */
    it.each([
      ['a half-typed body', '{\n  "short_description": '],
      ['an unquoted block reference', '{ "short_description": <agent.content> }'],
      ['a trailing-comma body', '{ "priority": "1", }'],
      ['a quoted field name', '"short_description"'],
    ])('leaves %s under fields', (_label, body) => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'servicenow',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'servicenow_read_record' },
            fields: { id: 'fields', type: 'code', value: body },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(false)
      expect(blocks.b1.subBlocks.readFields).toBeUndefined()
      expect(blocks.b1.subBlocks.fields.value).toBe(body)
    })

    it('still migrates a dotted-walk projection', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'servicenow',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'servicenow_read_record' },
            fields: { id: 'fields', type: 'short-input', value: 'number, cmdb_ci.name, sys_id' },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.readFields.value).toBe('number, cmdb_ci.name, sys_id')
    })
  })

  /**
   * `okta_remove_user_from_app` reached the block in #6741 (`d45dad7e8b`),
   * whose only release tag is v0.8.3 — the same release that split `sendEmail`
   * into `sendDeactivationEmail`. In v0.8.2 the operation does not exist and
   * `sendEmail` covers only activate/deactivate/reset/delete, so no saved state
   * can hold a remove-from-app preference under `sendEmail`, and widening the
   * scope would only let an activation-era value be promoted.
   */
  describe('okta block', () => {
    it('renames the deactivation half of the shared send-email switch', () => {
      const input: Record<string, BlockState> = {
        b1: makeBlock({
          type: 'okta',
          subBlocks: {
            operation: { id: 'operation', type: 'dropdown', value: 'okta_deactivate_user' },
            sendEmail: { id: 'sendEmail', type: 'switch', value: 'true' },
          },
        }),
      }

      const { blocks, migrated } = migrateSubblockIds(input)

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.sendDeactivationEmail.value).toBe('true')
      expect(blocks.b1.subBlocks.sendEmail).toBeUndefined()
    })
  })

  describe('quickbooks block', () => {
    function quickbooksBlock(subBlocks: Record<string, unknown>) {
      return {
        b1: makeBlock({
          type: 'quickbooks',
          subBlocks: subBlocks as BlockState['subBlocks'],
        }),
      }
    }

    it('moves a by-ID read target onto readTransactionId', () => {
      const { blocks, migrated } = migrateSubblockIds(
        quickbooksBlock({
          operation: {
            id: 'operation',
            type: 'dropdown',
            value: 'quickbooks_read_purchasing_transactions',
          },
          readMode: { id: 'readMode', type: 'dropdown', value: 'by_id' },
          transactionId: { id: 'transactionId', type: 'short-input', value: '5' },
        })
      )

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.readTransactionId.value).toBe('5')
      expect(blocks.b1.subBlocks.transactionId).toBeUndefined()
    })

    it('leaves an update target on transactionId', () => {
      const { blocks, migrated } = migrateSubblockIds(
        quickbooksBlock({
          operation: {
            id: 'operation',
            type: 'dropdown',
            value: 'quickbooks_update_purchase_order',
          },
          transactionId: { id: 'transactionId', type: 'short-input', value: '5' },
        })
      )

      expect(migrated).toBe(false)
      expect(blocks.b1.subBlocks.transactionId.value).toBe('5')
      expect(blocks.b1.subBlocks.readTransactionId).toBeUndefined()
    })

    it('recovers each retired summarize-columns subset onto reportSummarizeBy', () => {
      for (const [from, value] of [
        ['reportCustomerSalesSummarizeBy', 'item'],
        ['reportVendorExpenseSummarizeBy', 'vendor'],
        ['reportTimeSummarizeBy', 'quarter'],
      ] as const) {
        const { blocks, migrated } = migrateSubblockIds(
          quickbooksBlock({
            operation: {
              id: 'operation',
              type: 'dropdown',
              value: 'quickbooks_run_financial_report',
            },
            [from]: { id: from, type: 'dropdown', value },
          })
        )

        expect(migrated).toBe(true)
        expect(blocks.b1.subBlocks.reportSummarizeBy.value).toBe(value)
        expect(blocks.b1.subBlocks[from]).toBeUndefined()
      }
    })

    it('never clobbers a reportSummarizeBy value that is already set', () => {
      const { blocks, migrated } = migrateSubblockIds(
        quickbooksBlock({
          operation: {
            id: 'operation',
            type: 'dropdown',
            value: 'quickbooks_run_financial_report',
          },
          reportSummarizeBy: { id: 'reportSummarizeBy', type: 'dropdown', value: 'month' },
          reportCustomerSalesSummarizeBy: {
            id: 'reportCustomerSalesSummarizeBy',
            type: 'dropdown',
            value: 'item',
          },
        })
      )

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.reportSummarizeBy.value).toBe('month')
      expect(blocks.b1.subBlocks.reportCustomerSalesSummarizeBy).toBeUndefined()
    })

    it('moves the download-side file name onto downloadAttachmentFileName', () => {
      const { blocks, migrated } = migrateSubblockIds(
        quickbooksBlock({
          operation: {
            id: 'operation',
            type: 'dropdown',
            value: 'quickbooks_download_attachment',
          },
          attachmentFileName: {
            id: 'attachmentFileName',
            type: 'short-input',
            value: 'receipt.pdf',
          },
        })
      )

      expect(migrated).toBe(true)
      expect(blocks.b1.subBlocks.downloadAttachmentFileName.value).toBe('receipt.pdf')
      expect(blocks.b1.subBlocks.attachmentFileName).toBeUndefined()
    })
  })
})

describe('migrateCanonicalModeIds', () => {
  function mistralBlock(data: Record<string, unknown>, subBlocks: Record<string, unknown>) {
    return makeBlock({ type: 'mistral_parse_v3', data, subBlocks } as never)
  }

  it('carries the selection across the document -> file rename', () => {
    const { blocks, migrated } = migrateCanonicalModeIds({
      b1: mistralBlock({ canonicalModes: { document: 'advanced' } }, {}),
    })

    expect(migrated).toBe(true)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes).toEqual({ file: 'advanced' })
  })

  /**
   * The case the backfill alone cannot recover. `setBlockCanonicalMode` writes
   * the mode without clearing the sibling, so a workflow that uploaded a file,
   * switched to advanced, then typed a reference holds both values — and
   * `resolveCanonicalMode` prefers basic whenever the basic side is populated.
   * Without the rename the run would silently switch to the uploaded file.
   */
  it('preserves advanced when both sides hold a value, which the backfill would not', () => {
    const both = {
      fileUpload: { id: 'fileUpload', type: 'file-upload', value: { name: 'a.pdf' } },
      fileReference: { id: 'fileReference', type: 'short-input', value: '<block.file>' },
    }

    const { blocks } = migrateCanonicalModeIds({
      b1: mistralBlock({ canonicalModes: { document: 'advanced' } }, both),
    })
    expect(blocks.b1.data?.canonicalModes).toMatchObject({ file: 'advanced' })

    // Same input through the backfill alone resolves to basic — the regression
    // this migration exists to prevent.
    const { blocks: backfilled } = backfillCanonicalModes({
      b1: mistralBlock({ canonicalModes: {} }, both),
    })
    expect(backfilled.b1.data?.canonicalModes).toMatchObject({ file: 'basic' })
  })

  it('prefers a value already written under the current id over the legacy one', () => {
    const { blocks } = migrateCanonicalModeIds({
      b1: mistralBlock({ canonicalModes: { document: 'advanced', file: 'basic' } }, {}),
    })

    expect(blocks.b1.data?.canonicalModes).toEqual({ file: 'basic' })
  })
})

describe('backfillCanonicalModes', () => {
  it('should add missing canonicalModes entry for knowledge block with basic value', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        data: {},
        subBlocks: {
          operation: { id: 'operation', type: 'dropdown', value: 'search' },
          knowledgeBaseSelector: {
            id: 'knowledgeBaseSelector',
            type: 'knowledge-base-selector',
            value: 'kb-uuid',
          },
        },
      }),
    }

    const { blocks, migrated } = backfillCanonicalModes(input)

    expect(migrated).toBe(true)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes.knowledgeBaseId).toBe('basic')
  })

  it('should resolve to advanced when only the advanced value is set', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        data: {},
        subBlocks: {
          operation: { id: 'operation', type: 'dropdown', value: 'search' },
          manualKnowledgeBaseId: {
            id: 'manualKnowledgeBaseId',
            type: 'short-input',
            value: 'kb-uuid-manual',
          },
        },
      }),
    }

    const { blocks, migrated } = backfillCanonicalModes(input)

    expect(migrated).toBe(true)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes.knowledgeBaseId).toBe('advanced')
  })

  it('should not overwrite existing canonicalModes entries', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        data: { canonicalModes: { knowledgeBaseId: 'advanced', documentId: 'basic' } },
        subBlocks: {
          knowledgeBaseSelector: {
            id: 'knowledgeBaseSelector',
            type: 'knowledge-base-selector',
            value: 'kb-uuid',
          },
        },
      }),
    }

    const { blocks, migrated } = backfillCanonicalModes(input)

    expect(migrated).toBe(false)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes.knowledgeBaseId).toBe('advanced')
  })

  it('should resolve correctly when existing field became the basic variant', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        data: {},
        subBlocks: {
          operation: { id: 'operation', type: 'dropdown', value: 'search' },
          knowledgeBaseSelector: {
            id: 'knowledgeBaseSelector',
            type: 'knowledge-base-selector',
            value: 'kb-uuid',
          },
          manualKnowledgeBaseId: {
            id: 'manualKnowledgeBaseId',
            type: 'short-input',
            value: '',
          },
        },
      }),
    }

    const { blocks, migrated } = backfillCanonicalModes(input)

    expect(migrated).toBe(true)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes.knowledgeBaseId).toBe('basic')
  })

  it('should default to basic when neither value is set', () => {
    const input: Record<string, BlockState> = {
      b1: makeBlock({
        type: 'knowledge',
        data: {},
        subBlocks: {
          operation: { id: 'operation', type: 'dropdown', value: 'search' },
        },
      }),
    }

    const { blocks, migrated } = backfillCanonicalModes(input)

    expect(migrated).toBe(true)
    const modes = blocks.b1.data?.canonicalModes as Record<string, string>
    expect(modes.knowledgeBaseId).toBe('basic')
  })
})
