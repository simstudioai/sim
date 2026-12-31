import { buildCanonicalIndex, isCanonicalPair } from '@sim/workflow-code/catalog/canonical-index'
import { describe, expect, it } from 'vitest'
import { AshbyBlock } from '@/blocks/blocks/ashby'
import { ClerkBlock } from '@/blocks/blocks/clerk'
import { ConfluenceBlock, ConfluenceV2Block } from '@/blocks/blocks/confluence'
import { DagsterBlock } from '@/blocks/blocks/dagster'
import { DevinBlock } from '@/blocks/blocks/devin'
import { DiscordV2Block } from '@/blocks/blocks/discord'
import { DocuSignBlock } from '@/blocks/blocks/docusign'
import { DynamoDBBlock } from '@/blocks/blocks/dynamodb'
import { GoogleDriveBlock } from '@/blocks/blocks/google_drive'
import { HubSpotBlock } from '@/blocks/blocks/hubspot'
import { IncidentioBlock } from '@/blocks/blocks/incidentio'
import { KetchBlock } from '@/blocks/blocks/ketch'
import { MicrosoftDataverseBlock } from '@/blocks/blocks/microsoft_dataverse'
import { MicrosoftExcelV2Block } from '@/blocks/blocks/microsoft_excel'
import { OktaBlock } from '@/blocks/blocks/okta'
import { OtterBlock } from '@/blocks/blocks/otter'
import { PolymarketBlock } from '@/blocks/blocks/polymarket'
import { RB2BBlock } from '@/blocks/blocks/rb2b'
import { RedditBlock } from '@/blocks/blocks/reddit'
import { ShopifyBlock } from '@/blocks/blocks/shopify'
import { WealthboxBlock } from '@/blocks/blocks/wealthbox'
import { XBlock } from '@/blocks/blocks/x'
import type { BlockConfig } from '@/blocks/types'
import { buildBlockToolParamsTransform } from '@/providers/utils'

/**
 * Runs a block's tool-call transform the way an Agent tool call does, with the stored tool row
 * ahead of the model's arguments (the order least favorable to the pinned values).
 */
function runToolCall(
  block: BlockConfig,
  operation: string,
  stored: Record<string, unknown>,
  modelArgs: Record<string, unknown>,
  scopedCanonicalModes?: Record<string, 'basic' | 'advanced'>
): Record<string, unknown> {
  const storedParams = { operation, ...stored }
  const { paramsTransform } = buildBlockToolParamsTransform({
    operation,
    blockSubBlocks: block.subBlocks,
    blockParamsFn: block.tools.config?.params,
    blockInputDefs: block.inputs,
    toolParams: undefined,
    // canonical-index-unscoped: a tool call never runs in trigger mode.
    canonicalGroups: Object.values(buildCanonicalIndex(block.subBlocks).groupsById).filter(
      isCanonicalPair
    ),
    scopedCanonicalModes,
    storedParams,
  })
  if (!paramsTransform) throw new Error(`${block.type} has no tool-call transform`)
  return paramsTransform({ ...storedParams, ...modelArgs })
}

const CASES: ReadonlyArray<
  readonly [BlockConfig, string, Record<string, unknown>, Record<string, unknown>]
> = [
  [
    AshbyBlock,
    'change_application_source',
    { changeSourceId: 'src-pinned' },
    { unsetSource: true },
  ],
  [ClerkBlock, 'clerk_create_organization', { orgName: 'Pinned Org' }, { name: 'Model Org' }],
  [
    ConfluenceBlock,
    'upload_attachment',
    { attachmentFileName: 'pinned.pdf' },
    { fileName: 'model.pdf' },
  ],
  [ConfluenceV2Block, 'create_space', { spaceName: 'Pinned Space' }, { name: 'Model Space' }],
  [
    DagsterBlock,
    'report_asset_materialization',
    { reportEventType: 'ASSET_OBSERVATION' },
    { eventType: 'ASSET_MATERIALIZATION' },
  ],
  [DiscordV2Block, 'discord_create_thread', { threadVisibility: 'private' }, { isPublic: true }],
  [
    DiscordV2Block,
    'discord_create_channel',
    { botToken: 'bot', serverId: '1', name: 'vc', channelType: '2' },
    { type: 4 },
  ],
  [DocuSignBlock, 'send_envelope', { envelopeStatus: 'created' }, { status: 'sent' }],
  [DynamoDBBlock, 'update', { updateReturnValues: 'NONE' }, { returnValues: 'ALL_OLD' }],
  [GoogleDriveBlock, 'list', { listDriveId: 'drive-pinned' }, { driveId: 'drive-model' }],
  [
    GoogleDriveBlock,
    'share',
    { shareType: 'domain', shareAllowFileDiscovery: 'false' },
    { allowFileDiscovery: true },
  ],
  [HubSpotBlock, 'get_lists', { limit: '10' }, { count: 50 }],
  [
    IncidentioBlock,
    'incidentio_actions_update',
    { item_status: 'completed' },
    { status: 'not_doing' },
  ],
  [KetchBlock, 'get_consent', { jurisdictionCodeOptional: 'gdpr' }, { jurisdictionCode: 'ccpa' }],
  [MicrosoftDataverseBlock, 'search', { searchEntities: 'account' }, { entities: 'contact' }],
  [MicrosoftExcelV2Block, 'insert_range', { insertShift: 'Right' }, { shift: 'Down' }],
  [OktaBlock, 'okta_create_group', { groupName: 'Pinned Group' }, { name: 'Model Group' }],
  [PolymarketBlock, 'get_market', { marketSlug: 'pinned-market' }, { slug: 'model-market' }],
  [
    RB2BBlock,
    'email_to_activity',
    { emailAddress: 'pinned@example.com' },
    { email: 'model@example.com' },
  ],
  [
    ShopifyBlock,
    'shopify_cancel_order',
    { orderId: '1', reason: 'OTHER', refundOriginalPayment: 'true' },
    { refundMethod: { storeCreditRefund: {} } },
  ],
  [WealthboxBlock, 'write_task', { content: 'Pinned task' }, { description: 'Model task' }],
  [XBlock, 'x_manage_block', { blockAction: 'unblock' }, { action: 'block' }],
]

/** A tool row still holding a field's seeded value, where the model's argument must win. */
const SEEDED_CASES: ReadonlyArray<
  readonly [BlockConfig, string, Record<string, unknown>, Record<string, unknown>]
> = [
  [
    IncidentioBlock,
    'incidentio_follow_ups_update',
    { item_status: 'outstanding' },
    { status: 'completed' },
  ],
  [DocuSignBlock, 'send_envelope', { envelopeStatus: 'sent' }, { status: 'created' }],
  [
    DevinBlock,
    'terminate_session',
    { sessionId: 's-1', terminateArchive: 'false' },
    { archive: true },
  ],
  [OtterBlock, 'get_conversation', { includeSelection: 'all' }, { include: 'transcript' }],
  [
    RedditBlock,
    'get_user_posts',
    { userListUsername: 'ann', userListSort: 'top', userListTime: 'hour' },
    { time: 'week' },
  ],
]

describe('a block-only field left at its seeded value on an agent tool', () => {
  for (const [block, operation, stored, modelArgs] of SEEDED_CASES) {
    it(`${block.type} ${operation} sends the model's argument`, () => {
      expect(runToolCall(block, operation, stored, modelArgs)).toMatchObject(modelArgs)
    })
  }

  it('sends the model value for a seeded pair whose mode the row saved', () => {
    expect(
      runToolCall(
        OtterBlock,
        'get_conversation',
        { includeSelection: 'all' },
        { include: 'transcript' },
        { include: 'basic' }
      )
    ).toMatchObject({ include: 'transcript' })
  })

  it('still sends the seeded value when the model sends none', () => {
    expect(
      runToolCall(
        IncidentioBlock,
        'incidentio_follow_ups_update',
        { item_status: 'outstanding' },
        {}
      )
    ).toMatchObject({ status: 'outstanding' })
  })
})

describe('a value pinned under a block-only field on an agent tool', () => {
  for (const [block, operation, stored, modelArgs] of CASES) {
    it(`${block.type} ${operation} keeps it over the model's argument`, () => {
      const pinned = runToolCall(block, operation, stored, {})
      const withModel = runToolCall(block, operation, stored, modelArgs)

      expect(withModel).toMatchObject(pinned)
      for (const toolParam of Object.keys(modelArgs)) {
        expect(withModel[toolParam]).toEqual(pinned[toolParam])
      }
    })
  }
})
